import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'proofdeck-forensics-evidence-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });
  app = await buildServer(dir);
  const call = async (method, url, payload, status = 200) => {
    const res = await app.inject({ method, url, payload, headers: { 'x-proofdeck-client': 'vc-web' } });
    assert.equal(res.statusCode, status, url + ' ' + res.body.slice(0, 200));
    return res.json();
  };
  const { dealId } = await call('POST', '/v1/vc/companies', { name: 'Synthetic Halden Cloud', stage: 'Seed', actor: 'QA' }, 201);
  return { call, root: '/v1/vc/deals/' + dealId };
}

test('reported growth is not presented as organic before all three adjustments are entered', async t => {
  const { call, root } = await project(t);
  const url = root + '/forensics';
  const initial = await call('GET', url);
  const raw = await call('PUT', url, { commercial: { ...initial.input.commercial, reportedGrowthPct: 37 } });
  assert.equal(raw.output.commercial.organicGrowthPct, null);
  const partial = await call('PUT', url, { commercial: { ...raw.input.commercial, maImpactPct: 12, fxImpactPct: -2 } });
  assert.equal(partial.output.commercial.organicGrowthPct, null);
  const complete = await call('PUT', url, { commercial: { ...partial.input.commercial, accountingImpactPct: 0 } });
  assert.equal(complete.output.commercial.organicGrowthPct, 27);
  assert.equal((await call('GET',url)).output.commercial.organicGrowthPct, 27);
});

test('material that explicitly denies a strategy does not make it an active diligence finding', async t => {
  const { call, root } = await project(t);
  await call('POST', root + '/materials', { filename: 'clarification.md', uploadedBy: 'QA', contentBase64: Buffer.from(
    'We are a software vendor and do not report GMV. Network effects are not a claimed advantage. Our strategy is not a roll-up.'
  ).toString('base64') }, 201);
  const review = await call('GET', root + '/forensics');
  assert.equal(review.input.commercial.businessModel, null);
  assert.equal(review.input.moat.claimsNetworkEffect,false);
  assert.equal(review.input.maExit.startupReliesOnRollup,false);
  assert.equal(review.output.alerts.some(a => ['fake_network_effect','longer_odds_ma_strategy'].includes(a.code)),false);
  const analyst = await call('PUT', root + '/forensics', { maExit: { ...review.input.maExit, startupReliesOnRollup: true } });
  assert.ok(analyst.output.alerts.some(a=>a.code==='longer_odds_ma_strategy'));
});
