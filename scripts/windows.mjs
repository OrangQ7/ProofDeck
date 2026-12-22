// node scripts/windows.mjs <new-output-dir> <Node-v24.14.1-LICENSE>
// Prepare a self-contained Windows x64 build. Run the Vite production build first.
import {build} from 'esbuild';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,readdirSync,existsSync} from 'node:fs';
import {join,resolve,dirname,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {brotliCompressSync,constants} from 'node:zlib';
import {verifyRelease} from './rc.mjs';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'..');
process.chdir(root);
const info=verifyRelease();
assert.ok(info.matchesTestedNode && process.platform==='win32' && process.arch==='x64');
const dest=resolve(process.argv[2]);
const license=readFileSync(process.argv[3]);
assert.equal(createHash('sha1').update('blob '+license.length+'\0').update(license).digest('hex'),'403ea3c5717087b20e9cddaa2b4881256b6b4858');
mkdirSync(dest);
const out=f=>join(dest,f);
function copy(file,target=file) {
  const destFile=out(target);
  mkdirSync(dirname(destFile),{recursive:true});
  copyFileSync(file,destFile);
}
function tree(dir,keep=()=>true) {
  for(const item of readdirSync(dir,{recursive:true,withFileTypes:true})) {
    if(!item.isFile())continue;
    const file=join(item.parentPath,item.name).replaceAll('\\','/');
    if(keep(file.slice(dir.length+1)))copy(file);
  }
}
copy(process.execPath,'runtime/node.exe');
writeFileSync(out('runtime/LICENSE.txt'),license);
copy('scripts/portable-server.mjs','serve.mjs');
for(const file of ['LICENSE','NOTICE','ProofDeck-CN-Offline.html','ProofDeck-Demo.html'])copy(file);
tree('examples');
tree('apps/gateway/drizzle');
tree('dist');
for(const file of readdirSync('dist/assets')){
  const dest=out('dist/assets/'+file);
  const fileBytes=readFileSync(dest);
  if(fileBytes.length>2000)writeFileSync(dest+'.br',brotliCompressSync(fileBytes,{params:{[constants.BROTLI_PARAM_QUALITY]:6}}));
}
// The gateway's relative URL for migrations and examples is preserved.
// Native modules and runtime readers that look up their own files stay on disk.
const meta=await build({entryPoints:['apps/gateway/scripts/vc-web-server.ts'],
  outfile:out('apps/gateway/scripts/vc-web-server.mjs'),bundle:true,platform:'node',target:'node24',format:'esm',metafile:true,
  external:['fastify','unpdf','@napi-rs/canvas','better-sqlite3','@aws-sdk/client-s3'],
  banner:{js:"import { createRequire as makeRequire } from 'node:module';const require = makeRequire(import.meta.url); const __dirname = import.meta.dirname; const __filename = import.meta.filename;"}});
const lock=JSON.parse(readFileSync('package-lock.json','utf8')).packages;
const installed=new Set();
function include(dir){
  if(installed.has(dir))return;
  const pkg=lock[dir];
  if(!pkg||!existsSync(dir+'/package.json'))throw Error('Missing package: '+dir);
  installed.add(dir);
  for(const key of Object.keys({...pkg.dependencies,...pkg.optionalDependencies})){
    let base=dir;
    for(;;){
      const sub=(base?base+'/':'')+'node_modules/'+key;
      if(lock[sub]&&existsSync(sub+'/package.json')){include(sub);break}
      if(!base){if(pkg.optionalDependencies?.[key])break;throw Error('Missing '+dir+' -> '+key)}
      base=base.replace(/(?:^|\/)node_modules\/[^/]+(?:\/[^/]+)?$/,'');
    }
  }
}
for(const item of Object.values(meta.metafile.outputs).flatMap(x=>x.imports)){
  if(!item.external||item.path.startsWith('node:'))continue;
  const dir='node_modules/'+item.path.split('/').slice(0,item.path.startsWith('@')?2:1).join('/');
  if(lock[dir])include(dir);
}
include('node_modules/@napi-rs/canvas-win32-x64-msvc');
for(const dir of installed){
  tree(dir,rel=>{
    if(/^(node_modules|tests?|docs?|examples?|benchmark|coverage|\.github|__tests__|fixtures|\.bin)\//i.test(rel)||/\.(?:map|d\.ts|d\.mts|d\.cts|ts|tsx|tsbuildinfo|log|pem|key)$/i.test(rel))return false;
    if(dir==='node_modules/better-sqlite3' && /^(deps|src|prebuilds)\//.test(rel))return rel==='prebuilds/win32-x64.node';
    if(dir==='node_modules/exceljs' && /^dist\//.test(rel))return false;
    return true;
  });
}
tree('node_modules/pdfjs-dist',rel=>/^(?:cmaps\/|standard_fonts\/|LICENSE|package.json)/.test(rel));
let notices='';
for(const [dir,entry] of Object.entries(lock)){
  if(!dir||!existsSync(dir+'/package.json'))continue;
  const license=readdirSync(dir).find(f=>/^(?:license|licence|copying)(?:\.(?:md|txt))?$/i.test(f));
  notices+=dir+' '+entry.version+' '+(entry.license||'')+'\n'+(license?readFileSync(dir+'/'+license,'utf8'):'')+'\n\n';
}
writeFileSync(out('ThirdPartyNotices.txt'),notices);
writeFileSync(out('version.json'),JSON.stringify(info,null,2)+'\n');
writeFileSync(out('Start-ProofDeck.cmd'),[
  '@echo off','setlocal','cd /d "%~dp0" || exit /b 1','set "NODE_OPTIONS="','set "NODE_PATH="','set "PD_AI_DATA="',
  'set "VC_WEB_PORT=5228"','title ProofDeck RC10 - Keep this window open',
  'echo Starting ProofDeck RC10 on this computer. Leave this window open.',
  'if /i "%~1"=="--no-browser" (','  "runtime\\node.exe" serve.mjs --no-browser',') else (','  "runtime\\node.exe" serve.mjs',')',
  'set "STATUS=%ERRORLEVEL%"','if not "%STATUS%"=="0" pause','exit /b %STATUS%',''
].join('\r\n'));
copy('docs/RC10-start.txt','README.txt');
console.log(info.id,installed.size,'runtime packages',relative(process.cwd(),dest));
