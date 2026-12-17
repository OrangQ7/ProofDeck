import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { getActor } from '../apps/vc-web/src/actor.ts';
import { vcApi } from '../apps/vc-web/src/api.ts';

test('the operator shown in the sidebar is also the actor recorded in the audit log', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pd-actor-locale-'));
  const app = await buildServer(dir);
  const original = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document };
  t.after(async () => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const created = await app.inject({
    method: 'POST', url: '/v1/vc/companies',
    payload: { name: 'Actor Locale QA', stage: 'Seed', actor: 'Test setup' },
  });
  assert.equal(created.statusCode, 201);
  const { dealId } = created.json();
  let actorSetting = null;
  globalThis.window = { localStorage: { getItem: () => actorSetting } };
  globalThis.document = { documentElement: { lang: 'en-GB' } };
  globalThis.fetch = async (url, init) => {
    const res = await app.inject({ method: init.method, url, headers: init.headers, payload: init.body });
    return new Response(res.body, { status: res.statusCode });
  };
  for (const [lang, saved, expected] of [
    ['en-GB', null, 'Analyst'], ['zh-CN', null, '分析师'],
    ['zh-CN', 'Grace Chen', 'Grace Chen'], ['en-GB', 'Grace Chen', 'Grace Chen'],
  ]) {
    actorSetting = saved;
    globalThis.document.documentElement.lang = lang;
    assert.equal(getActor(lang.startsWith('zh')), expected, 'sidebar');
    await vcApi.updateOwner(dealId, expected);
  }
  const db = new Database(join(dir, 'vc-web.sqlite'), { readonly: true });
  try {
    const log = db.prepare("SELECT actor, after_value FROM audit_events WHERE deal_id = ? AND action = 'deal.owner_updated' ORDER BY rowid").all(dealId);
    assert.deepEqual(log.map(row => [row.actor, JSON.parse(row.after_value).owner]), [
      ['Analyst', 'Analyst'], ['分析师', '分析师'], ['Grace Chen', 'Grace Chen'], ['Grace Chen', 'Grace Chen'],
    ]);
  } finally { db.close(); }
});
