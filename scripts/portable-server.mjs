// Copied beside dist/ in the Windows distribution. No dev server or build required.
import { createServer } from 'node:http';
import { readFileSync,readdirSync,existsSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';

const root=import.meta.dirname;
const host='127.0.0.1', port=Number(process.env.VC_WEB_PORT||5228);
if (!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid port');
const origin='http://'+host+':'+port;
const uk=process.argv.includes('--uk');
const data=process.env.PD_AI_DATA||resolve(root,'data',uk?'uk':'');
for(const key of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','NXCORE_AI_API_KEY','NXCORE_AI_BASE_URL','NXCORE_AI_MODEL']) delete process.env[key];
const token=randomBytes(32).toString('hex');
Object.assign(process.env,{PROOFDECK_API_TOKEN:token,NXCORE_VC_PDF_VISION:'off',VC_WEB_DATA_DIR:data});

const assets=join(root,'dist','assets');
const index=readFileSync(join(root,'dist','index.html'));
const files=new Map(readdirSync(assets).filter(f=>/^[\w.-]+\.(js|css)$/.test(f)).map(f=>['/assets/'+f,join(assets,f)]));
const {buildServer}=await import('./apps/gateway/scripts/vc-web-server.mjs');
const api=await buildServer(data,uk);
await api.ready();
const server=createServer((req,res)=>{
  const h=req.headers;
  const deny=code=>{res.writeHead(code,{'cache-control':'no-store'});res.end()};
  if(h.host!==host+':'+port || (h.origin&&h.origin!==origin) ||
    (h['sec-fetch-site']&& !['none','same-origin'].includes(h['sec-fetch-site']) && h['sec-fetch-mode']!=='navigate'))return deny(403);
  const path=req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cache-Control','no-store');
  if(path==='/health'||path.startsWith('/v1/')){
    // The blank workbook is a direct download link. Project data always
    // requires an explicit client header, including GET requests.
    const template=req.method==='GET' && path==='/v1/vc/valuation-template.xlsx';
    if(path!=='/health' && !template && h['x-proofdeck-client']!=='vc-web')return deny(403);
    h['x-proofdeck-token']=token;
    return api.routing(req,res);
  }
  if(req.method!=='GET'&&req.method!=='HEAD')return deny(405);
  if(['/','/workspace','/demo'].includes(path)){
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(index);
  }
  const file=files.get(path);
  if(!file)return deny(404);
  try{
    const compressed=/\bbr\b/.test(h['accept-encoding']||'')&&existsSync(file+'.br');
    const bytes=readFileSync(file+(compressed?'.br':''));
    res.setHeader('Cache-Control','private, max-age=31536000, immutable');
    res.setHeader('Vary','Accept-Encoding');
    if(compressed)res.setHeader('Content-Encoding','br');
    res.setHeader('Content-Type',file.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8');
    res.setHeader('Content-Length',bytes.length);
    res.end(bytes);
  }catch{deny(500)}
});
server.once('error',async e=>{
  console.error(e.code==='EADDRINUSE'?'Port '+port+' is busy. Close the previous server or choose a different VC_WEB_PORT.':e.message);
  await api.close();process.exitCode=1;
});
server.listen(port,host,()=>{
  const url=origin+'/?lang='+(uk?'en':'zh');
  console.log('ProofDeck RC10    '+url+'    |    Ctrl+C to stop');
  if(!process.argv.includes('--no-browser'))execFile('explorer.exe',[url],{windowsHide:true},()=>{});
});
const stop=()=>{server.close(async()=>{await api.close();process.exit(0)})};
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
