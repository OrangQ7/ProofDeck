import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('Windows source launcher rebuilds the UI on both launch paths and propagates failures', async () => {
  const source = await readFile(new URL('../Start-ProofDeck.cmd', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /--built|--build-only|dist\\index\.html/i);
  assert.match(source, /if \/i "%~1"=="--no-browser" \(\r?\n\s+node --import tsx start\.mjs\r?\n\) else \(\r?\n\s+node --import tsx start\.mjs --open\r?\n\)/i);
  assert.match(source, /set "PD_EXIT=%ERRORLEVEL%"[\s\S]*exit \/b %PD_EXIT%/i);
});
