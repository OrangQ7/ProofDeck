import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { extractAllClaimFields } from '../apps/gateway/src/modules/vc-screening/claim-service.ts';
import { buildMarkdownMemo } from '../apps/vc-web/src/components/IcMemoModal.tsx';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('missing recurring revenue does not borrow the next figure across currencies, layout or language', () => {
  const inputs = [
    ['ARR was not disclosed, revenue £2.4m.', 'arr', 'revenue', 2_400_000, 'GBP'],
    ['ARR was not stated, revenue £2.4m.', 'arr', 'revenue', 2_400_000, 'GBP'],
    ['ARR is confidential, revenue €2.4m.', 'arr', 'revenue', 2_400_000, 'EUR'],
    ['ARR: N / A | MRR $125,000', 'arr', 'mrr', 125_000, 'USD/month'],
    ['公司暂不公开ARR，营业收入人民币320万元', 'arr', 'revenue', 3_200_000, 'CNY'],
    ['ARR: n/a | MRR $125,000', 'arr', 'mrr', 125_000, 'USD/month'],
    ['未披露 ARR，营业收入人民币 320 万元', 'arr', 'revenue', 3_200_000, 'CNY'],
    ['ARR 尚未披露，本轮融资 200 万美元', 'arr', 'funding_raised', 2_000_000, 'USD'],
    ['MRR: TBD; ARR EUR 1,200,000', 'mrr', 'arr', 1_200_000, 'EUR/year'],
    ['Annual recurring revenue (ARR): not yet available | MRR £25k', 'arr', 'mrr', 25_000, 'GBP/month'],
  ];
  for (const [line, missing, present, amount, unit] of inputs) {
    const fields = extractAllClaimFields(line);
    assert.equal(fields.some(f => f.metricKey === missing), false, line);
    assert.ok(fields.some(f => f.metricKey === present && f.normalizedValueNumeric === amount && f.normalizedUnit === unit), line);
  }
  for (const line of ['ARR £1.2m', 'ARR - £1.2m', 'ARR £1.2m | MRR £100,000']) {
    assert.ok(extractAllClaimFields(line).some(f => f.metricKey === 'arr' && f.normalizedValueNumeric === 1_200_000), line);
  }
});

test('investor flow distinguishes revenue, sourced MRR and derived metrics through the exported memo', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pd-investor-flow-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });
  app = await buildServer(dir);
  async function call(url,payload,status=200){
    const response=await app.inject({url,headers:{'x-proofdeck-client':'vc-web'},method:payload?'POST':'GET',payload});
    assert.equal(response.statusCode,status,url+' '+response.body.slice(0,250));
    return response.json();
  }
  const { dealId }=await call('/v1/vc/companies',{name:'Synthetic Sander Analytics',stage:'Seed',actor:'QA'},201);
  const path='/v1/vc/deals/'+dealId;
  async function upload(filename,body) {
    await call(path+'/materials',{filename,contentBase64:Buffer.from(body).toString('base64'),uploadedBy:'QA'},201);
    await call(path+'/claims/analyze',{actor:'QA'},201);
  }
  await upload('Seed-pitch.md','# Synthetic Sander Analytics\n\nFY2025 ARR was not disclosed, revenue £2.4m.');
  const {input}=await call(path+'/valuation');
  assert.equal(input.arrBasis.metric,'revenue');
  assert.equal(input.arrBasis.originalAmount,2_400_000);
  await upload('Finance-review.md','# Finance review\n\nFY2025 revenue £2.1m.\n\nDecember 2025 MRR £100,000.');
  const w=await call(path+'/workspace');
  assert.deepEqual(w.conflicts.map(c=>c.metricKey),['revenue']);
  await call(path+'/dd-risks/import',{});
  await call(path+'/dd-requests/sync',{});
  const repeated=await call(path+'/dd-requests/sync',{});
  assert.equal(repeated.added,0);
  const dd=await call(path+'/dd-workflow');
  assert.equal(dd.requests.filter(r=>r.source==='conflict').length,1);
  assert.equal(dd.riskGate.gate,'blocked');
  const after=await call(path+'/valuation');
  const en=buildMarkdownMemo('en',w,w.runs[0]??null,after.output,null,dd);
  const zh=buildMarkdownMemo('zh',w,w.runs[0]??null,after.output,null,dd);
  assert.match(en,/Source MRR: £100K\/mo.*£1\.2M\/yr.*not reported ARR/);
  assert.match(zh,/材料披露 MRR £100K\/月.*£1\.2M.*不是材料披露的 ARR/);
  assert.match(en,/\[CONFLICT\].*2\.4M.*2\.1M/);
  assert.doesNotMatch(en,/ARR · The source reports £1\.2M/);
});

test('unresolved revenue conflicts with a missing FX rate never surface one adopted figure', async t => {
  const dir=await mkdtemp(join(tmpdir(),'pd-conflicted-rate-'));
  let app;
  t.after(async()=>{ await app?.close(); await rm(dir,{recursive:true,force:true}); });
  app=await buildServer(dir);
  async function call(url,payload){
    const res=await app.inject({url,method:payload?'POST':'GET',payload,headers:{'x-proofdeck-client':'vc-web'}});
    assert.ok(res.statusCode<300,url+' '+res.body.slice(0,200)); return res.json();
  }
  const {dealId}=await call('/v1/vc/companies',{name:'Synthetic Borderwood Ltd',stage:'Seed',actor:'QA'});
  const root='/v1/vc/deals/'+dealId;
  for(const [filename,amount] of [['pitch.md','1,200,000'],['accounts.md','900,000']]) {
    await call(root+'/materials',{filename,contentBase64:Buffer.from(`November 2026 ARR GBP ${amount}.`).toString('base64'),uploadedBy:'QA'});
    await call(root+'/claims/analyze',{actor:'QA'});
  }
  const value=await call(root+'/valuation');
  const w=await call(root+'/workspace');
  assert.equal(w.conflicts.length,1);
  assert.equal(value.input.arrBasis.kind,'unverified_conflict');
  assert.equal(value.input.arrBasis.originalAmount,undefined);
  const memo=buildMarkdownMemo('en',w,null,value.output,null,null);
  assert.match(memo,/ARR figures conflict. No single figure has been adopted./);
  assert.match(memo,/GBP 1\.2M/);
  assert.match(memo,/GBP 900K/);
});
