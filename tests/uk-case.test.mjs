import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { preferredLanguage } from '../apps/vc-web/src/case-mode.ts';

test('first visit respects language preference and an explicit link takes priority', () => {
  for (const [query, browser, lang] of [
    ['', 'en-GB', 'en'], ['', 'zh-Hant', 'zh'], ['', 'fr-FR', 'en'],
    ['?lang=zh', 'en-GB', 'zh'], ['?lang=en', 'zh-CN', 'en'], ['?lang=unknown', 'zh', 'zh'],
  ]) assert.equal(preferredLanguage(query, browser), lang);
});

test('UK and Chinese cases have independent fund rules, currencies and reset actions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'proofdeck-case-switch-'));
  const app = await buildServer(dir, true);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function req(path, payload, expected = 200) {
    const res = await app.inject({ url: '/v1/' + path, method: payload ? 'POST' : 'GET', payload,
      headers: { 'x-proofdeck-client': 'vc-web' } });
    assert.equal(res.statusCode, expected, path + ' ' + res.body.slice(0, 160));
    return res.json();
  }
  const workspace = (demo, id) => req(demo + '/vc/deals/' + id + '/workspace');
  const personal = (await req('vc/fund-settings')).fund;
  assert.equal(personal.baseCurrency, 'GBP');
  assert.equal(personal.defaultCheckSize, null);
  assert.deepEqual(personal.targetGeographies, ['United Kingdom']);
  for (const [name, key] of [['Brackenfield', 'uk'], ['Chengchuan', 'cn']]) {
    for (const type of ['Seed', 'Finance']) {
      const file = await readFile(new URL('../examples/' + name + '-' + type + '.pdf', import.meta.url));
      const redirect = await req('vc/imports/profile-preview', { filename: 'renamed.pdf', contentBase64: file.toString('base64') }, 409);
      assert.equal(redirect.demoCase, key);
    }
  }
  const uk = await req('demo/uk/open', {});
  const cn = await req('demo/open', {});
  assert.notEqual(cn.dealId, uk.dealId);
  for (const [demo, id, geography, currency] of [
    ['demo/uk', uk.dealId, 'United Kingdom', 'GBP'], ['demo', cn.dealId, 'China', 'USD'],
  ]) {
    const w = await workspace(demo, id);
    assert.equal(w.deal.fundFit, 'pass');
    assert.equal(w.deal.geography, geography);
    assert.equal(w.originalTransaction.round.currency, currency);
    assert.deepEqual(w.mrrHistory.map(row => row.currency), [currency, currency, currency]);
    assert.deepEqual(w.conflicts, []);
  }
  await req('demo/uk/vc/deals/' + uk.dealId + '/demo-finance', {});
  assert.equal((await workspace('demo/uk', uk.dealId)).conflicts.length, 1);
  assert.deepEqual((await workspace('demo', cn.dealId)).conflicts, []);
  await req('demo/reset', { dealId: uk.dealId }, 409);
  const next = await req('demo/uk/reset', { dealId: uk.dealId });
  assert.notEqual(uk.dealId, next.dealId);
  assert.deepEqual((await workspace('demo/uk', next.dealId)).conflicts, []);
  assert.equal((await req('demo/open', {})).dealId, cn.dealId);
  assert.deepEqual((await req('vc/dashboard')).items, []);
});
