import { build, preview } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';

import { readFileSync, existsSync } from 'node:fs';
const root = import.meta.dirname;
if (existsSync(resolve(root,'release-lock.json'))) {
  try {
    const {verifyRelease} = await import('./scripts/rc.mjs');
    const release = verifyRelease();
    console.log('ProofDeck '+release.id+' | '+release.rawBuild+' | Node '+release.node);
  } catch (error) {
    console.warn('Unverified ProofDeck build. Run npm run rc:verify before benchmarking. '+error.message);
  }
}
const blue = process.argv.includes('--blue');
const define = blue ? {} : {__PD_CN__:JSON.stringify(readFileSync(resolve(root,'ProofDeck-CN-Offline.html'),'utf8')),__PD_OFFLINE__:JSON.stringify(readFileSync(resolve(root,'ProofDeck-Demo.html'),'utf8'))};
const ui = resolve(root, blue ? 'apps/vc-web-blue' : 'apps/vc-web');
const outDir = resolve(blue ? ui : root, 'dist');
if(process.argv.includes('--build-only')){
  await build({define,configFile:false,root:ui,envFile:false,publicDir:false,logLevel:'warn',build:{outDir,emptyOutDir:true,chunkSizeWarningLimit:1300},plugins:[react()]})
  process.exit(0)
}
const host = '127.0.0.1';
const port = Number(process.env.VC_WEB_PORT || (blue ? 5230 : 5228));
const apiPort = Number(process.env.VC_GATEWAY_PORT || (blue ? 4330 : 4328));
if (![port, apiPort].every(p=>Number.isInteger(p)&&p>0&&p<65536) || port===apiPort)
  throw new Error('Choose two different valid port numbers.');
const target = 'http://' + host + ':' + apiPort;
const token = randomBytes(32).toString('hex');
for (const name of ['NXCORE_AI_API_KEY','ANTHROPIC_API_KEY','OPENAI_API_KEY','NXCORE_AI_BASE_URL','NXCORE_AI_MODEL']) delete process.env[name];
const uk = process.argv.includes('--uk');
const data = process.env.PD_AI_DATA || (blue
  ? resolve(root, 'data', uk ? 'blue-uk' : 'blue-cn')
  : uk ? resolve(root, 'data', 'uk') : resolve(root, 'data'));
Object.assign(process.env, { VC_GATEWAY_PORT: String(apiPort), VC_WEB_DATA_DIR: data,
  PROOFDECK_API_TOKEN: token, NXCORE_VC_PDF_VISION:'off' });
await mkdir(data,{recursive:true});
const common = { define, configFile:false, root:ui, envFile:false, publicDir:false, logLevel:'warn', build:{outDir,emptyOutDir:true,chunkSizeWarningLimit:1300} };
if(!process.argv.includes('--built'))await build({...common, plugins:[react()]});
const { main } = await import('./apps/gateway/scripts/vc-web-server.ts');
await main(uk);
let ready = false;
for (let tries=0;tries<120;tries++) {
  await sleep(250);
  try {
    const response=await fetch(target+'/health',{signal:AbortSignal.timeout(1500)});
    if ((await response.json()).ok) {ready=true; break;}
  } catch {}
}
if (!ready) throw new Error('Gateway startup timed out. Check the data directory and port.');
await preview({...common,plugins:[{name:'local-only',configurePreviewServer(server){server.middlewares.use((req,res,next)=>{if(req.headers.host!==host+':'+port || req.headers.origin && req.headers.origin!=='http://'+host+':'+port) {res.statusCode=403;res.end();return} next()})}}],preview:{host,port,strictPort:true,cors:false,proxy:{
  '^/v1/':{target,headers:{'x-proofdeck-token':token}},'^/health$':{target}
}}});
console.log('\nProofDeck   http://'+host+':'+port+(uk ? '/?lang=en' : '/')+'   |   Ctrl+C to stop\n');

if(process.platform==='win32'&&process.argv.includes('--open')){
 const {execFile}=await import('node:child_process')
 execFile('explorer.exe',['http://'+host+':'+port+(uk ? '/?lang=en' : '/?lang=zh')],{windowsHide:true},()=>{})
}
