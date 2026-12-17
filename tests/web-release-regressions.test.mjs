import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTrial } from '../web.mjs';
import { validateMaterials } from '../apps/vc-web/src/material-import.ts';

test('a source-only web trial fails before listening when the prebuilt UI is missing', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  // A child folder resolves the real dependencies without requiring link privileges.
  const dir = await mkdtemp(join(root, '.pd-web-unbuilt-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  await copyFile(join(root, 'web.mjs'), join(dir, 'web.mjs'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'web.mjs', '--serve'], {
    cwd: dir,
    env: { ...process.env, PORT: '0', PUBLIC_ORIGIN: '', TMPDIR: dir, TMP: dir, TEMP: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { code, output } = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Unbuilt trial did not exit'));
    }, 10_000);
    const collect = chunk => {
      output += chunk;
      // The old version starts listening. Stop it immediately rather than wait the full timeout.
      if (/ProofDeck Web +http/.test(output)) child.kill();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', err => { clearTimeout(timeout); reject(err); });
    child.once('close', code => { clearTimeout(timeout); resolve({ code, output }); });
  });
  assert.equal(code, 1, output);
  assert.match(output, /npm run web:build/);
  assert.doesNotMatch(output, /ProofDeck Web +http/);
});

test('trial rejects a report before encoding when its upload would exceed the trial wire limit', async t => {
  const origin = 'http://127.0.0.1:5198';
  const app = await createTrial({ origin });
  t.after(() => app.close());

  const tooLarge = { name: 'Annual-report.pdf', size: 93_000_000 };
  // Fastify rejects Content-Length before reading the body. Test the wire size without
  // allocating a 124 MB Base64 payload or storing an uploaded document.
  const response = await app.inject({
    method: 'POST', url: '/v1/vc/imports/profile-preview',
    headers: {
      host: new URL(origin).host, origin, 'x-proofdeck-client': 'vc-web',
      'content-type': 'application/json', 'content-length': String(4 * Math.ceil(tooLarge.size / 3) + 80),
    },
    payload: '{}',
  });
  assert.equal(response.statusCode, 413);
  assert.match(validateMaterials([tooLarge], false, true) ?? '', /80 MiB/);
  assert.match(validateMaterials([tooLarge], true, true) ?? '', /80 MiB/);
  assert.equal(validateMaterials([{ ...tooLarge, size: 80 * 1024 * 1024 }], false, true), null);
  assert.equal(validateMaterials([tooLarge], false, false), null);
  assert.match(validateMaterials([{ ...tooLarge, size: 100 * 1024 * 1024 + 1 }], false, false) ?? '', /100 MiB/);
});
