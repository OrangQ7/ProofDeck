import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hashFile} from '../scripts/rc.mjs';
import {verifyRows,summarizeTasks,annotationTemplate,grade} from '../scripts/scorecard.mjs';
import {SolBudget} from '../apps/gateway/eval/sol-budget.ts';
import {VC_OPENAI_MODEL as model} from '../apps/gateway/src/modules/vc-screening/openai-model.ts';

const complete={key:'GitLab-ask',state:'complete',answerDigest:'first',citations:2,sourceMatches:2,
  calls:2,httpOk:2,verifiedCalls:2,phases:['initial','review'],micros:10000,ms:50};
const withheld={...complete,key:'Hugy-ask',state:'withheld',answerDigest:'second',
  phases:['initial','repair','review'],calls:3,httpOk:3,verifiedCalls:3,citations:0,sourceMatches:0,micros:15000,ms:100};
const interrupted={...withheld,key:'Hesai-ask',state:'interrupted',phases:['initial'],calls:1,httpOk:1,verifiedCalls:1,ms:10};
const run={build:'test',rows:[complete,withheld,interrupted]};
test('RC hashes normalize text transports only and detect changed content',()=>{
  const lf=Buffer.from('x\n'),crlf=Buffer.from('x\r\n');
  assert.equal(hashFile('x.ts',lf),hashFile('x.ts',crlf));
  assert.notEqual(hashFile('x.ts',lf),hashFile('x.ts',Buffer.from('y\n')));
  assert.notEqual(hashFile('x.pdf',lf),hashFile('x.pdf',crlf));
});
test('Cost includes interruptions, but timing and task completion only use terminal tasks',()=>{
  const s=summarizeTasks(run.rows,5);
  assert.deepEqual([s.complete.part,s.complete.total,s.withheld,s.interrupted,s.unstarted],[1,2,1,1,2]);
  assert.deepEqual([s.requests,s.httpSuccess.part,s.firstReviewOnSecondCall.rate],[6,6,.5]);
  assert.deepEqual([s.meanMs,s.medianMs,s.p95Ms,s.estimatedUSDPerComplete],[75,75,100,.04]);
  const empty=summarizeTasks([],3);
  assert.equal(empty.complete.rate,null);
  assert.equal(empty.estimatedUSDPerComplete,null);
  assert.equal(empty.recordedSourceMatches.rate,null);
});
test('Located citations and finished tasks do not imply expert approval',()=>{
  const blank=annotationTemplate(run);
  const result=grade(run,blank);
  assert.equal(result.semanticCitationSupport.rate,null);
  assert.equal(result.taskUsability.rate,null);
  assert.equal(result.fieldAccuracy.rate,null);
  assert.equal(result.pendingFields,10);
  assert.equal(result.citationsToReview,2);
  assert.equal(result.criticalErrors,null);
  blank.rows[0].usable=true;
  assert.throws(()=>grade(run,blank));
});
test('Missing fields reduce coverage, critical errors block usable answers',()=>{
  const labels=annotationTemplate(run);
  labels.reviewer='analyst-assist';
  const [a,b]=labels.rows;
  Object.keys(a.fields).forEach(k=>a.fields[k]='correct');
  Object.keys(b.fields).forEach(k=>b.fields[k]='missing');
  a.usable=true;b.usable=false;
  a.sourceVerdicts=[true,true];
  const g=grade(run,labels);
  assert.equal(g.coverage.rate,.6);
  assert.equal(g.fieldAccuracy.rate,1);
  assert.equal(g.taskUsability.rate,.5);
  assert.equal(g.estimatedUSDPerUsable,.04);
  a.fields.q2GrowthPct='critical';
  assert.throws(()=>grade(run,labels));
  a.usable=false;
  assert.equal(grade(run,labels).criticalErrors,1);
  b.fields.recognizedRevenueUSD='correct';
  assert.throws(()=>grade(run,labels));
});
test('Grades cannot silently cross builds, answers or missing review slots',()=>{
  for(const edit of [l=>l.build='changed',l=>l.rows[0].answerDigest='changed',l=>l.rows.reverse(),
    l=>l.rows[0].sourceVerdicts.pop(),l=>delete l.rows[0].fields.q2GrowthPct,l=>l.rows[1].usable=true]){
    const labels=annotationTemplate(run);
    labels.reviewer='human';edit(labels);
    assert.throws(()=>grade(run,labels));
  }
});
test('A budget stop before sending is not an answer. Refuse stale, mixed or incomplete records',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pd-test-score-'));
  const put=(file,object)=>writeFileSync(join(dir,file+'.json'),JSON.stringify(object));
  try{
    const spec=JSON.parse(readFileSync(new URL('../apps/gateway/eval/scorecard-plan.json',import.meta.url)));
    const key='GitLab-ask',files={'test':'stub'};
    const sourceSHA256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
    const stamp={build:'PD1-'+sourceSHA256.slice(0,12),sourceSHA256,model,action:'--live',started:'test'};
    const journal=join(dir,'budget.jsonl');
    const budget=new SolBudget(journal,()=>key,1);
    assert.throws(()=>budget.reserve({inputBytes:5,maxOutputTokens:1,phase:'initial',round:1,model,digest:'a'.repeat(64)}));
    const stop='budget_exhausted';
    const counts={calls:0,verifiedCalls:0,httpOk:0,inputTokens:0,outputTokens:0,citations:0,sourceMatches:0};
    const row={key,ms:0,...counts,valid:false,partial:false,attempts:0,budgetStop:stop,stop,reason:stop,
      pages:Object.keys(spec.fixtures).filter(f=>f.startsWith('GitLab')).map(file=>({file,count:1}))};
    const payload={...row,...stamp,request:{mode:'ask',locale:'zh',question:spec.questions[0][2]},
      result:{receipts:[],traces:[],findings:[],issues:[{code:'provider_error'}]}};
    const status={...stamp,rows:[row],inFlight:null,done:false,stop,budget:budget.snapshot(),
      totals:{...counts,attempted:1,complete:0,partial:0}};
    put('manifest',{...stamp,code:{files},fixtures:spec.fixtures,questions:spec.questions});
    put('status',status);put(key,payload);
    const checked=verifyRows(dir);
    assert.deepEqual(checked.rows[0].issues,[]);
    assert.equal(checked.rows[0].state,'interrupted');
    for(const edit of [{inFlight:{key}},{done:true},{action:'--offline'},{rows:[row,row]}]){
      put('status',{...status,...edit});
      assert.throws(()=>verifyRows(dir));
    }
    put('status',status);put(key,{...payload,request:{...payload.request,question:'changed'}});
    assert.throws(()=>verifyRows(dir));
    put(key,payload);writeFileSync(journal,'{}\n');
    assert.throws(()=>verifyRows(dir));
  }finally{rmSync(dir,{recursive:true,force:true})}
});
