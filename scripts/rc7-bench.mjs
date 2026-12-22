// Run from the version being measured. Uses loopback-free Fastify injection, no live providers.
// node --import tsx --require ./scripts/offline-only.cjs scripts/rc7-bench.mjs [pdf-directory]
import {strict as assert} from 'node:assert';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const here=p=>pathToFileURL(resolve(p)).href;
const {buildServer}=await import(here('apps/gateway/scripts/vc-web-server.ts'));
const {VcCompanyWorkspaceService:Workspace}=await import(here('apps/gateway/src/modules/vc-screening/workspace-service.ts'));
const {VcDealAnalyticsService:Analytics}=await import(here('apps/gateway/src/modules/vc-screening/deal-diagnostics-service.ts'));
const pdfDir=process.argv[2];
const docs=[
  ['GitLab','GitLab_Earnings_Release_2026-09-01.pdf','GitLab_Earnings_Release_2026-12-01.pdf'],
  ['Hesai','Hesai_Group_Financial_Results_2026-11-10.pdf','Hesai_Group_Earnings_Release_2026-11-16.pdf'],
  ['Hugy','a-financialreports.pdf','a-offeringstatement.pdf'],
  ['Li Auto','Li_Auto_Financial_Results_2026-11-25.pdf'],
  ['CrowdStrike','CrowdStrike_Earnings_Release.pdf']
];
const actor='QA';
const dir=await mkdtemp(join(tmpdir(),'pd-deal-perf-'));
let app,counts={};
for(const [C,k] of [[Workspace,'company'],[Analytics,'getValuation'],[Analytics,'getWaterfall']]){
  const fn=C.prototype[k];
  C.prototype[k]=function(...args){counts[k]=(counts[k]??0)+1;return fn.apply(this,args)};
}
const ms=async task=>{const t=performance.now();await task();return +(performance.now()-t).toFixed(2)};
const stable=obj=>JSON.parse(JSON.stringify(obj,(k,v)=>k==='generatedAt'?undefined:v));
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
try{
  app=await buildServer(dir);
  const api=async(path,payload)=>{
    const r=await app.inject({url:'/v1/vc/'+path,method:payload?'POST':'GET',payload,headers:{'x-proofdeck-client':'vc-web'}});
    assert.ok(r.statusCode>=200&&r.statusCode<300,path+' '+r.statusCode+' '+r.body.slice(0,120));
    return r.json();
  };
  assert.equal((await api('runtime-config')).provider,'local');
  const combined=app.hasRoute({method:'GET',url:'/v1/vc/deals/:id/overview'});
  const result=[];
  for(const [name,...files] of [['Field service','appendix.txt'],...(pdfDir?docs:[])]){
    const {dealId}=await api('companies',{name,stage:name==='Field service'?'Seed':'Unspecified',actor});
    const req=(tail,data)=>api('deals/'+dealId+'/'+tail,data);
    for(const filename of files){
      const b=name==='Field service'?Buffer.from(Array.from({length:3264},(_,n)=>n===3263?'FY2025 gross margin was 31%.':n===1632?'FY2025 revenue USD 2,400,000.':'Dispatch field installation manual section '+n+' for the field service staff.').join('\n\n')):await readFile(join(pdfDir,filename));
      const status=await req('materials',{filename,contentBase64:b.toString('base64'),uploadedBy:actor});
      assert.equal(status.processingStatus,'ready');
    }
    await req('claims/analyze',{actor});
    if(name==='Field service'){
      const run=await req('screening-runs',{actor});
      const state=await api('screening-runs/'+run.id);
      assert.equal(state.status,'completed');
      assert.equal(state.usage.modelCalls,0);
    }
    const routes=['workspace','materials','screening-runs','dd-checklist','notes','valuation','diagnostics','dd-workflow'];
    const open=async()=>{
      if(!combined)return Promise.all(routes.map(key=>req(key)));
      const res=await req('overview');
      assert.deepEqual(res.failed,[]);
      return routes.map(k=>res[k]);
    };
    const values=await open();
    if(combined)for(const [i,k] of routes.entries())assert.deepEqual(stable(values[i]),stable(await req(k)),k);
    const memo=await req('memo-snapshot');
    assert.deepEqual(values[0],memo.workspace);
    assert.deepEqual(values[5],memo.valuation);
    assert.deepEqual(stable(values[6]),stable(memo.diagnostics));
    assert.deepEqual(values[7],memo.workflow);
    const times={open:[],memo:[]},calls={};
    for(let n=0;n<7;n++){
      counts={};
      times.open.push(await ms(open));calls.open=counts;
      counts={};
      times.memo.push(await ms(()=>req('memo-snapshot')));calls.memo={...counts};
    }
    const {evidence,conflicts}=values[0];
    result.push({name,blocks:evidence.length,content:hash(evidence.map(e=>[e.materialTitle,e.locationValue,e.blockIndex,e.quotedText]).sort()),conflicts:conflicts.length,
      open:median(times.open),memo:median(times.memo),calls,times});
    console.log(JSON.stringify(result.at(-1)));
  }
  console.log(JSON.stringify({combined,result}));
}finally{await app?.close();await rm(dir,{recursive:true,force:true,maxRetries:3})}
