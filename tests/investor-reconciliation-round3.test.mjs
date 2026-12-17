import { test } from 'node:test';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash,randomUUID } from 'node:crypto';
import { VcImportService } from '../apps/gateway/src/modules/vc-screening/import-service.ts';
import { VcEvidenceService } from '../apps/gateway/src/modules/vc-screening/evidence-service.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
async function sandbox(t){
 const dir=await mkdtemp(join(tmpdir(),'proofdeck-investor-round3-'));
 let app;
 // Node runs after hooks in registration order. Close every SQLite handle
 // before removing its database and WAL on Windows.
 const handles=[];
 t.after(async()=>{
   for(const handle of handles.reverse()) await handle.close();
   await app?.close();
   await rm(dir,{recursive:true,force:true,maxRetries:3});
 });
 app=await buildServer(dir,true);
 const call=async(url,payload,method=payload?'POST':'GET',expected=0)=>{
  const res=await app.inject({url,method,payload,headers:{'x-proofdeck-client':'vc-web','x-proofdeck-actor':'QA'}});
  assert.ok(expected ? res.statusCode===expected : res.statusCode>=200&&res.statusCode<300,url+' '+res.statusCode+' '+res.body.slice(0,220));
  return res.body?res.json():null;
 };
 return {call,dir,handles};
}
test('one-click evidence review does not record the fund default as the analyst’s deal cheque',async t=>{
 const {call}=await sandbox(t);
 const {fund}=await call('/v1/vc/fund-settings');
 await call('/v1/vc/fund-settings',{
  thesis:fund.thesis||'Analyst QA fund',targetStages:fund.targetStages,targetSectors:fund.targetSectors,
  targetGeographies:fund.targetGeographies,checkSizeMin:fund.checkSizeMin,
  checkSizeMax:fund.checkSizeMax,defaultCheckSize:750000,hardExclusions:fund.hardExclusions,actor:'QA'
 },'PATCH');
 const payload={filename:'CAIRN Research.md',contentBase64:Buffer.from('Cairn Research Ltd\n\nSeed funding round.\n\nFY2025 revenue £2.1m.').toString('base64'),actor:'QA'};
 const preview=await call('/v1/vc/imports/profile-preview',payload);
 assert.equal(preview.defaultCheckSize,750000,'manual preview may show the default as a suggestion');
 const {dealId}=await call('/v1/vc/intake/quick-triage',payload);
 const base='/v1/vc/deals/'+dealId;
 assert.equal((await call(base+'/workspace')).deal.requestedCheckSize,null);
 assert.equal((await call(base+'/valuation')).input.transactionSources.investmentAmount.kind,'assumption');
});

test('an updated deal cheque supersedes the previously saved valuation cheque',async t=>{
 const {call}=await sandbox(t);
 const {dealId}=await call('/v1/vc/companies',{name:'Harrow Flight Systems',stage:'Seed',requestedCheckSize:1_000_000,actor:'QA'});
 const root='/v1/vc/deals/'+dealId;
 await call(root+'/valuation',{askingPreMoney:10,roundRaiseAmount:5,investmentAmount:1.5},'PUT');
 const before=await call(root+'/valuation');
 assert.equal(before.input.investmentAmount,1.5);
 assert.equal(before.input.transactionSources.investmentAmount.kind,'analyst');
 await call(root+'/check-size',{requestedCheckSize:2_000_000,reason:'Partner revised the actual cheque',actor:'QA'},'PATCH');
 const after=await call(root+'/valuation');
 const waterfall=await call(root+'/waterfall');
 assert.equal((await call(root+'/workspace')).deal.requestedCheckSize,2_000_000);
 assert.equal(after.input.investmentAmount,2);
 assert.equal(after.input.transactionSources.investmentAmount.kind,'deal_check');
 assert.equal(waterfall.input.investmentAmount,2);
 await call(root+'/check-size',{requestedCheckSize:1_000_000,reason:'Returned to the previous proposal',actor:'QA'},'PATCH');
 assert.equal((await call(root+'/valuation')).input.investmentAmount,1);
});

async function materialTest(t,company,filename,bytes) {
 const {call}=await sandbox(t);
 const {dealId}=await call('/v1/vc/companies',{name:company,stage:'Seed',actor:'QA'});
 const root='/v1/vc/deals/'+dealId;
 const receipt=await call(root+'/materials',{filename,contentBase64:Buffer.from(bytes).toString('base64'),uploadedBy:'QA'});
 assert.equal(receipt.processingStatus,'ready');
 await call(root+'/claims/analyze',{actor:'QA'});
 return {evidence:(await call(root+'/workspace')).evidence,claims:(await call(root+'/claim-intelligence')).claims};
}
async function slides(order) {
 const zip=new JSZip();
 zip.file('ppt/presentation.xml','<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst>'+order.map((n,i)=>`<p:sldId id="${256+i}" r:id="rId${n}"/>`).join('')+'</p:sldIdLst></p:presentation>');
 zip.file('ppt/_rels/presentation.xml.rels','<Relationships>'+[1,2].map(n=>`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`).join('')+'</Relationships>');
 zip.file('ppt/slides/slide1.xml','<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>November 2026 ARR GBP 1,100,000.</a:t></p:sld>');
 zip.file('ppt/slides/slide2.xml','<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>Finance note</a:t><a:t>October 2026 MRR GBP 80,000.</a:t></p:sld>');
 return zip.generateAsync({type:'nodebuffer'});
}
test('a KPI used as a PowerPoint slide title still reaches the evidence and claims',async t=>{
 const ws=await materialTest(t,'Glenvale finance','Glenvale.pptx',await slides([1,2]));
 assert.ok(ws.evidence.some(e=>e.locationType==='page'&&e.locationValue==='1'&&/1,100,000/.test(e.quotedText)));
 assert.ok(ws.claims.some(c=>c.metricKey==='arr'&&c.normalizedValueNumeric===1100000));
});
test('PowerPoint citations use the presentation order, not the internal slide filename number',async t=>{
 const ws=await materialTest(t,'Reordered finance','Reordered.pptx',await slides([2,1]));
 assert.ok(ws.evidence.some(e=>e.locationType==='page'&&e.locationValue==='1'&&/MRR GBP 80,000/.test(e.quotedText)));
 assert.ok(ws.evidence.some(e=>e.locationType==='page'&&e.locationValue==='2'&&/1,100,000/.test(e.quotedText)));
});
test('Excel keeps the displayed percentage unit rather than silently dropping the margin',async t=>{
 const book=new ExcelJS.Workbook();
 const sheet=book.addWorksheet('Finance');
 sheet.addRow(['FY2025 Gross margin','FY2024 Gross margin']);
 const row=sheet.addRow([0.3505,{formula:'27/100',result:0.27}]);
 row.getCell(1).numFmt='0.00%';
 row.getCell(2).numFmt='0.0%';
 const ws=await materialTest(t,'Margin Review Ltd','Margin Review.xlsx',await book.xlsx.writeBuffer());
 assert.ok(ws.evidence.some(e=>e.locationType==='cell'&&/35\.05%/.test(e.quotedText)&&/27%/.test(e.quotedText)));
 assert.ok(ws.claims.some(c=>c.metricKey==='gross_margin'&&c.normalizedValueNumeric===35.05));
});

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

test('a document opted out of AI never reaches the vision parser on revision or retry, while local extraction still works',async t=>{
 const {call,dir,handles}=await sandbox(t);
 const {dealId}=await call('/v1/vc/companies',{name:'Redwood opt-out controls',stage:'Seed',actor:'QA'});
 const db=new Database(join(dir,'vc-web.sqlite'));
 handles.push(db);
 const files={
  async upload({buffer}){
   const fileId=randomUUID();
   await writeFile(join(dir,fileId),buffer);
   return {fileId,contentHash:createHash('sha256').update(buffer).digest('hex')};
  },
  storagePathOf(id){return join(dir,id);}
 };
 const imports=new VcImportService(db,files);
 const evidence=new VcEvidenceService(db,files);
 imports.setEvidencePipeline(evidence);
 const first=await imports.uploadMaterial({dealId,filename:'annual.pdf',buffer:onePagePdf(['FY2025 revenue GBP 2,400,000.']),uploadedBy:'QA'});
 await call('/v1/vc/materials/'+first.id+'/rights',{
  rightsClass:'user_provided',aiProcessingAllowed:false,storageAllowed:true,actor:'QA',reason:'Local review only'
 },'PATCH',204);
 let aiReads=0;
 imports.setPdfVisionParser({async parsePdfToMarkdown(){aiReads++;return '## 第 1 页\n\nUnwanted vision result';}});
 const revised=await imports.uploadMaterial({dealId,materialId:first.id,filename:'annual-v2.pdf',buffer:onePagePdf(['FY2025 revenue GBP 2,100,000.']),uploadedBy:'QA'});
 assert.equal(aiReads,0);
 assert.equal(revised.processingStatus,'ready');
 assert.ok(evidence.listDealEvidence(dealId).some(row=>row.quotedText.includes('2,100,000')));
 await imports.retry(first.id,'QA');
 assert.equal(aiReads,0);
 const allowed=await imports.uploadMaterial({dealId,filename:'unrestricted.pdf',buffer:onePagePdf(['FY2026 revenue GBP 2,600,000.']),uploadedBy:'QA'});
 assert.equal(allowed.processingStatus,'ready');
 assert.equal(aiReads,1);
});

test('an unreadable legacy financial model cannot brick a project or be overwritten without a recovery confirmation',async t=>{
 const {call,dir,handles}=await sandbox(t);
 const {dealId}=await call('/v1/vc/companies',{name:'Archived Redwood review',stage:'Seed',actor:'QA'});
 const url='/v1/vc/deals/'+dealId+'/forensics';
 const sql=new Database(join(dir,'vc-web.sqlite'));
 handles.push(sql);
 const raw=JSON.stringify({currency:'GBP',workingCapital:{accountsReceivable:'£1m'}});
 sql.prepare('INSERT INTO vc_deal_forensics_models (deal_id,forensics_input_json,updated_at) VALUES (?,?,?)').run(dealId,raw,100);
 const recovery=await call(url);
 assert.ok(recovery.invalidSavedModel);
 assert.equal(recovery.input.legacyReviewRequired,true);
 assert.equal(recovery.output.workingCapital.dsoDays,null);
 const row=()=>sql.prepare('SELECT forensics_input_json FROM vc_deal_forensics_models WHERE deal_id=?').get(dealId).forensics_input_json;
 assert.equal(row(),raw);
 await call(url,{commercial:{netRevenue:1}},'PUT',400);
 assert.equal(row(),raw);
 const fixed=await call(url,{legacyReviewRequired:false,commercial:{netRevenue:1}},'PUT');
 assert.equal(fixed.invalidSavedModel,false);
 assert.notEqual(row(),raw);
 const audit=sql.prepare("SELECT before_value FROM audit_events WHERE deal_id=? AND action='forensics.model_recovered'").get(dealId);
 assert.equal(JSON.parse(audit.before_value).serializedInput,raw);
});

test('styled text within a spreadsheet cell is preserved in the source quote',async t=>{
 const book=new ExcelJS.Workbook();
 const sheet=book.addWorksheet('Accounting');
 sheet.addRow(['Disclosure']);
 sheet.addRow([{richText:[{font:{bold:true},text:'November 2026 ARR'},{text:' GBP 720,000.'}]}]);
 const ws=await materialTest(t,'Wainwright Cloud','Wainwright.xlsx',await book.xlsx.writeBuffer());
 assert.ok(ws.evidence.some(e=>e.locationType==='cell'&&/November 2026 ARR GBP 720,000/.test(e.quotedText)));
 assert.ok(ws.claims.some(c=>c.metricKey==='arr'&&c.normalizedValueNumeric===720000));
});
test('ordinary Windows UTF-16 exports retain Chinese disclosure text instead of NUL-separated fragments',async t=>{
 const text='FY2025 营业收入人民币 320 万元。';
 for(const endian of ['LE','BE']){
  await t.test(endian,async child=>{
   const raw=Buffer.from(text,'utf16le');
   const payload=Buffer.concat([endian==='LE'?Buffer.from([255,254]):Buffer.from([254,255]),endian==='LE'?raw:raw.swap16()]);
   const ws=await materialTest(child,'Fictional East Gate','财务摘录.txt',payload);
   assert.ok(ws.evidence.some(e=>e.quotedText===text));
   assert.ok(ws.claims.some(c=>c.metricKey==='revenue'&&c.normalizedValueNumeric===3200000));
  });
 }
});

test('reparsing an existing PDF replaces changed machine quotes but preserves identical ones',async t=>{
 const {call,dir,handles}=await sandbox(t);
 const {dealId}=await call('/v1/vc/companies',{name:'Old OCR correction',stage:'Seed',actor:'QA'});
 const db=new Database(join(dir,'vc-web.sqlite'));
 handles.push(db);
 const files={
  async upload({buffer}){
   const fileId=randomUUID();
   await writeFile(join(dir,fileId),buffer);
   return {fileId,contentHash:createHash('sha256').update(buffer).digest('hex')};
  },
  storagePathOf(id){return join(dir,id);}
 };
 const imports=new VcImportService(db,files);
 const evidence=new VcEvidenceService(db,files);
 imports.setEvidencePipeline(evidence);
 let reported='900,000';
 imports.setPdfVisionParser({async parsePdfToMarkdown(){return `## 第 1 页\n\nNovember 2026 ARR GBP ${reported}.\n\nMonthly billing continues.`;}});
 const doc=await imports.uploadMaterial({dealId,filename:'financials.pdf',buffer:onePagePdf(['Source financials']),uploadedBy:'QA'});
 const unchanged=evidence.listDealEvidence(dealId).find(row=>row.quotedText==='Monthly billing continues.');
 assert.ok(unchanged);
 reported='850,000';
 await imports.retry(doc.id,'QA');
 await call('/v1/vc/deals/'+dealId+'/claims/analyze',{actor:'QA'});
 const active=evidence.listDealEvidence(dealId);
 assert.deepEqual(active.filter(row=>/ARR/.test(row.quotedText)).map(row=>row.quotedText),['November 2026 ARR GBP 850,000.']);
 assert.equal(active.find(row=>row.quotedText==='Monthly billing continues.').id,unchanged.id);
 const archive=evidence.listDealEvidence(dealId,true).find(row=>/900,000/.test(row.quotedText));
 assert.ok(archive?.disabledAt);
 const claims=(await call('/v1/vc/deals/'+dealId+'/claim-intelligence')).claims;
 assert.deepEqual(claims.filter(row=>row.metricKey==='arr').map(row=>row.normalizedValueNumeric),[850000]);
});

test('fund settings refresh the screening rubric without rewriting a previously completed decision',async t=>{
 const {call}=await sandbox(t);
 const setMax=async limit=>{
  const {fund}=await call('/v1/vc/fund-settings');
  await call('/v1/vc/fund-settings',{thesis:fund.thesis||'Test scope',targetStages:['Seed'],targetSectors:['B2B SaaS'],targetGeographies:['United Kingdom'],checkSizeMin:100_000,checkSizeMax:limit,hardExclusions:[],actor:'QA'},'PATCH');
 };
 await setMax(3_000_000);
 const {dealId}=await call('/v1/vc/companies',{name:'Holloway Analytics',stage:'Seed',sector:'B2B SaaS',geography:'United Kingdom',requestedCheckSize:1_000_000,actor:'QA'});
 const root='/v1/vc/deals/'+dealId;
 await call(root+'/materials',{filename:'Pitch.md',contentBase64:Buffer.from('Holloway Analytics\n\nNovember 2026 ARR GBP 900,000.').toString('base64'),uploadedBy:'QA'});
 const live=await call(root+'/fund-fit');
 assert.equal(live.status,'pass');
 const run=await call(root+'/screening-runs',{actor:'QA'},'POST',202);
 for(let retry=0;retry<60;retry++){
  const state=await call('/v1/vc/screening-runs/'+run.id);
  if(state.status==='completed')break;
  if(retry===59)assert.fail('Expected a completed offline run');
  await new Promise(resolve=>setTimeout(resolve,30));
 }
 const first=await call(root+'/workspace');
 assert.equal(first.deal.fundFit,'pass');
 await setMax(500_000);
 const newFit=await call(root+'/fund-fit');
 assert.equal(newFit.status,'fail');
 assert.notEqual(newFit.rubricVersionId,live.rubricVersionId);
 const current=await call(root+'/workspace');
 assert.equal(current.runs[0].fundFit,'pass','historical review is unchanged');
 assert.equal(current.deal.fundFit,'unknown','old fit cannot be presented as current');
 assert.equal(current.deal.suggestedResult,'watch_requires_review');
 assert.equal(current.deal.mandateStale,true);
});

test('restarting an existing project never repopulates intentionally blank mandate preferences',async t=>{
 const {call,dir,handles}=await sandbox(t);
 await call('/v1/vc/fund-settings',{thesis:'A specific strategy',targetStages:[],targetSectors:['Climate software'],targetGeographies:['United Kingdom'],checkSizeMin:100000,checkSizeMax:800000,hardExclusions:['Tobacco'],actor:'QA'},'PATCH');
 const again=await buildServer(dir,true);
 handles.push(again);
 const res=await again.inject({url:'/v1/vc/fund-settings',headers:{'x-proofdeck-client':'vc-web'}});
 assert.equal(res.statusCode,200);
 const {fund}=res.json();
 assert.deepEqual(fund.targetStages,[]);
 assert.deepEqual(fund.targetSectors,['Climate software']);
 assert.equal(fund.checkSizeMax,800000);
 assert.deepEqual(fund.hardExclusions,['Tobacco']);
});
