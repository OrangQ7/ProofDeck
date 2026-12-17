import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';

function onePagePdf(lines) {
  const commands = lines.map((line, index) =>
    (index ? '0 -24 Td ' : '') + '(' + line.replace(/[()\\]/g, '\\$&') + ') Tj'
  ).join('\n');
  const stream = 'BT /F1 13 Tf 48 740 Td\n' + commands + '\nET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let bytes = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(bytes));
    bytes += `${i+1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(bytes);
  bytes += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(bytes);
}

async function start(t,name,uk=false) {
  const dir=await mkdtemp(join(tmpdir(),'pd-material-replay-'));
  let app;
  t.after(async()=>{await app?.close();await rm(dir,{recursive:true,force:true});});
  app=await buildServer(dir,uk);
  const actor='Analyst';
  const call=async(url,payload,status=0,method=payload?'POST':'GET')=>{
    const r=await app.inject({url,method,payload,headers:{'x-proofdeck-client':'vc-web'}});
    assert.ok(status ? r.statusCode===status : r.statusCode>=200&&r.statusCode<300,url+' '+r.statusCode+' '+r.body.slice(0,220));
    return r.body?r.json():null;
  };
  const {dealId}=await call('/v1/vc/companies',{name,stage:'Seed',actor});
  const root='/v1/vc/deals/'+dealId;
  const upload=(filename,text,materialId)=>call(root+'/materials',{
    filename,contentBase64:Buffer.from(text).toString('base64'),uploadedBy:actor,...(materialId?{materialId}:{})
  },201);
  return {call,root,upload};
}

test('simultaneous upload submissions keep one material and one document revision per distinct upload', async t=>{
  const {call,root,upload}=await start(t,'Whitwell Cloud');
  const docs=await Promise.all([
    upload('KPI.md','FY2025 revenue GBP 900,000.'),
    upload('KPI copy.md','FY2025 revenue GBP 900,000.'),
  ]);
  assert.equal(docs[0].id,docs[1].id);
  assert.equal((await call(root+'/materials')).items.length,1);
  const updates=await Promise.all([
    upload('KPI rev one.md','FY2025 revenue GBP 910,000.',docs[0].id),
    upload('KPI rev two.md','FY2025 revenue GBP 920,000.',docs[0].id),
  ]);
  assert.deepEqual(updates.map(x=>x.currentVersion).sort(),[2,3]);
  assert.equal((await call(root+'/materials')).items[0].currentVersion,3);
});

test('an archived PDF still opens at the correct page after a text revision', async t=>{
  const {call,root,upload}=await start(t,'Fenton Metrics');
  const original=await upload('board-paper.pdf',onePagePdf(['Fenton Metrics','FY2025 revenue GBP 1,800,000.']));
  const initial=(await call(root+'/workspace')).evidence.find(x=>x.materialId===original.id&&x.locationType==='page');
  assert.ok(initial);
  const before=await call('/v1/vc/evidence/'+initial.id+'/original-page');
  assert.ok(before.lines.some(l=>/1,800,000/.test(l.text)));
  await upload('corrected-board-paper.md','FY2025 revenue GBP 1,600,000.',original.id);
  const after=await call('/v1/vc/evidence/'+initial.id+'/original-page');
  assert.equal(after.pageNo,1);
  assert.ok(after.lines.some(l=>/1,800,000/.test(l.text)));
  assert.ok(!after.lines.some(l=>/1,600,000/.test(l.text)));
});

test('pipeline CSV honours the fund currency instead of accepting a foreign cheque as local', async t=>{
  const {call}=await start(t,'Hawthorn UK mandate',true);
  const batch=await call('/v1/vc/imports/csv',{actor:'Analyst',csv:[
    'company_name,stage,requested_check_size',
    'Harbor UK,Seed,"£1,250,000"',
    'Glade UK,Seed,GBP 850000',
    'Northline US,Seed,$900000',
    'Eastgate EU,Seed,850000 EUR',
    'Plain UK,Seed,500000',
  ].join('\n')},207);
  assert.deepEqual(batch.rows.map(r=>r.status),['created','created','failed','failed','created']);
  assert.equal(batch.rows[2].error,'vc_check_size_currency_mismatch');
  assert.equal(batch.rows[3].error,'vc_check_size_currency_mismatch');
  for(const [i,value] of [[0,1250000],[1,850000],[4,500000]]){
    const {deal}=await call('/v1/vc/deals/'+batch.rows[i].dealId+'/workspace');
    assert.equal(deal.requestedCheckSize,value);
  }
});

test('malformed CSV does not silently truncate a cheque or return a server error for unclosed quotes', async t=>{
  const {call}=await start(t,'CSV controls');
  const invalid=await call('/v1/vc/imports/csv',{actor:'Analyst',csv:'company_name,stage,requested_check_size\n"Lost quote,Seed,40'},400);
  assert.equal(invalid.error,'vc_csv_unclosed_quote');
  const result=await call('/v1/vc/imports/csv',{actor:'Analyst',csv:[
    'company_name,stage,requested_check_size',
    'Mistyped GBP,Seed,1,250,000',
    'Fine numeric,Seed,1250000',
  ].join('\n')},207);
  assert.deepEqual(result.rows.map(r=>r.status),['failed','created']);
  assert.equal(result.rows[0].error,'vc_csv_column_count');
});

test('cash runway applies the explicitly entered FX pair in both directions without borrowing an unrelated rate', async t=>{
  for(const {name,cash,burn,raise,foreign,rate,months} of [
    {name:'Sterling runway',cash:'£2m',burn:'£200,000',raise:'$2.5m',foreign:'GBP',rate:0.8,months:20},
    {name:'Euro runway',cash:'$2m',burn:'$200,000',raise:'€1.8m',foreign:'EUR',rate:0.9,months:20},
  ]){
    await t.test(name,async child=>{
      const {call,root,upload}=await start(child,name);
      await upload('Financial letter.md',`Cash balance ${cash}.\n\nMonthly net burn ${burn}.\n\nRaising ${raise}.`);
      const diagnose=async()=> (await call(root+'/diagnostics')).cashValley;
      const save=async(currency,amount)=>call(root+'/valuation-draft/fields/fxRate',{action:'assume',author:'Analyst',currency,amount},200,'PUT');
      assert.equal((await diagnose()).postRoundRunwayMonths,null);
      await save('CNY',7);
      assert.equal((await diagnose()).postRoundRunwayMonths,null);
      await save(foreign,rate);
      const result=await diagnose();
      assert.equal(result.postRoundRunwayMonths,months);
      assert.match(result.summaryEn,new RegExp(`1 USD = ${rate} ${foreign}`));
    });
  }
});

test('runway under the screening threshold does not assert a documented milestone is unfunded', async t=>{
  const {call,root,upload}=await start(t,'Eastfield scheduling');
  await upload('Plan.md','Cash balance £800,000.\n\nMonthly net burn £100,000.\n\nRaising £100,000.\n\nThe next product milestone is planned in six months.');
  const diagnostic=(await call(root+'/diagnostics')).cashValley;
  assert.equal(diagnostic.postRoundRunwayMonths,9);
  await call(root+'/dd-risks/import',{});
  const {risks,riskGate}=await call(root+'/dd-workflow');
  const runway=risks.find(row=>row.sourceKey==='cash-valley');
  assert.ok(runway);
  assert.doesNotMatch(runway.title,/不足以覆盖到下一个里程碑/);
  assert.match(runway.observation,/筛查|参考/);
  assert.equal(riskGate.gate,'conditional');
});

test('a corrected complete transcript withdraws its old timestamp quote without duplicating unchanged passages', async t=>{
  const {call,root,upload}=await start(t,'Fenwick renewal call');
  const recording=await upload('call.mp3',Buffer.from('Synthetic stored audio object for transcript QA'));
  assert.equal(recording.processingStatus,'stored');
  const text=(arr)=>[
    {startMs:0,endMs:5000,speaker:'Finance',text:`November 2026 ARR GBP ${arr}.`},
    {startMs:5100,endMs:8000,speaker:'Finance',text:'Contracts renew annually.'},
  ];
  const endpoint='/v1/vc/materials/'+recording.id+'/audio-transcript';
  await call(endpoint,{actor:'Analyst',segments:text('900,000')},200);
  await call(root+'/claims/analyze',{actor:'Analyst'});
  await call(endpoint,{actor:'Analyst',segments:text('850,000')},200);
  const {items}=await call(root+'/evidence');
  assert.equal(items.filter(row=>row.materialId===recording.id&&/Contracts renew/.test(row.quotedText)).length,1);
  assert.ok(items.some(row=>row.materialId===recording.id&&row.locationType==='timestamp'&&/850,000/.test(row.quotedText)));
  assert.ok(!items.some(row=>row.materialId===recording.id&&/900,000/.test(row.quotedText)));
  const {claims}=await call(root+'/claim-intelligence');
  assert.deepEqual(claims.filter(row=>row.metricKey==='arr').map(row=>row.normalizedValueNumeric),[850000]);
  const history=(await call(root+'/workspace')).evidence.find(row=>row.materialId===recording.id&&/900,000/.test(row.quotedText));
  assert.ok(history?.disabledAt,'prior transcript text is retained for traceability');
});
