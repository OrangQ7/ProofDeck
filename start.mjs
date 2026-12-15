import { build, preview } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';

const root = import.meta.dirname;
const ui = resolve(root, 'apps/vc-web');
const outDir = resolve(root, 'dist');
const host = '127.0.0.1';
const port = Number(process.env.VC_WEB_PORT || 5178);
const apiPort = Number(process.env.VC_GATEWAY_PORT || 4318);
if (![port, apiPort].every(p=>Number.isInteger(p)&&p>0&&p<65536) || port===apiPort)
  throw new Error('Choose two different valid port numbers.');
const target = 'http://' + host + ':' + apiPort;
const token = randomBytes(32).toString('hex');
for (const name of ['NXCORE_AI_API_KEY','ANTHROPIC_API_KEY','OPENAI_API_KEY','NXCORE_AI_BASE_URL','NXCORE_AI_MODEL']) delete process.env[name];
const data = resolve(root, 'data');
Object.assign(process.env, { VC_GATEWAY_PORT: String(apiPort), VC_WEB_DATA_DIR: data,
  PROOFDECK_API_TOKEN: token, NXCORE_VC_PDF_VISION:'off' });
await mkdir(data,{recursive:true});
await writeFile(resolve(data,'runtime-config.json'),JSON.stringify({provider:'local',pdfVisionMode:'off'}),{flag:'wx',mode:0o600})
  .catch(e=>{if(e.code!=='EEXIST') throw e;});
const common = { configFile:false, root:ui, envFile:false, publicDir:false, logLevel:'warn', build:{outDir,emptyOutDir:true,chunkSizeWarningLimit:1300} };
await build({...common, plugins:[react()]});
const { main } = await import('./apps/gateway/scripts/vc-web-server.ts');
await main();
let ready = false;
for (let tries=0;tries<120;tries++) {
  await sleep(250);
  try {
    const response=await fetch(target+'/health',{signal:AbortSignal.timeout(1500)});
    if ((await response.json()).ok) {ready=true; break;}
  } catch {}
}
if (!ready) throw new Error('Gateway startup timed out. Check the data directory and port.');
await preview({...common,preview:{host,port,strictPort:true,cors:false,proxy:{
  '^/v1/':{target,headers:{'x-proofdeck-token':token}},'^/health$':{target}
}}});
console.log('\nProofDeck   http://'+host+':'+port+'   |   Ctrl+C to stop\n');
