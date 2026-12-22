import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AnalystResponse} from '../apps/vc-web/src/components/AnalystResponse.tsx';
import {ClaimTrace,issueStage} from '../apps/gateway/eval/claim-trace.ts';
import {describeRecovery,recoveryCheck} from '../apps/gateway/eval/recovery.ts';
import {SolBudget} from '../apps/gateway/eval/sol-budget.ts';
import {verifyDiagnostic} from '../scripts/scorecard.mjs';
import {reviewProject,DEFAULT_ANALYST_MODEL as model} from '../apps/gateway/src/modules/vc-screening/analyst-service.ts';
import {passages} from '../apps/gateway/src/modules/vc-screening/analyst-tools.ts';

const sentence='Revenue was $12 million.';
const pool=passages([{id:'e',materialId:'m',materialTitle:'Note.pdf',sourceVersionId:'v',
  locationType:'page',locationValue:'3',evidenceType:'founder_claim',quotedText:sentence,aiProcessingAllowed:true}]);
const ask={mode:'ask',question:'Compare reported revenue',locale:'en'};
const cfg={provider:'openai',independentReview:true,apiKey:'fake-secret'};
const finding={kind:'answer',analysis:sentence,verify:'Check the ledger.',sources:[{ref:'E1',whole:true}]};
const ok={complete:true,checks:[{index:0,verdict:'supported'}]};
const run=async(outputs,request=ask,observer=new ClaimTrace(request.mode,['Note.pdf']))=>{
  let index=0;
  const result=await reviewProject(pool,[],request,{...cfg,evaluationTrace:observer},
    async()=>JSON.stringify(outputs[index++]));
  const d=observer.finish(result,null,false);
  assert.equal(result.receipts.length,0);
  return {d,result};
};
const when=(d,name)=>d.events.filter(e=>e.stage===name);
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'pd-rc2-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const attempt={inputBytes:128,maxOutputTokens:100,model,round:1,phase:'initial',digest:'a'.repeat(64)};
const receipt={requestId:'rc2_receipt',status:200,standardTier:true,inputTokens:10,outputTokens:20,model,finish:'stop'};
test('Raw invalid or missing kinds are not attributed to the expected challenge slots', async()=>{
  const response={findings:[{...finding,kind:'private-text'}, {...finding,kind:null}]};
  const {d}=await run([response,response],{mode:'challenge',locale:'zh'});
  assert.deepEqual(when(d,'claim').slice(0,2).map(c=>c.kindStatus),['other','missing']);
  assert.deepEqual(when(d,'validation')[0].slots.map(x=>[x.section,x.claim]),[['objection','r1.f0'],['rebuttal','r1.f1']]);
  assert.equal(d.final.outcome,'excerpts_only');
  assert.doesNotMatch(JSON.stringify(d),/private-text|fake-secret|Revenue was|ledger|Note\.pdf/);
});
test('Numeric rejection, repair and approval refer to the same specific submission',async()=>{
  const {d,result}=await run([{findings:[{...finding,analysis:'Revenue was $82 million.'}]},{findings:[finding]},ok]);
  assert.deepEqual(when(d,'retrieval').map(e=>e.phase),['initial','repair','review']);
  assert.equal(when(d,'claim')[0].localStage,'numeric');
  assert.equal(when(d,'review')[0].checks[0].claim,'r2.f0');
  assert.deepEqual(d.final.delivered,['r2.f0']);
  assert.deepEqual(d.final.reviewApproved,[true]);
  assert(!('diagnostic' in result));
  assert.equal(when(d,'retrieval').at(-1).allowCorrection,false);
  const saved={result,request:ask,diagnostic:d,stop:null};
  verifyDiagnostic(saved,[]);
  for(const edit of [x=>x.result.findings[0].analysis='changed',x=>x.diagnostic.events[0].digest='changed',
    x=>x.diagnostic.final.delivered[0]='r1.f0',x=>x.diagnostic.final.reviewApproved[0]=false]){
    const copy=structuredClone(saved);edit(copy);assert.throws(()=>verifyDiagnostic(copy,[]));
  }
});
test('Local validation cannot imply a passing reviewer or a displayed answer',async()=>{
  const {d}=await run([{findings:[finding]},{complete:false,checks:[{index:0,verdict:'unsupported'}]}]);
  assert.equal(when(d,'claim')[0].local,'passed');
  assert.equal(when(d,'review')[0].complete,false);
  assert.equal(when(d,'review')[0].checks[0].verdict,'unsupported');
  assert.deepEqual(d.final.delivered,[]);assert.equal(d.final.fallbackExcerpts,1);
});
test('Review edits have their own identity and require a second approval',async()=>{
  const replacement={...finding,verify:'Reconcile the source ledger.'};
  const edit={complete:false,checks:[{index:0,verdict:'missing_context',replacement}]};
  const {d,result}=await run([{findings:[finding]},edit,ok]);
  assert.deepEqual(d.final.delivered,['r2.edit0']);
  assert.equal(when(d,'review')[1].checks[0].claim,'r2.edit0');
  verifyDiagnostic({result,request:ask,diagnostic:d,stop:null},[]);
  const bad=await run([{findings:[finding]},edit,{checks:[]}]);
  assert.deepEqual(bad.d.final.delivered,[]);
});
test('Duplicate findings cannot replace the identity of the original',async()=>{
  const {d}=await run([{findings:[finding,finding]},{findings:[finding]},ok]);
  assert.deepEqual(d.final.delivered,['r1.f0']);
  assert.equal(when(d,'validation')[0].slots[1].decision,'duplicate_finding');
});
test('Correction or lookup is captured without logging the query, draft or credentials',async()=>{
  const archived=[];
  const recorder=new ClaimTrace('ask',['Note.pdf'],(id,fields)=>archived.push([id,fields]));
  const {d}=await run([{tools:[{name:'search',query:'private-query'}]},
    {findings:[{...finding,verify:'api_key=do-not-store'}]},ok],ask,recorder);
  assert.equal(when(d,'retrieval')[1].phase,'lookup');
  assert.equal(archived[0][1].verify,'[redacted]');
  assert.doesNotMatch(JSON.stringify(d),/private-query|do-not-store|Revenue was|fake-secret/);
});
test('Lost connection, absent evidence, local budget, and invalid replay are different stages',()=>{
  for(const [code,stage] of [['http_429','service'],['dns_error','service'],['empty','input'],['one_file','input'],
    ['stale_review','replay'],['budget_exhausted','budget'],['review_missing_context','review'],['unknown_ref','citation']])
    assert.equal(issueStage(code),stage);
});
test('Journal keeps a settled step when power loss leaves the next reservation open',t=>{
  const dir=fixture(t);const budget=new SolBudget(join(dir,'budget.jsonl'),()=> 'GitLab-ask');
  budget.reserve(attempt)(receipt);
  budget.reserve({...attempt,round:2,phase:'repair'});
  const r=recoveryCheck(dir);
  assert.equal(r.needsReconciliation,true);assert.equal(r.canAutoRetry,false);
  assert.equal(r.estimatedMicros,220);
  assert.deepEqual(r.steps.map(s=>s.state),['settled','unknown']);
  assert.equal(r.steps[1].costMicros,null);
  assert.doesNotMatch(describeRecovery(r),/rc2_receipt/);
});
test('A missing, corrupt or unconfirmed receipt never gives permission to retry',t=>{
  const dir=fixture(t),path=join(dir,'budget.jsonl');
  assert.equal(recoveryCheck(dir).estimatedMicros,null);
  const budget=new SolBudget(path,()=> 'GitLab-ask');
  budget.reserve(attempt)(null);
  assert.equal(recoveryCheck(dir).steps[0].state,'unknown');
  writeFileSync(path,'not a journal\n');
  assert.equal(recoveryCheck(dir).estimatedMicros,null);
  assert.equal(recoveryCheck(dir).canAutoRetry,false);
});
test('A blocked repair retains its phase, incurs no extra model call and has no service error',async t=>{
  const dir=fixture(t),observer=new ClaimTrace('ask',['Note.pdf']);
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    return Response.json({model,service_tier:'default',usage:{prompt_tokens:20,completion_tokens:10},
      choices:[{finish_reason:'stop',message:{content:JSON.stringify({findings:[{...finding,kind:'other'}]})}}]},
      {headers:{'x-request-id':'req_mock_only'}});
  });
  const budget=new SolBudget(join(dir,'budget.jsonl'),()=> 'GitLab-ask',80000);
  const guard={reserve:a=>budget.reserve(a.round===2?{...a,inputBytes:100000}:a)};
  const result=await reviewProject(pool,[],ask,{...cfg,evaluationTrace:observer,attemptGuard:guard});
  const stop=budget.snapshot().stop;
  assert.equal(stop,'budget_exhausted');assert.equal(calls,1);
  const d=observer.finish(result,stop,true);
  assert(!d.issues.some(i=>i.stage==='service'));
  assert.deepEqual(d.costsMicros,[140]);assert.equal(d.final.stopStage,'budget');
  assert.deepEqual(recoveryCheck(dir).steps.map(s=>[s.phase,s.state,s.costMicros]),[['initial','settled',140],['repair','blocked',0]]);
  verifyDiagnostic({result,request:ask,diagnostic:d,stop},[140]);
});
test('Retry charges are visible without hovering in both languages; a block has no retry link',t=>{
  const before=globalThis.React;globalThis.React=React;
  t.after(()=>{if(before)globalThis.React=before;else delete globalThis.React});
  for(const zh of [true,false]){
    const show=(reason,receipts)=>renderToStaticMarkup(React.createElement(AnalystResponse,{zh,
      result:{reason,receipts,issues:[{round:2,code:'invalid_kind'}],tools:[],matches:[],findings:[],total:0},
      eligible:new Set(),onRetry(){},onEvidence(){}}));
    const body=show('invalid_response',[{status:200},{status:200}]);
    assert.match(body,zh?/栏目类型/:/section type/);
    assert.match(body,zh?/已收到 2 次模型响应/:/Received 2 model responses/);
    assert.match(body.replace(/<[^>]*>/g,''),zh?/可能产生 API 费用/:/API charges may apply/);
    assert.match(show('timeout',[]),zh?/计费情况未知/:/unconfirmed/);
    assert.doesNotMatch(show('budget_exhausted',[]),/<button/);
  }
});
