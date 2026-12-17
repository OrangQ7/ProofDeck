import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runDealDiagnostics } from '../apps/gateway/src/modules/vc-screening/deal-diagnostics-service.ts';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';

async function diagnostics(t, text) {
  const dir = await mkdtemp(join(tmpdir(), 'proofdeck-runway-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });
  app = await buildServer(dir);
  const call = async (url, payload, status=200) => {
    const res = await app.inject({ url, payload, method: payload ? 'POST' : 'GET', headers:{'x-proofdeck-client':'vc-web'} });
    assert.equal(res.statusCode, status, url + ' ' + res.body.slice(0, 200));
    return res.json();
  };
  const {dealId} = await call('/v1/vc/companies',{name:'Synthetic Galloway Finance',stage:'Seed',actor:'QA'},201);
  const root = '/v1/vc/deals/' + dealId;
  await call(root + '/materials', { filename:'accounts.md', contentBase64:Buffer.from(text).toString('base64'), uploadedBy:'QA' },201);
  await call(root + '/claims/analyze', {actor:'QA'},201);
  return (await call(root + '/diagnostics')).cashValley;
}
test('balance sheet scale without a currency is not a USD cash disclosure', () => {
  const table = heading => runDealDiagnostics({
    dealId:'test', requestedCheckSize:null, claims:[], openConflicts:[], latestRunCriteria:[],
    evidence:[heading, 'Cash and cash equivalents 2 1'].map((quotedText,i)=>({
      id:'e'+i,sourceVersionId:'accounts-source',materialTitle:'accounts.pdf',locationValue:'3',quotedText,
    })),
  }).cashValley;
  assert.equal(table('(In millions)').cashBalance,null);
  assert.equal(table('(In millions)').cashCurrency,undefined);
  const sterling = table('(Amounts in GBP millions)');
  assert.equal(sterling.cashBalance,2_000_000);
  assert.equal(sterling.cashCurrency,'GBP');
});
test('a historical cash balance cannot determine current runway with burn from a different year', async t => {
  const result = await diagnostics(t, 'Cash balance £2m as of 2023.\n\nMonthly net burn £200,000 in 2025.\n\nRaising £1m.');
  assert.equal(result.runwayMonths,null);
  assert.equal(result.postRoundRunwayMonths,null);
  assert.equal(result.status,'insufficient_data');
});
test('matching currency and period preserve valid pre- and post-round calculations', async t => {
  for (const [symbol, currency] of [['£','GBP'], ['€','EUR'], ['$','USD']]) {
    await t.test(currency, async child => {
      const result = await diagnostics(child, `Cash balance ${symbol}2m as of 2025.\n\nMonthly net burn ${symbol}200,000 in 2025.\n\nRaising ${symbol}2m.`);
      assert.equal(result.cashCurrency,currency);
      assert.equal(result.runwayMonths,10);
      assert.equal(result.postRoundRunwayMonths,20);
      assert.equal(result.status,'covered');
    });
  }
});
