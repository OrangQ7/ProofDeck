import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { ImportModal } from '../apps/vc-web/src/components/ImportModal.tsx';

test('AI filing destination uses the deal round, not just the stage template', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pd-round-file-'));
  const app = await buildServer(dir);
  const previousReact = globalThis.React;
  globalThis.React = React;
  t.after(async () => {
    if (previousReact === undefined) delete globalThis.React;
    else globalThis.React = previousReact;
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const deal = async (input) => {
    const r = await app.inject({ method: 'POST', url: '/v1/vc/companies',
      payload: { name: 'Dove Labs', actor: 'QA', stage: 'Seed', ...input } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const seed = await deal({ roundName: 'Seed' });
  const extension = await deal({ existingCompanyId: seed.companyId, roundName: 'Seed Extension' });
  const aliases = await deal({ existingCompanyId: seed.companyId, stage: 'Series A', roundName: 'Ａ 轮' });
  const { items: deals } = (await app.inject({ url: '/v1/vc/dashboard' })).json();
  const filing = (roundName, ai = true) => renderToStaticMarkup(React.createElement(ImportModal, {
    locale: 'en', deals, files: [new File(['Fictional reviewed pitch note'], 'Investor note.md')],
    preview: { name: 'Dove Labs', roundName, stage: 'Seed', ...(ai ? { reviewRevision: 'fixture' } : {}) },
    onClose() {}, async onCreated() {},
  }));
  const option = (markup, dealId) => {
    const match = new RegExp('<option[^>]*value="' + dealId + '"[^>]*>').exec(markup);
    assert.ok(match, 'Deal should remain visible as an option: ' + dealId);
    return match[0];
  };

  assert.doesNotMatch(option(filing('Seed'), seed.dealId), /disabled/);
  assert.match(option(filing('Seed'), extension.dealId), /disabled/);
  assert.match(option(filing('Seed Extension'), seed.dealId), /disabled/);
  assert.doesNotMatch(option(filing('Seed Extension'), extension.dealId), /disabled/);
  assert.doesNotMatch(option(filing('Series A'), aliases.dealId), /disabled/);
  // Unreviewed local filing still leaves the source judgment to the analyst.
  assert.doesNotMatch(option(filing('Seed', false), extension.dealId), /disabled/);
});
