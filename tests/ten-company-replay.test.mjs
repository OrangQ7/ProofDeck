import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import ExcelJS from 'exceljs';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { buildMarkdownMemo } from '../apps/vc-web/src/components/IcMemoModal.tsx';
import { scopeDeal } from '../apps/vc-web/src/stage-scope.ts';

const doc = (name, text) => [name, text];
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
async function workbook(lines) {
  const file = new ExcelJS.Workbook();
  const sheet = file.addWorksheet('Finance');
  [['Disclosure'], ...lines.map(line=>[line])].forEach(row=>sheet.addRow(row));
  return Buffer.from(await file.xlsx.writeBuffer());
}
const cases = [
  { name:'Cranewick Cloud', docs:[doc('Deck.md','ARR is confidential, FY2025 revenue £2.4m.'), doc('Finance.md','FY2025 revenue £2.1m.\n\nDecember 2025 MRR £100,000.')],
    facts:[['revenue',2400000,'GBP'],['revenue',2100000,'GBP'],['mrr',100000,'GBP/month']], absent:['arr'], conflicts:['revenue'], memo:/Source MRR: £100K\/mo.*not reported ARR/ },
  { name:'江砾工业', stage:'Series C', sector:'机器人硬件', docs:[doc('经营一页纸.md','2025年营业收入1.2亿元。\n\n2025年毛利率为-12.5%。'),doc('补充说明.md','2024年营业收入8000万元。')],
    locale:'zh',facts:[['revenue',120000000,'CNY'],['gross_margin',-12.5,'percent'],['revenue',80000000,'CNY']], conflicts:[], checkOnly:true },
  { name:'Maas Components', stage:'Series B', sector:'Hardware', docs:[doc('Annual accounts.md','FY2026 FY2025\n\nRevenue (€m) 2.5 1.6'),doc('Note.md','2024 annual revenue EUR 900,000.')],
    facts:[['revenue',2500000,'EUR'],['revenue',1600000,'EUR'],['revenue',900000,'EUR']], conflicts:[], checkOnly:true },
  { name:'Fjord Relay', docs:[doc('Timeline.md','ARR grew from $900k in 2024 to £1.2m in 2025.'),doc('Reviewed KPI.md','ARR £1.2m in 2025.')],
    facts:[['arr',900000,'USD/year','2024'],['arr',1200000,'GBP/year','2025']], conflicts:[] },
  { name:'苏岸数据', docs:[doc('董事会摘要.md','2025年营业收入2.4亿元，预计2026年营业收入3亿元。'),doc('披露表.md','2025年毛利率为25.2%。')],
    locale:'zh',facts:[['revenue',240000000,'CNY'],['gross_margin',25.2,'percent']], absentValues:[300000000], conflicts:[] },
  { name:'Atoll Billing', docs:[doc('Sales notes.md','We raised £1.2m from customers.\n\n85 paying customers.'),doc('Finance.xlsx',()=>workbook(['November 2026 ARR GBP 860,000.','November 2026 MRR GBP 70,000.']))],
    facts:[['customer_count',85,'count'],['arr',860000,'GBP/year','2026-11'],['mrr',70000,'GBP/month','2026-11']], absentByMetric:[['customer_count',1200000]], conflicts:[], location:'cell' },
  { name:'Vireo Freight', stage:'Series A', docs:[doc('Historical cash.md','Cash balance £2m as of 2023.'),doc('Cash projection.md','Monthly net burn £200,000 in 2025.\n\nRaising £1m.')],
    facts:[['funding_raised',1000000,'GBP']], conflicts:[], runway:null },
  { name:'Halcyon Forms', docs:[doc('Monthly.md','ARR as of March 31, 2026 was £1.2m.'),doc('Retained KPI.md','ARR £1.1m in February 2026.')],
    facts:[['arr',1200000,'GBP/year','2026-03'],['arr',1100000,'GBP/year','2026-02']], conflicts:[] },
  { name:'Windward Studio', docs:[doc('Extract.pdf',()=>onePagePdf(['Windward Studio board pack','FY2025 revenue USD 2,400,000.','FY2025 gross margin was 31%.'])),doc('Summary.md','FY2024 revenue USD 1,600,000.')],
    facts:[['revenue',2400000,'USD','FY2025'],['gross_margin',31,'percent'],['revenue',1600000,'USD','FY2024']], conflicts:[], location:'page' },
  { name:'Juniper Transit', docs:[doc('Pitch.md','November 2026 ARR GBP 1,200,000.'),doc('Finance v1.md','November 2026 ARR GBP 900,000.')],
    facts:[['arr',1200000,'GBP/year'],['arr',900000,'GBP/year']], conflicts:['arr'], update:true, memo:/ARR figures conflict. No single figure has been adopted/ },
];
const actor='QA investor';
for (const [index,c] of cases.entries()) test(`Company ${index+1}/10 · ${c.name}`, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pd-company-replay-'));
  let app;
  t.after(async()=>{ await app?.close(); await rm(dir,{recursive:true,force:true}); });
  app=await buildServer(dir);
  const request=async(url,payload,method=payload?'POST':'GET',status=0)=>{
    const r=await app.inject({method,url,payload,headers:{'x-proofdeck-client':'vc-web','x-proofdeck-actor':actor}});
    assert.ok(status ? r.statusCode===status : r.statusCode>=200&&r.statusCode<300,url+' '+r.statusCode+' '+r.body.slice(0,200));
    return r.body ? r.json() : null;
  };
  const {dealId}=await request('/v1/vc/companies',{name:c.name,stage:c.stage??'Seed',sector:c.sector??'B2B SaaS',actor});
  const root='/v1/vc/deals/'+dealId;
  const upload=async(filename,input,materialId,analyze=true)=>{
    const buffer=Buffer.from(typeof input==='function'?await input():input);
    const material=await request(root+'/materials',{filename,contentBase64:buffer.toString('base64'),uploadedBy:actor,...(materialId?{materialId}:{})},'POST',201);
    if(analyze) await request(root+'/claims/analyze',{actor});
    return material;
  };
  const materials=[];
  for (const [filename,input] of c.docs){
    const m=await upload(filename,input);assert.equal(m.processingStatus,'ready',filename);materials.push(m);
  }
  const workspace=()=>request(root+'/workspace');
  const intelligence=()=>request(root+'/claim-intelligence');
  const w=await workspace();
  const {claims}=await intelligence();
  assert.equal(w.deal.companyName,c.name);
  assert.deepEqual(w.conflicts.map(r=>r.metricKey).sort(),c.conflicts);
  assert.ok(w.evidence.some(e=>!e.disabledAt&&!e.publicLead&&e.quotedText.trim()));
  for(const [key,value,unit,period] of c.facts){
    const fact=claims.find(r=>r.metricKey===key&&r.normalizedValueNumeric===value&&r.normalizedUnit===unit&&(!period||r.periodLabel===period));
    assert.ok(fact,`Expected ${key}=${value} ${unit} ${period??''}; got `+JSON.stringify(claims.filter(r=>r.metricKey).map(r=>[r.metricKey,r.normalizedValueNumeric,r.normalizedUnit,r.periodLabel])));
    assert.ok(fact.evidence.some(e=>e.quotedText.trim()&&e.materialTitle&&e.locationValue),key+' requires original source');
  }
  for(const key of c.absent??[])assert.ok(!claims.some(r=>r.metricKey===key),key+' must be absent');
  for(const value of c.absentValues??[])assert.ok(!claims.some(r=>r.normalizedValueNumeric===value),value+' is not an actual');
  for(const [key,value] of c.absentByMetric??[])assert.ok(!claims.some(r=>r.metricKey===key&&r.normalizedValueNumeric===value));
  if(c.checkOnly)assert.equal(scopeDeal(w.deal).suggestedResult,'check_only');
  if(c.location){
    const entry=w.evidence.find(e=>e.locationType===c.location&&e.materialId===materials[0+(c.location==='cell'?1:0)].id);
    assert.ok(entry,c.location+' source is missing');
    if(c.location==='page'){
      const page=await request('/v1/vc/evidence/'+entry.id+'/original-page');
      assert.equal(page.pageNo,1);
      assert.ok(page.lines.some(l=>/2,400,000/.test(l.text)));
      assert.ok(page.png.length>100);
    }
  }
  const diagnostic=await request(root+'/diagnostics');
  if('runway' in c)assert.equal(diagnostic.cashValley.runwayMonths,c.runway);
  await request(root+'/dd-requests/sync',{});
  await request(root+'/dd-risks/import',{});
  const second=await request(root+'/dd-requests/sync',{});
  assert.equal(second.added,0);
  const dd=await request(root+'/dd-workflow'), val=await request(root+'/valuation');
  assert.equal(dd.requests.filter(r=>r.source==='conflict').length,c.conflicts.length);
  if (c.conflicts.length) assert.equal(dd.riskGate.gate,'blocked');
  const memo=buildMarkdownMemo(c.locale??'en',w,w.runs[0]??null,val.output,diagnostic,dd);
  assert.ok(memo.includes(c.name));
  assert.doesNotMatch(memo,/\[object Object\]|vUSD\/|undefined/);
  if(c.memo)assert.match(memo,c.memo);
  const founder=await request(root+'/dd-workflow/founder-request?locale='+(c.locale??'en'));
  assert.doesNotMatch(founder.text,/risk gate|IC readiness|vUSD\//i);
  if(c.update){
    const ask=dd.requests.find(r=>r.source==='conflict');
    await request('/v1/vc/dd-requests/'+ask.id,{status:'requested'},'PATCH');
    const blank=await upload('Empty.txt',' \n ');
    assert.equal(blank.processingStatus,'failed');
    await request('/v1/vc/dd-requests/'+ask.id,{materialId:blank.id,status:'verified'},'PATCH',422);
    await upload('Finance v2.md','November 2026 ARR GBP 850,000.',materials[1].id,false);
    const replacement=await workspace();
    const disputed=replacement.conflicts.find(row=>row.metricKey==='arr');
    assert.deepEqual(disputed.members.map(row=>row.normalizedValueNumeric).sort((a,b)=>a-b),[850000,1200000]);
    assert.ok(replacement.evidence.some(row=>row.materialId===materials[1].id
      && row.sourceVersion===1 && row.disabledAt && /900,000/.test(row.quotedText)));
    assert.ok(replacement.evidence.some(row=>row.materialId===materials[1].id
      && row.sourceVersion===2 && !row.disabledAt && /850,000/.test(row.quotedText)));
    await request(root+'/dd-requests/sync',{});
    const after=await request(root+'/dd-workflow/founder-request?locale=en');
    assert.match(after.text,/850K|850,000/i);
    assert.doesNotMatch(after.text,/900K|900,000/);
    assert.equal((await request(root+'/dd-workflow')).riskGate.gate,'blocked');
  }
});
