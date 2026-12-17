import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServer } from '../apps/gateway/scripts/vc-web-server.ts';
import { reviewDocument } from '../apps/gateway/src/modules/vc-screening/ai-import.ts';
import { AnthropicStructuredScreeningRuntime } from '../apps/gateway/src/modules/vc-screening/anthropic-screening-runtime.ts';
import { AnthropicPdfVisionProvider } from '../apps/gateway/src/modules/vc-screening/pdf-vision-parser.ts';

const headers = { 'x-proofdeck-client': 'vc-web' };
const settings = { provider: 'anthropic', apiKey: 'mock-only', model: 'fixture', pdfVisionMode: 'off' };
const mocked = (t, object) => {
  const original = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(String(url));
    return Response.json({ content:[{ type:'text', text:JSON.stringify(object) }], stop_reason:'end_turn' });
  };
  t.after(() => { globalThis.fetch = original; });
  return urls;
};

test('Anthropic import, screening and PDF vision agree on a proxy URL ending in /v1', async t => {
  const urls = mocked(t, { company:'Dove Labs', companyQuote:'Dove Labs', round:'Seed', roundQuote:'Seed', facts:[], kind:'deck' });
  const cfg = { ...settings, baseUrl:'https://proxy.invalid/anthropic/v1/' };
  const signal = new AbortController().signal;
  const review = await reviewDocument(cfg, 'Dove Labs\nSeed', 0, signal);
  assert.equal(review.company?.value, 'Dove Labs');
  await new AnthropicStructuredScreeningRuntime(cfg).evaluate({ dimensionKey:'team' }, signal);
  await new AnthropicPdfVisionProvider(cfg).extractSlide({
    pageNo:1, pngBuffer:Buffer.from('Fixture, request is intercepted'), nativeText:'', filename:'sample.pdf',
  });
  assert.deepEqual(urls, Array(3).fill('https://proxy.invalid/anthropic/v1/messages'));
});

test('Anthropic Copilot sends its reviewed context only to the chosen endpoint', async t => {
  const urls = mocked(t, { reply:'Fictional model output', proposals:[] });
  const dir = await mkdtemp(join(tmpdir(), 'pd-copilot-endpoint-'));
  const app = await buildServer(dir);
  t.after(async () => { await app.close(); await rm(dir, { recursive:true, force:true }); });
  const chosen = 'https://proxy.invalid/anthropic';
  const config = await app.inject({ method:'PUT', url:'/v1/vc/runtime-config', headers,
    payload:{ ...settings, baseUrl:chosen } });
  assert.equal(config.statusCode, 200, config.body);
  const created = await app.inject({ method:'POST', url:'/v1/vc/companies', headers,
    payload:{ name:'Dove Labs', stage:'Seed', actor:'QA' } });
  assert.equal(created.statusCode, 201, created.body);
  const { dealId } = created.json();
  const reply = await app.inject({ method:'POST', url:'/v1/vc/copilot/propose', headers,
    payload:{ instruction:'Explain this fictional deal in one sentence.', locale:'en', dealIds:[dealId] } });
  assert.equal(reply.statusCode, 200, reply.body);
  assert.equal(reply.json().engine, 'anthropic:fixture');
  assert.deepEqual(urls, [chosen + '/v1/messages']);
});
