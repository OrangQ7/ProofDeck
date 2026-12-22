/** Integration test. Uses only fresh temporary data, synthetic files and loopback. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {cpSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import Database from 'better-sqlite3';

const root=resolve(import.meta.dirname,'..');
const older=process.argv[2]?realpathSync(process.argv[2]):root;
const parent=realpathSync(tmpdir()),tmp=mkdtempSync(join(parent,'pd-rc-test-'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(PATH|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|TMPDIR|LANG|LC_ALL|TZ|COMSPEC|PATHEXT)$/i.test(k)));
Object.assign(env,{USERPROFILE:tmp,HOME:tmp,DO_NOT_TRACK:'1',OTEL_SDK_DISABLED:'true'});
async function port(){
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const n=socket.address().port;
  await new Promise(done=>socket.close(done));
  return n;
}
function snapshot(path){
  const files={};
  for(const name of readdirSync(path,{recursive:true,withFileTypes:true})){
    assert(!name.isSymbolicLink());
    if(name.isFile()){
      const full=join(name.parentPath,name.name);
      files[full.slice(path.length)]=sha(readFileSync(full));
    }
  }
  return files;
}
function backup(src,dest){
  const db=new Database(join(src,'vc-web.sqlite'),{readonly:true,fileMustExist:true});
  try{assert.equal(db.pragma('integrity_check',{simple:true}),'ok');}finally{db.close()}
  cpSync(src,dest,{recursive:true,force:false,errorOnExist:true});
  assert.deepEqual(snapshot(dest),snapshot(src));
}
async function withServer(cwd,dir,task){
  const web=await port();
  let api=await port();
  while(web===api)api=await port();
  const base='http://127.0.0.1:'+web;
  const child=spawn(process.execPath,['--import','tsx','start.mjs','--built'],{
    env:{...env,VC_WEB_PORT:String(web),VC_GATEWAY_PORT:String(api),PD_AI_DATA:dir},
    windowsHide:true,cwd,stdio:['ignore','pipe','pipe']});
  let log='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{log=(log+data).slice(-5000)});
  const closed=once(child,'close');
  async function request(route,payload){
    const r=await fetch(base+'/v1/vc/'+route,{method:payload?'POST':'GET',redirect:'error',
      signal:AbortSignal.timeout(30000),headers:{'content-type':'application/json','x-proofdeck-client':'vc-web'},
      ...(payload?{body:JSON.stringify(payload)}:{})});
    assert(r.ok,route+' HTTP '+r.status);
    return r.json();
  }
  try{
    for(let i=0;i<300&&!log.includes(base+'/')&&child.exitCode===null;i++)await sleep(100);
    assert(log.includes(base+'/'),'Startup: '+log);
    assert((await (await fetch(base+'/health',{redirect:'error'})).json()).ok);
    const ui=await (await fetch(base+'/',{redirect:'error'})).text();
    const asset=ui.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert(asset && (await fetch(base+asset,{redirect:'error'})).ok,'UI asset missing');
    assert.equal((await request('runtime-config')).provider,'local');
    return await task(request);
  } finally {
    if(child.exitCode===null)child.kill('SIGTERM');
    await closed;
  }
}
const pdf=onePagePdf(['Alder Test Systems','November 2026 ARR USD 1,249,000.',
  'Annual software subscriptions for retailers.','Customer contracts and bank statements pending review.']);
const actor='Offline RC';
const upload=(call,id,name,bytes)=>call('deals/'+id+'/materials',{filename:name,uploadedBy:actor,contentBase64:bytes.toString('base64')});
async function inspect(call,id,count){
  assert.equal((await call('dashboard')).items.length,1);
  const deal='deals/'+id+'/';
  const ws=await call(deal+'workspace');
  assert.equal(ws.deal.companyName,'Alder Test Systems');
  assert.equal((await call(deal+'materials')).items.length,count);
  const e=ws.evidence.find(row=>row.quotedText.includes('1,249,000')&&!row.disabledAt);
  assert(e);
  if(count===2)assert(ws.evidence.some(row=>row.quotedText.includes('Check renewal cohort')&&!row.disabledAt));
  const page=await call('evidence/'+e.id+'/original-page');
  assert.equal(page.pageNo,1);
  assert(page.png.length>100);
  return {id:e.id,page:sha(page.png),quote:e.quotedText};
}
try {
  const a=join(tmp,'before'),b=join(tmp,'working-copy'),c=join(tmp,'restored');
  const {id,record}=await withServer(older,a,async call=>{
    assert.equal((await call('dashboard')).items.length,0);
    const {dealId:id}=await call('companies',{name:'Alder Test Systems',stage:'Seed',actor});
    assert.equal((await upload(call,id,'first.pdf',pdf)).processingStatus,'ready');
    await call('deals/'+id+'/claims/analyze',{actor});
    return {id,record:await inspect(call,id,1)};
  });
  backup(a,b);
  renameSync(a,join(tmp,'preserved-original'));
  console.log('PASS initial import, original PDF and pre-upgrade backup');
  const current=await withServer(root,b,async call=>{
    const upgraded=await inspect(call,id,1);
    assert.equal(upgraded.quote,record.quote);
    assert.equal(upgraded.page,record.page);
    assert.equal((await upload(call,id,'note.txt',Buffer.from('Check renewal cohort before pricing.'))).processingStatus,'ready');
    return inspect(call,id,2);
  });
  backup(b,join(tmp,'backup'));
  renameSync(b,join(tmp,'disconnected'));
  cpSync(join(tmp,'backup'),c,{recursive:true,errorOnExist:true,force:false});
  assert.deepEqual(snapshot(c),snapshot(join(tmp,'backup')));
  renameSync(join(tmp,'backup'),join(tmp,'preserved-copy'));
  console.log('PASS '+(older===root?'restart':'upgrade')+', second material, database integrity and file hashes');
  await withServer(root,c,async call=>{
    assert.deepEqual(await inspect(call,id,2),current);
    const r=await call('deals/'+id+'/analysis',{mode:'ask',question:'What was ARR?',locale:'en'});
    assert.equal(r.reason,'offline');assert.equal(r.receipts.length,0);
    assert(r.matches.some(m=>m.quote.includes('1,249,000')));
  });
  console.log('PASS isolated restore, evidence ID, PDF render, note, offline query, zero model calls');
}finally{
  if(dirname(tmp)===parent&&realpathSync(tmp)===tmp)rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
function onePagePdf(lines) {
  const commands = lines.map((line, index) =>
    (index ? '0 -24 Td ' : '') + '(' + line.replace(/[()\\]/g, '\\$&') + ') Tj'
  ).join('\n');
  const stream = 'BT /F1 13 Tf 48 740 Td\n' + commands + '\nET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let bytes = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(bytes));
    bytes += `${i+1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(bytes);
  bytes += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(bytes);
}
