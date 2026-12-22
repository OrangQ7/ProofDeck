// For a local machine with outbound network access disabled by the host.
// This guards the Node APIs used by the tests. It cannot isolate the launching
// shell, native extensions, or system telemetry. It does not modify OS settings.
// Node 24, from the repository root, after the UI has been built:
// node --require ./scripts/phase3-offline.cjs --import tsx --test --test-isolation=none "tests/*.test.mjs"
// Local regression guard for this trusted suite, not a sandbox for untrusted code.
// All API requests are Fastify injections or explicit mocks. No ports are needed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { isMainThread } = require('node:worker_threads');

const root = fs.realpathSync(path.dirname(__dirname));
const spawnNode = cp.spawn;
require('./offline-only.cjs');
const denied = () => { throw Error('Offline regression: network and child tools disabled'); };
require('node:tls').connect = require('node:http2').connect = denied;
require('node:dgram').createSocket = denied;
for (const mod of [require('node:dns'), require('node:dns/promises')]) {
  for (const obj of [mod, mod.Resolver.prototype]) {
    for (const name of Object.getOwnPropertyNames(obj)) {
      if (/^(lookup|resolve|reverse)/.test(name)) obj[name] = denied;
    }
  }
}
globalThis.WebSocket = class { constructor() { denied(); } };

// Do not share API keys, proxy configuration, user inbox settings or trial databases.
// Pass only the optional paths that the public corpus checks hash before importing.
for (const k of Object.keys(process.env)) {
  if (!/^(SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|TMPDIR|LANG|LC_ALL|TZ|PROOFDECK_PUBLIC_PDFS|PROOFDECK_FINANCE_GOLD)$/i.test(k)) {
    delete process.env[k];
  }
}
Object.assign(process.env, {
  PATH: path.dirname(process.execPath), DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  POWERSHELL_TELEMETRY_OPTOUT: '1', VSCODE_TELEMETRY_LEVEL: 'off',
  OTEL_SDK_DISABLED: 'true', NO_UPDATE_NOTIFIER: '1', DO_NOT_TRACK: '1'
});
if (isMainThread) {
  const base = fs.realpathSync(os.tmpdir());
  const tmp = fs.mkdtempSync(path.join(base, 'pd-offline-'));
  const profile = path.join(tmp, 'home');
  fs.mkdirSync(profile);
  Object.assign(process.env, { TMPDIR: tmp, TEMP: tmp, TMP: tmp, HOME: profile, USERPROFILE: profile });
  os.homedir = () => profile;
  process.on('exit', () => {
    if (path.dirname(tmp) === base && fs.existsSync(tmp) && fs.realpathSync(tmp) === tmp) {
      fs.rmSync(tmp, {recursive:true, force:true, maxRetries:3});
    }
  });

  // The missing-UI regression is the only test requiring a second Node process.
  // Accept only its unmodified copy of web.mjs, fixed args, and the same preload.
  if (process.execArgv.includes('--test') && fs.realpathSync('.') === root) {
    cp.spawn = (file, args, options) => {
      if (file !== process.execPath ||
          JSON.stringify(args) !== JSON.stringify(['--import', 'tsx', 'web.mjs', '--serve']) ||
          typeof options?.cwd !== 'string' || path.dirname(options.cwd) !== root ||
          !/^\.pd-web-unbuilt-[a-zA-Z0-9]{6}$/.test(path.basename(options.cwd))) denied();
      const cwd = fs.realpathSync(options.cwd);
      if (cwd !== options.cwd || fs.readdirSync(cwd).join() !== 'web.mjs' ||
          !fs.readFileSync(path.join(cwd, 'web.mjs')).equals(fs.readFileSync(path.join(root, 'web.mjs')))) denied();
      return spawnNode(process.execPath, ['--require', __filename, '--import', 'tsx', 'web.mjs', '--serve'], {
        cwd, env: { ...process.env, PORT: '0', PUBLIC_ORIGIN: '', TMPDIR: cwd, TMP: cwd, TEMP: cwd },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false
      });
    };
  }
}
syncBuiltinESMExports();
