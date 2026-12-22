/** Persistable summary for the public Sol benchmark. No log mutation, API use or draft text. */
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {verifyRows} from './scorecard.mjs';
import {recoveryCheck} from '../apps/gateway/eval/recovery.ts';
import {issueStage} from '../apps/gateway/eval/claim-trace.ts';
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const sha=s=>createHash('sha256').update(s).digest('hex');
const code=s=>typeof s==='string'&&/^[a-z_]{1,64}$/.test(s)?s:'unknown';
function check(ok){if(!ok)throw Error('Inconsistent receipt, input or result. Do not retry.')}
export function diagnose(folder,exportDir){
  const run=verifyRows(folder);
  const recovery=recoveryCheck(folder);
  check(recovery.validJournal&&!recovery.needsReconciliation);
  const inputs=read(join(folder,'manifest.json'));
  const totals={};
  const rows=run.rows.map(task=>{
    const saved=read(join(folder,task.key+'.json'));
    const r=saved.result;
    check(sha(JSON.stringify([saved.request,r.findings,saved.reason]))===task.answerDigest);
    const steps=recovery.steps.filter(s=>s.key===task.key);
    const settled=steps.filter(s=>s.state==='settled');
    check(settled.length===task.calls&&settled.reduce((n,s)=>n+s.costMicros,0)===task.micros);
    const events=inputs.diagnostics===1?saved.diagnostic.events:[];
    const first=events.find(e=>e.stage==='retrieval');
    let refs=first?.sources.map(s=>s.ref)??null;
    let provenance=first?'observed_selection':'not_recorded';
    if(exportDir&&task.calls){
      const prompt=read(join(exportDir,task.key+'-prompt-1.json'));
      check(prompt.digest===sha(prompt.system+'\n'+JSON.stringify(prompt.input))&&prompt.digest===saved.initialDigest);
      refs=prompt.input.excerpts.map(x=>x.ref);
      check(refs.every(x=>/^E\d{1,8}$/.test(x)));
      provenance='matched_input_digest';
    }
    const signals=r.issues.filter(x=>!(saved.budgetStop==='budget_exhausted'&&x.code==='provider_error'))
      .map(x=>({round:x.round,index:x.index??null,stage:issueStage(x.code),code:code(x.code),
        section:x.kind?code(x.kind):null,position:x.index===undefined?'whole_response':
          x.code.startsWith('review_')?'review_input':'validation_slot'}));
    const review=task.phases.indexOf('review');
    const group=task.state==='interrupted'?issueStage(task.stop):task.state==='complete'?'complete':
      task.state==='partial'?'partial':review>=0?'withheld_after_review':'withheld_before_review';
    const bucket=totals[group]??={tasks:0,costMicros:0};
    bucket.tasks++;bucket.costMicros+=task.micros;
    return {key:task.key,state:task.state,group,ms:task.ms,costMicros:task.micros,
      retrieval:{provenance,eligible:r.total,firstRefs:refs,selectedByEnd:r.reviewed},
      steps,signals,review:{round:review<0?null:review+1,hasAnotherRound:review<0?null:review===1},
      claimHistory:inputs.diagnostics===1?'indexed':'legacy_drafts_unavailable',
      final:{findings:r.findings.length,excerpts:r.matches.length,reason:saved.reason==null?null:code(saved.reason),
        citations:task.citations,located:task.sourceMatches}};
  });
  const costMicros=rows.reduce((total,r)=>total+r.costMicros,0);
  check(costMicros===recovery.estimatedMicros);
  return {build:run.build,model:run.model,source:'local_receipts',billingVerified:false,canAutoRetry:false,
    receipts:recovery.settled,costMicros,remainingInBatchMicros:recovery.limitMicros-costMicros,totals,
    unstarted:run.plan.slice(rows.length),rows};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2])throw Error('Expected saved Sol folder and optional matching prompt folder');
  try{console.log(JSON.stringify(diagnose(process.argv[2],process.argv[3]),null,2))}
  catch{console.error('Incomplete or inconsistent records. Use eval:recovery for a read-only cost check. No requests sent.');process.exitCode=2}
}
