import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { ApiRequestError } from '../apps/vc-web/src/api.ts';
import { LoadFailure } from '../apps/vc-web/src/components/LoadFailure.tsx';

test('another tab resetting the case offers to reopen its current instance, not retry the discarded ID', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pd-reset-recovery-'));
  const app = await buildServer(dir, true);
  const previousReact = globalThis.React;
  globalThis.React = React;
  t.after(async () => {
    if (previousReact === undefined) delete globalThis.React;
    else globalThis.React = previousReact;
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = '/v1/demo/uk';
  const headers = { 'x-proofdeck-client': 'vc-web' };
  const req = (path, payload) => app.inject({ method: payload ? 'POST' : 'GET', url: base + path, payload, headers });
  const old = (await req('/open', {})).json().dealId;
  const current = (await req('/reset', { dealId: old })).json().dealId;
  assert.notEqual(old, current);
  const stalePath = '/vc/deals/' + old + '/workspace';
  const stale = await req(stalePath);
  assert.equal(stale.statusCode, 404);
  assert.equal((await req(stalePath)).statusCode, 404);

  const props = { locale:'en', error:new ApiRequestError('missing','Case missing',stale.statusCode), retry(){}, onBack(){} };
  const usual = renderToStaticMarkup(React.createElement(LoadFailure, props));
  assert.match(usual, />Retry<\/button>/);
  const casePage = renderToStaticMarkup(React.createElement(LoadFailure, { ...props, onReopenDemo() {} }));
  assert.match(casePage, />Reopen demo<\/button>/);
  assert.doesNotMatch(casePage, />Retry<\/button>/);

  const reopened = (await req('/open', {})).json().dealId;
  assert.equal(reopened, current);
  assert.equal((await req('/vc/deals/' + reopened + '/workspace')).statusCode, 200);
  assert.deepEqual((await app.inject({ url:'/v1/vc/dashboard' })).json().items, []);
});
