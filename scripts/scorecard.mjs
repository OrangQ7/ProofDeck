/** Read-only scoring of a locally logged public run. Never calls a model. */
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {inspectJournal} from '../apps/gateway/eval/sol-budget.ts';
import {isSolModel,VC_OPENAI_MODEL} from '../apps/gateway/src/modules/vc-screening/openai-model.ts';

function check(value,why='Run records disagree'){if(!value)throw Error(why)}
const json=path=>JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
const lines=path=>readFileSync(path,'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
const spec=json(new URL('../apps/gateway/eval/scorecard-plan.json',import.meta.url));
const sha=s=>createHash('sha256').update(s).digest('hex');
const sum=(rows,key)=>rows.reduce((total,r)=>total+r[key],0);
const rate=(part,total)=>({part,total,rate:total?part/total:null});
const modes=['ask','crosscheck','thesis','challenge'];
const companies=['GitLab','Hesai','Hugy','CrowdStrike','Li-Auto'];
const keys=companies.flatMap((c,i)=>modes.filter(m=>i<3||m!=='crosscheck').map(m=>c+'-'+m));
const integer=x=>Number.isSafeInteger(x)&&x>=0;
export function verifyDiagnostic(saved,costs){
  const {diagnostic:d,result:r,stop}=saved;
  check(d?.format===1&&d.mode===saved.request.mode&&d.final.stop===stop&&
    isDeepStrictEqual(d.costsMicros,costs),'Different observation or cost');
  const inputs=d.events.filter(e=>e.stage==='retrieval');
  check(inputs.length===r.traces.length+(stop==='budget_exhausted'?1:0),'Missing input stage');
  for(const [i,t] of r.traces.entries()){
    const p=inputs[i];
    check(t.round===p.round&&t.digest===p.digest&&t.phase===p.phase&&p.attempt===(costs.length?'receipt':'offline'),'Diagnostic request mismatch');
  }
  if(stop==='budget_exhausted')check(inputs.at(-1)?.attempt==='not_sent','Unconfirmed budget block');
  const claims=new Map();
  const approved=new Set(),validated=new Set();
  for(const e of d.events){
    if(e.stage==='claim'){
      check(!claims.has(e.id)&&/^r[1-3]\.(?:f|edit)[0-3]$/.test(e.id)&&/^[0-9a-f]{64}$/.test(e.digest));
      claims.set(e.id,e);
    }
    if(e.stage==='validation')for(const slot of e.slots){
      if(slot.claim!==null)check(claims.has(slot.claim),'Orphan validation');
      if(slot.decision==='passed')validated.add(slot.claim);
    }
    if(e.stage==='review'){
      if(e.valid)approved.clear();
      for(const c of e.checks){
        check(claims.has(c.claim)&&validated.has(c.claim),'Orphan review');
        if(e.valid&&c.verdict==='supported')approved.add(c.claim);
      }
    }
  }
  check(d.final.delivered.length===r.findings.length&&d.final.fallbackExcerpts===r.matches.length&&
    d.final.outcome===(r.findings.length?(r.partial?'partial':'returned'):r.matches.length?'excerpts_only':'none'));
  for(const [i,id] of d.final.delivered.entries()){
    const f=r.findings[i],c=claims.get(id);
    check(c&&validated.has(id)&&c.local==='passed'&&c.kind===f.kind&&c.findingDigest===sha(JSON.stringify([f.kind,f.analysis,f.verify,f.sources.map(s=>[s.ref,s.quote])]))&&
      d.final.reviewApproved[i]&&approved.has(id),'Unverified delivered claim');
  }
}
export function verifyRows(folder){
  const manifest=json(join(folder,'manifest.json')),status=json(join(folder,'status.json'));
  check(['--live','--followup','--remaining'].includes(status.action)&&status.model===VC_OPENAI_MODEL,
    'Only locally recorded Sol runs are accepted');
  check(!status.inFlight && (status.done || status.stop),'Run is still open');
  check(/^[a-f0-9]{64}$/.test(status.sourceSHA256)&&status.build==='PD1-'+status.sourceSHA256.slice(0,12));
  const stamp=o=>['build','sourceSHA256','action','model'].every(k=>o[k]===status[k]);
  check(stamp(manifest)&&sha(JSON.stringify(manifest.code.files))===status.sourceSHA256,'Source identity mismatch');
  check(isDeepStrictEqual(manifest.fixtures,spec.fixtures)&&isDeepStrictEqual(manifest.questions,spec.questions),
    'Dataset or questions changed');
  const journal=join(folder,'budget.jsonl'),budget=inspectJournal(journal);
  check(!budget.reconciliationRequired&&!budget.reservedMicros&&budget.estimatedMicros===status.budget.estimatedMicros&&
    budget.limitMicros===status.budget.limitMicros&&budget.stop===(status.budget.stop??null),'Budget needs reconciliation');
  const records=lines(journal),reserved=records.filter(x=>x.event==='reserved'),paid=records.filter(x=>x.event==='settled');
  const events=reserved.length?lines(join(folder,'attempts.jsonl')):[];
  check(events.length===2*reserved.length&&paid.length===reserved.length);
  const skip=status.action==='--remaining'?manifest.previous.skip:[];
  check(isDeepStrictEqual(skip,keys.slice(0,skip.length)));
  const plan=keys.slice(skip.length);
  check(typeof status.done==='boolean'&&typeof status.started==='string');
  check(status.rows.length<=plan.length&&(!status.done||status.rows.length===plan.length&&!status.stop));
  let n=0;
  const rows=status.rows.map((summary,i)=>{
    check(summary.key===plan[i],'Unexpected or duplicate question');
    const saved=json(join(folder,summary.key+'.json'));
    check(stamp(saved)&&saved.started===status.started&&Object.keys(summary).every(k=>isDeepStrictEqual(saved[k],summary[k])));
    const {result:r,key,ms,calls,citations,sourceMatches,valid,partial}=saved;
    const mode=key.split('-').at(-1);
    const [,prefix,question]=spec.questions[companies.findIndex(c=>key===c+'-'+mode)];
    check(isDeepStrictEqual(saved.request,{mode,locale:'zh',question:mode==='ask'?question:''}));
    const files=Object.keys(spec.fixtures).filter(f=>f.startsWith(prefix)).sort();
    check(isDeepStrictEqual(saved.pages.map(p=>p.file).sort(),files)&&saved.pages.every(p=>integer(p.count)&&p.count>0));
    check(typeof valid==='boolean'&&typeof partial==='boolean'&&calls===summary.attempts);
    check(integer(ms)&&integer(calls)&&integer(citations)&&integer(sourceMatches)&&sourceMatches<=citations);
    check(r.receipts.length===calls&&r.traces.length===calls&&calls<=3&&!(valid&&partial));
    check(summary.inputTokens===sum(r.receipts,'inputTokens')&&summary.outputTokens===sum(r.receipts,'outputTokens'));
    check(summary.httpOk===calls&&summary.verifiedCalls===calls);
    const phases=[],costs=[];
    let micros=0;
    for(let j=0;j<calls;j++,n++){
      const t=r.traces[j],rc=r.receipts[j],debit=paid[n],hold=reserved[n],a=events[2*n],b=events[2*n+1];
      check(t.round===j+1&&t.model===status.model&&(!j?t.phase==='initial'&&t.digest===summary.initialDigest:
        j===1?['lookup','repair','review'].includes(t.phase):t.phase==='review'));
      check(rc.status===200&&rc.standardTier===true&&isSolModel(rc.model)&&rc.requestId===debit.requestId&&
        rc.inputTokens===debit.inputTokens&&rc.outputTokens===debit.outputTokens&&debit.key===key);
      check([a,b,hold].every(e=>e.key===key&&e.round===t.round&&e.phase===t.phase&&e.digest===t.digest));
      check(stamp(a)&&stamp(b)&&a.event==='started'&&b.event==='finished'&&isDeepStrictEqual(rc,b.receipt));
      phases.push(t.phase);
      costs.push(debit.cost);
      micros+=debit.cost;
    }
    if(manifest.diagnostics!==undefined){
      check(manifest.diagnostics===1,'Unknown diagnostic format');
      verifyDiagnostic(saved,costs);
    }
    const interrupted=Boolean(summary.stop);
    check(!interrupted||i===status.rows.length-1&&summary.stop===status.stop);
    if(summary.budgetStop)check(summary.budgetStop===budget.stop&&records.at(-1).key===key);
    const kept=r.findings.flatMap(f=>f.sources);
    if(!interrupted)check(kept.length===citations&&Boolean(r.findings.length)===(valid||partial));
    if(valid||partial)check(!interrupted&&calls>0&&r.findings.length>0&&citations>0&&citations===sourceMatches&&
      r.findings.every(f=>f.sources.length>0)&&isSolModel(r.reviewedBy)&&phases.at(-1)==='review'&&r.partial===partial);
    if(valid)check(!r.reason&&!summary.reason&&r.receipts.at(-1).finish==='stop');
    return {key,mode,ms,calls,micros,phases,citations,sourceMatches,httpOk:summary.httpOk,verifiedCalls:summary.verifiedCalls,stop:summary.stop,
      state:interrupted?'interrupted':valid?'complete':partial?'partial':'withheld',
      answerDigest:sha(JSON.stringify([saved.request,r.findings,summary.reason])),
      issues:[...new Set(r.issues.map(x=>x.code))].filter(s=>!(summary.budgetStop==='budget_exhausted'&&s==='provider_error')&&/^[a-z_]{1,60}$/.test(s))};
  });
  check(n===budget.settled&&sum(rows,'micros')===budget.estimatedMicros);
  check(status.totals.attempted===rows.length&&status.totals.httpOk===n&&status.budget.requests===n&&status.budget.reservedMicros===0);
  check(['inputTokens','outputTokens'].every(k=>status.totals[k]===sum(status.rows,k)));
  check(status.totals.calls===n&&status.totals.verifiedCalls===n&&status.totals.citations===sum(rows,'citations')&&
    status.totals.sourceMatches===sum(rows,'sourceMatches'));
  check(status.totals.complete===rows.filter(x=>x.state==='complete').length&&status.totals.partial===rows.filter(x=>x.state==='partial').length);
  check(status.done||rows.at(-1)?.state==='interrupted');
  return {build:status.build,model:status.model,action:status.action,plan,rows};
}
export function summarizeTasks(rows,planned){
  const finished=rows.filter(r=>r.state!=='interrupted');
  const total=finished.length,complete=finished.filter(r=>r.state==='complete').length;
  const times=finished.map(r=>r.ms).sort((a,b)=>a-b);
  const review=finished.filter(r=>r.phases.includes('review'));
  const cost=sum(rows,'micros');
  return {planned,unstarted:planned-rows.length,interrupted:rows.length-total,completedWorkflow:total,
    complete:rate(complete,total),partial:finished.filter(r=>r.state==='partial').length,
    withheld:finished.filter(r=>r.state==='withheld').length,requests:sum(rows,'calls'),
    httpSuccess:rate(sum(rows,'httpOk'),sum(rows,'calls')),verifiedCalls:sum(rows,'verifiedCalls'),
    meanMs:total?sum(finished,'ms')/total:null,estimatedUSDPerTerminal:total?cost/1e6/total:null,
    firstReviewOnSecondCall:rate(review.filter(r=>r.phases[1]==='review').length,review.length),
    recordedSourceMatches:rate(sum(finished,'sourceMatches'),sum(finished,'citations')),
    medianMs:total?(times[(total-1)>>1]+times[total>>1])/2:null,p95Ms:total?times[Math.ceil(.95*total)-1]:null,
    estimateMicros:cost,estimatedUSDPerComplete:complete?cost/1e6/complete:null};
}
export function annotationTemplate(run){
  return {build:run.build,reviewer:'ungraded',rows:run.rows.filter(r=>r.state!=='interrupted').map(r=>({
    key:r.key,answerDigest:r.answerDigest,usable:null,
    fields:Object.fromEntries(Object.keys(spec.fieldPlan[r.key]??{}).map(k=>[k,null])),sourceVerdicts:Array(r.citations).fill(null)
  }))};
}
export function grade(run,labels){
  const expected=annotationTemplate(run);
  check(labels.build===run.build&&labels.rows.length===expected.rows.length&&
    ['ungraded','analyst-assist','human','adjudicated'].includes(labels.reviewer),'Review identity mismatch');
  let limits=0,limitsCorrect=0,facts=0,factsAnswered=0,factsCorrect=0;
  let pendingFields=0,total=0,answered=0,correct=0,reviewed=0,useful=0,supported=0,seen=0,fieldTasks=0,critical=0;
  for(const [i,r] of labels.rows.entries()){
    const e=expected.rows[i];
    check(r.key===e.key&&r.answerDigest===e.answerDigest&&Array.isArray(r.sourceVerdicts)&&
      r.sourceVerdicts.length===e.sourceVerdicts.length,'Wrong question, changed answer or citation count');
    const active=run.rows.find(row=>row.key===r.key).state!=='withheld';
    check([null,true,false].includes(r.usable)&&(!r.usable||active));
    if(r.usable!==null){reviewed++;if(r.usable)useful++}
    check(r.fields&&typeof r.fields==='object'&&!Array.isArray(r.fields));
    check(Object.keys(e.fields).every(k=>Object.hasOwn(r.fields,k)),'Required field removed');
    const fields=Object.values(r.fields).filter(v=>v!==null);
    pendingFields+=Object.keys(r.fields).length-fields.length;
    if(fields.length)fieldTasks++;
    for(const [slot,field] of Object.entries(r.fields)){
      if(field===null)continue;
      check(['correct','wrong','missing','critical'].includes(field)&&(active||field==='missing'));
      if(spec.uncertaintyChecks.includes(r.key+'.'+slot)){
        limits++;if(field==='correct')limitsCorrect++;
      }else{
        facts++;if(field!=='missing')factsAnswered++;if(field==='correct')factsCorrect++;
      }
      total++;if(field!=='missing')answered++;if(field==='correct')correct++;if(field==='critical')critical++;
    }
    for(const verdict of r.sourceVerdicts){
      check([null,true,false].includes(verdict));
      if(verdict!==null){seen++;if(verdict)supported++}
    }
    if(r.usable)check(!fields.includes('critical')&&!r.sourceVerdicts.includes(false));
  }
  check(labels.reviewer!=='ungraded'||!(total||seen||reviewed),'Set reviewer type before grading');
  return {reviewer:labels.reviewer,pendingFields,tasksWithFieldLabels:fieldTasks,coverage:rate(answered,total),
    knownFactCoverage:rate(factsAnswered,facts),knownFactAccuracy:rate(factsCorrect,factsAnswered),
    uncertaintyHandled:rate(limitsCorrect,limits),fieldAccuracy:rate(correct,answered),criticalErrors:total?critical:null,
    semanticCitationSupport:rate(supported,seen),citationsToReview:sum(run.rows.filter(r=>r.state!=='interrupted'),'citations')-seen,
    taskUsability:rate(useful,reviewed),ungradedTasks:expected.rows.length-reviewed,
    estimatedUSDPerUsable:reviewed===expected.rows.length&&useful?sum(run.rows,'micros')/1e6/useful:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [folder,labels]=process.argv.slice(2);
  if(!folder) throw Error('Expected saved Sol run folder and optional --template or review.json');
  const run=verifyRows(folder);
  const template=annotationTemplate(run);
  const report=labels==='--template'?template:{...run,estimateOnly:true,origin:'local-receipt-audit',
    summary:summarizeTasks(run.rows,run.plan.length),
    byMode:Object.fromEntries(modes.map(m=>[m,summarizeTasks(run.rows.filter(r=>r.mode===m),run.plan.filter(k=>k.endsWith('-'+m)).length)])),
    quality:grade(run,labels?json(labels):template)};
  console.log(JSON.stringify(report,null,2));
}
