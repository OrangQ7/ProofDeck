import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';

test('founder export uses the live sources, not a previously sent conflict snapshot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'proofdeck-founder-export-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });
  app = await buildServer(dir);
  const call = async (url, payload, status = 200, method = payload ? 'POST' : 'GET') => {
    const res = await app.inject({ method, url, payload, headers: { 'x-proofdeck-client': 'vc-web' } });
    assert.equal(res.statusCode, status, url + ' ' + res.body.slice(0, 250));
    return res.body ? res.json() : undefined;
  };
  const { dealId } = await call('/v1/vc/companies', { name: 'Synthetic Cedar Analytics', stage: 'Seed', actor: 'QA' }, 201);
  const root = '/v1/vc/deals/' + dealId;
  const add = async (filename, text) => {
    await call(root + '/materials', { filename, contentBase64: Buffer.from(text).toString('base64'), uploadedBy: 'QA' }, 201);
    await call(root + '/claims/analyze', { actor: 'QA' }, 201);
  };
  const exportAsk = async (locale = 'en') => (await call(root + '/dd-workflow/founder-request?locale=' + locale)).text;
  await add('pitch.md', 'November 2026 ARR GBP 1,200,000.');
  await add('finance_old.md', 'November 2026 ARR GBP 900,000.');
  await call(root + '/dd-requests/sync', {});
  const original = await call(root + '/dd-workflow');
  const request = original.requests.find(r => r.source === 'conflict');
  assert.ok(request);
  await call('/v1/vc/dd-requests/' + request.id, { status: 'requested' }, 200, 'PATCH');
  assert.match(await exportAsk(), /900K|900,000/i);
  const workspace = await call(root + '/workspace');
  const withdrawn = workspace.evidence.find(e => e.materialTitle === 'finance_old.md' && /900,000/.test(e.quotedText));
  assert.ok(withdrawn);
  await call('/v1/vc/evidence/' + withdrawn.id + '/disable', { reason: 'Finance corrected this figure', actor: 'QA' }, 204);
  const closedAsk = await exportAsk();
  assert.doesNotMatch(closedAsk, /differs across the documents|finance_old|900K|900,000/i);
  await add('finance_corrected.md', 'November 2026 ARR GBP 850,000.');
  await call(root + '/dd-requests/sync', {});
  const current = await exportAsk();
  assert.match(current, /850K|850,000/i);
  assert.match(current, /1\.2M|1,200,000/i);
  assert.doesNotMatch(current, /finance_old|900K|900,000/i);
  assert.match(await exportAsk('zh'), /850K|850,000|85万/i);
  const dd = await call(root + '/dd-workflow');
  assert.equal(dd.requests.find(r => r.id === request.id)?.status, 'requested');
});
