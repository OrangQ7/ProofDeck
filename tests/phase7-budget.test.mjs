import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { estimateMicros, SolBudget, inspectJournal } from "../apps/gateway/eval/sol-budget.ts";
import { measure, evaluationConfig } from "../apps/gateway/eval/analyst-eval.ts";
import { reviewProject } from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";

const model="gpt-6.2-sol";
const request={model,phase:"initial",round:1,digest:"a".repeat(64),inputBytes:1000,maxOutputTokens:4200};
const receipt={model,status:200,standardTier:true,finish:"stop",inputTokens:200,outputTokens:25,requestId:"req_ok"};
function setup(t,limit){
  const dir=mkdtempSync(join(tmpdir(),"pd-budget-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"budget.jsonl");
  const log=()=>readFileSync(path,"utf8").trim().split("\n").map(l=>JSON.parse(l));
  const budget=new SolBudget(path,()=>"company-ask",limit);
  return {budget,log,path};
}
test("Sol estimate uses integer microdollars and prices long context per request",()=>{
  assert.equal(estimateMicros(9915,1217),32000);
  assert.equal(estimateMicros(272000,1),544010);
  assert.equal(estimateMicros(272001,1),1088019);
  for(const bad of [-1,0.1,null,Number.MAX_SAFE_INTEGER,Infinity])assert.throws(()=>estimateMicros(bad,0));
});
test("Budget reserves before sending and will not overwrite an interrupted run",t=>{
  const {budget,log,path}=setup(t,45024);
  const settle=budget.reserve(request);
  assert.equal(log().at(-1).event,"reserved");
  assert.equal(inspectJournal(path).stop,"interrupted_reservation");
  assert.equal(inspectJournal(path).reservedMicros,45024);
  assert.equal(budget.snapshot().reservedMicros,45024);
  assert.throws(()=>budget.reserve(request));
  assert.throws(()=>new SolBudget(path,()=>"other"));
  settle(receipt);
  assert.equal(budget.snapshot().estimatedMicros,650);
  assert.equal(budget.snapshot().reservedMicros,0);
  assert.throws(()=>settle(receipt));
  assert.throws(()=>budget.reserve(request));
  assert.equal(budget.snapshot().stop,"budget_exhausted");
  assert.deepEqual(log().map(row=>row.event),["budget","reserved","settled","blocked"]);
  const report=inspectJournal(path);
  assert.equal(report.estimatedMicros,650);
  assert.equal(report.stop,"budget_exhausted");
  assert.equal(report.settled,1);
  assert.ok(!JSON.stringify(report).includes(receipt.requestId));
  appendFileSync(path,'{"event":"bro');
  assert.equal(inspectJournal(path).stop,"invalid_journal");
  assert.equal(inspectJournal(path).estimatedMicros,650);
});
test("Receipts are unique across questions, not just within a single answer",t=>{
  const {budget}=setup(t);
  budget.reserve(request)(receipt);
  budget.reserve(request)(receipt);
  assert.equal(budget.snapshot().stop,"unresolved_receipt");
  assert.equal(budget.snapshot().estimatedMicros,650);
  assert.ok(budget.snapshot().reservedMicros>0);
  assert.throws(()=>budget.reserve(request));
});
test("Missing, unpriced, wrong-tier and oversized responses leave the reservation open",t=>{
  for(const patch of [null,{status:429},{inputTokens:0},{inputTokens:1513},{outputTokens:4201},
      {standardTier:false},{model:"other"},{requestId:"sk-redacted"},{requestId:null}]){
    const {budget,log,path}=setup(t);
    budget.reserve(request)(patch?{...receipt,...patch}:null);
    assert.throws(()=>budget.reserve(request));
    assert.equal(budget.snapshot().stop,"unresolved_receipt");
    assert.equal(log().at(-1).event,"unresolved");
    assert.equal(inspectJournal(path).stop,"unresolved_receipt");
    assert.ok(!JSON.stringify(log()).includes("sk-"));
  }
});
const sentence="Reported revenue was $12 million.";
const evidence=[{id:"e",materialId:"m",materialTitle:"Report",sourceVersionId:"v",locationType:"page",
  locationValue:"3",evidenceType:"founder_claim",quotedText:sentence,aiProcessingAllowed:true}];
const run=budget=>reviewProject(passages(evidence),[],{mode:"ask",locale:"en",question:"What was the revenue?"},
  {...evaluationConfig("fake-only"),attemptGuard:budget});
test("A blocked generation does not reach fetch and does not count as a call",async t=>{
  const {budget}=setup(t,40000);
  const spy=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected")});
  const output=await run(budget);
  assert.equal(spy.mock.callCount(),0);
  assert.equal(budget.snapshot().stop,"budget_exhausted");
  assert.equal(output.traces.length,0);
  assert.equal(measure(output,evidence,true).valid,false);
});
test("Both application transport turns book usage before the next call; partial traces cannot pass",async t=>{
  const {budget,log}=setup(t);
  let n=0;
  t.mock.method(globalThis,"fetch",async(url,opt)=>{
    ++n;
    const body=JSON.parse(opt.body), entry=log().at(-1);
    assert.equal(entry.event,"reserved");
    assert.equal(entry.maxOutputTokens,body.max_completion_tokens);
    assert.equal(body.service_tier,"default");
    assert.equal(body.response_format.type,"json_schema");
    assert.equal(entry.maxInput,512+Buffer.byteLength(JSON.stringify(body.response_format))+body.messages.reduce((sum,m)=>sum+Buffer.byteLength(m.content),0));
    assert.equal(budget.snapshot().estimatedMicros,650*(n-1));
    const answer=n===1?{findings:[{kind:"answer",analysis:sentence,verify:"Check the ledger.",sources:[{ref:"E1",whole:true}]}]}:
      {complete:true,checks:[{index:0,verdict:"supported"}]};
    return Response.json({model,service_tier:"default",usage:{prompt_tokens:200,completion_tokens:25},
      choices:[{finish_reason:"stop",message:{content:JSON.stringify(answer)}}]},{headers:{"x-request-id":"req_"+n}});
  });
  const result=await run(budget);
  assert.equal(n,2);
  assert.equal(budget.snapshot().estimatedMicros,1300);
  const seen=new Set();
  assert.equal(measure(result,evidence,true,seen).valid,true);
  const duplicate=measure(result,evidence,true,seen);
  assert.equal(duplicate.stop,"incomplete_receipt");
  assert.deepEqual([duplicate.calls,duplicate.verifiedCalls,duplicate.inputTokens,duplicate.outputTokens],[2,0,0,0]);
  const within=measure({...result,receipts:[result.receipts[0],result.receipts[0]]},evidence,true);
  assert.deepEqual([within.calls,within.verifiedCalls,within.inputTokens,within.outputTokens],[2,1,200,25]);
  assert.doesNotMatch(JSON.stringify(log()),/ledger|revenue|fake-only/);
  for(const patch of [{finish:null},{finish:"length"},{standardTier:false}])
    assert.equal(measure({...result,receipts:[result.receipts[0],{...result.receipts[1],...patch}]},evidence,true).valid,false);
  assert.equal(measure({...result,traces:result.traces.slice().reverse()},evidence,true).stop,"incomplete_request_trace");
});
test("An interrupted transport leaves a durable unresolved request and refuses further attempts",async t=>{
  const {budget,log}=setup(t);
  const spy=t.mock.method(globalThis,"fetch",async()=>{throw Error("network")});
  await run(budget);
  await run(budget);
  assert.equal(spy.mock.callCount(),1);
  assert.deepEqual(log().map(r=>r.event),["budget","reserved","unresolved"]);
  assert.equal(budget.snapshot().stop,"unresolved_receipt");
});
