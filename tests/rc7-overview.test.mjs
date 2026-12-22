import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {buildServer} from '../apps/gateway/scripts/vc-web-server.ts';
import {VcCompanyWorkspaceService as Workspace} from '../apps/gateway/src/modules/vc-screening/workspace-service.ts';
import {VcDealAnalyticsService as Analytics} from '../apps/gateway/src/modules/vc-screening/deal-diagnostics-service.ts';
import {routeEvidenceToDimensions} from '../apps/gateway/src/modules/vc-screening/evidence-routing.ts';
import {LocalEvidenceScreeningRuntime} from '../apps/gateway/src/modules/vc-screening/screening-agent-service.ts';
import {scopeDeal} from '../apps/vc-web/src/stage-scope.ts';
import {stageLabel} from '../apps/vc-web/src/text.ts';

async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'pd-overview-')), app=await buildServer(dir);
  const db=new Database(join(dir,'vc-web.sqlite'));
  t.after(async()=>{db.close();await app.close();await rm(dir,{recursive:true,force:true,maxRetries:3})});
  async function call(route,payload){
    const r=await app.inject({method:payload?'POST':'GET',url:'/v1/vc/'+route,payload,headers:{'x-proofdeck-client':'vc-web'}});
    assert.ok(r.statusCode<300,route+' '+r.body.slice(0,110));
    if(route.endsWith('/overview'))assert.equal(r.headers['cache-control'],'no-store');
    return r.json();
  }
  const actor='QA';
  const {dealId}=await call('companies',{actor,stage:'Seed',name:'Harbor Systems'});
  const get=(path,payload)=>call('deals/'+dealId+'/'+path,payload);
  const deck='FY2025 revenue USD 2,400,000.\n\nGross margin 71%.\n\nFounders and CTO have platform expertise.';
  await get('materials',{uploadedBy:actor,filename:'deck.txt',contentBase64:Buffer.from(deck).toString('base64')});
  await get('claims/analyze',{actor});
  return {dealId,get,db,call,actor};
}

test('Each overview and IC snapshot reads the company and prices its terms just once',async t=>{
  const {get}=await setup(t);
  const ws=t.mock.method(Workspace.prototype,'company');
  const val=t.mock.method(Analytics.prototype,'getValuation');
  const wf=t.mock.method(Analytics.prototype,'getWaterfall');
  const overview=await get('overview');
  assert.deepEqual(overview.failed,[]);
  const memo=await get('memo-snapshot');
  for(const fn of [ws,val,wf])assert.equal(fn.mock.callCount(),2);
  assert.deepEqual(memo.workspace,overview.workspace);
  assert.deepEqual(memo.valuation,overview.valuation);
  assert.deepEqual(memo.workflow,overview['dd-workflow']);
  assert.deepEqual(memo.diagnostics.summaryCounts,overview.diagnostics.summaryCounts);
  for(const key of ['materials','notes','dd-checklist','screening-runs','valuation','dd-workflow'])
    assert.deepEqual(overview[key],await get(key),key);
});

test('An edit halfway through the overview becomes visible on the very next read, never halfway through',async t=>{
  const {dealId,get,db}=await setup(t);
  const before=await get('overview');
  const original=Workspace.prototype.company;
  t.mock.method(Workspace.prototype,'company',function(id){
    const data=original.call(this,id);
    db.transaction(()=>{
      db.prepare('UPDATE deals SET requested_check_size=? WHERE id=?').run(230000,dealId);
      db.prepare('UPDATE evidence_items SET disabled_at=123 WHERE disabled_at IS NULL').run();
    })();
    return data;
  },{times:1});
  const during=await get('overview');
  assert.deepEqual(during.workspace,before.workspace);
  assert.deepEqual(during.valuation,before.valuation);
  assert.deepEqual(during['dd-workflow'],before['dd-workflow']);
  const after=await get('overview');
  assert.equal(after.workspace.deal.requestedCheckSize,230000);
  assert.equal(after.valuation.input.investmentAmount,0.23);
  assert.ok(after.workspace.evidence.every(e=>e.disabledAt));
  assert.notEqual(after.valuation.version,before.valuation.version);
});

test('Panel errors stay explicit and isolated, and the next request can recover',async t=>{
  const {get}=await setup(t);
  t.mock.method(Analytics.prototype,'getValuation',()=>{throw Error('private internal details')},{times:1});
  const result=await get('overview');
  assert.deepEqual(result.failed,['valuation','dd-workflow']);
  assert.equal(result.valuation,null);
  assert.equal(result['dd-workflow'],null);
  assert.ok(result.workspace.evidence.length && result.diagnostics);
  assert.doesNotMatch(JSON.stringify(result),/private internal details/);
  assert.deepEqual((await get('overview')).failed,[]);
});

test('One scan preserves late evidence, independent ties, claim boosts and criterion attribution',()=>{
  let scans=0;
  const input={*[Symbol.iterator](){
    assert.equal(++scans,1);
    for(let n=0;n<600;n++)yield {id:String(n),quotedText:'revenue',claimDimensionKeys:[],materialTitle:'report'};
    yield {id:'founder',quotedText:'experienced CTO',claimDimensionKeys:['team'],materialTitle:'report'};
    yield {id:'end',quotedText:'ARR revenue and growth rose 33% YoY',claimDimensionKeys:[],materialTitle:'report'};
  }};
  const result=routeEvidenceToDimensions(input,new Map([['team',[]],['traction',[
    {criterionKey:'traction.growth',requiredEvidence:[]},{criterionKey:'traction.retention',requiredEvidence:[]}
  ]]]),3);
  assert.deepEqual(result.get('traction').map(r=>r.item.id),['end','0','1']);
  assert.deepEqual(result.get('traction')[0].relevantCriterionKeys,['traction.growth']);
  assert.deepEqual(result.get('team').map(r=>r.item.id),['founder']);
  assert.equal(scans,1);
});

test('Withdrawing a file during the offline pass still blocks final aggregation',async t=>{
  const {db,get,call,actor}=await setup(t);
  const run=LocalEvidenceScreeningRuntime.prototype.evaluate;
  t.mock.method(LocalEvidenceScreeningRuntime.prototype,'evaluate',async function(...args){
    const response=await run.apply(this,args);
    db.exec('UPDATE deal_materials SET ai_processing_allowed=0');
    return response;
  },{times:1});
  const {id}=await get('screening-runs',{actor});
  const status=await call('screening-runs/'+id);
  assert.equal(status.status,'failed');
  assert.ok(status.modules.some(m=>m.errorCode==='vc_screening_evidence_changed'));
  assert.equal((await get('overview')).workspace.deal.latestRunId,null);
});

test('Missing stage stays in evidence review in either language',()=>{
  assert.equal(stageLabel('Unspecified',true),'待确认');
  assert.equal(scopeDeal({stage:'',suggestedResult:null}).suggestedResult,'check_only');
});
