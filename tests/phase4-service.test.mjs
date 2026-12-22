import {test} from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {AnalystResponse} from "../apps/vc-web/src/components/AnalystResponse.tsx";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {depthIssue, openQuestions} from "../apps/gateway/src/modules/vc-screening/analyst-depth.ts";

const excerpts=(...texts)=>passages(texts.map((quotedText,i)=>({
  quotedText,id:"e"+i,materialId:"d"+i,sourceVersionId:"s"+i,contentHash:"h"+i,materialTitle:"Doc"+i+".pdf",
  locationType:"page",locationValue:"2",evidenceType:"founder_claim",aiProcessingAllowed:true
})));
const pool=excerpts("Customers pay annual subscriptions for dispatch software.",
  "Renewals fell when customers received rival quotes.", "The company offers discounts before contract renewal.");
const author=[
  {kind:"thesis",analysis:"Annual subscription fees could support cash generation at renewal.",verify:"Trace invoices to bank receipts.",sources:[{ref:"E1",whole:true}]},
  {kind:"condition",analysis:"The renewal price must cover support costs despite competing offers.",verify:"Match retained contracts to service costs.",sources:[{ref:"E2",whole:true}]},
  {kind:"falsifier",analysis:"If net receipts fall after discounts at the next renewal, reject the cash thesis.",verify:"Compare net receipts and discounts by renewal cohort against rival quotes.",sources:[{ref:"E3",whole:true}]},
];
const review=(opts={})=>{
  const calls=[];
  return reviewProject(pool,[],{mode:"thesis",locale:"en"},{provider:"openai",apiKey:"stub",independentReview:true},async(_,raw)=>{
    const p=JSON.parse(raw);
    calls.push(p);
    if(!p.findings)return JSON.stringify({findings:opts.generate?.(p)??author});
    return JSON.stringify({complete:opts.complete??true,checks:p.findings.map(({index})=>({index,verdict:"supported",...opts.judge?.(index)}))});
  }).then(out=>({out,calls}));
};
test("Depth hints travel as references only, without extra model turns",async()=>{
  const {out,calls}=await review();
  assert.equal(out.findings.length,3,JSON.stringify(out.issues));
  assert.ok(!out.depthGaps?.length);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].depthEvidence,calls[1].depthEvidence);
  for(const p of calls) {
    assert.ok(p.depthEvidence.monetization.length);
    assert.ok(Object.values(p.depthEvidence).flat().every(r=>p.excerpts.some(e=>e.ref===r)));
    assert.equal(p.diligence,undefined);
  }
  assert.equal(out.receipts.length,0);
});
test("A repair may fix an unsupported moat, but cannot add a fourth request",async()=>{
  const {out,calls}=await review({generate:p=>p.retry?[author[0]]:[
    {...author[0],analysis:"Annual subscriptions prove the company has a durable moat."},...author.slice(1)]});
  assert.equal(calls[1].retry.replace[0].code,"depth_unsupported_moat");
  assert.ok(calls[1].retry.replace[0].hint);
  assert.equal(calls.length,3);
  assert.deepEqual(out.findings.map(f=>f.analysis),author.map(f=>f.analysis));
});
test("Reviewers cannot remove the test or insert an unsupported competitive claim",async()=>{
  for(const options of [{complete:false},{judge:i=>i===2?{verdict:"unsupported"}:{}},
    {judge:i=>i===0?{verdict:"missing_context",replacement:{...author[0],analysis:"The company has a durable moat thanks to its subscriptions."}}:{}}]){
    const {out,calls}=await review(options);
    assert.equal(out.findings.length,0);
    assert.ok(out.matches.length>0);
    assert.equal(calls.length,2);
  }
});
test("No false model result, no revoked text, no checks on simple fact lookup",async()=>{
  const items=excerpts("Customers pay annual subscriptions.", "Subscriptions include a private demo offer.",
    "Customer retention fell in prohibited material.");
  items[1].item.aiProcessingAllowed=false;
  items[2].item.disabledAt="2026-01-01";
  const result=await reviewProject(items,[],{mode:"thesis"},{provider:"local"});
  assert.equal(result.reason,"offline");
  assert.deepEqual(result.findings,[]);
  assert.equal(result.traces.length,0);
  assert.ok(result.diligence.some(d=>d.topic==="competition" && d.question.includes("难以判断")));
  assert.ok(result.diligence.every(d=>d.sources.every(s=>s.evidenceId==="e0")));
  assert.doesNotMatch(JSON.stringify(result),/private demo|prohibited/);
  const fact=await reviewProject(items,[],{mode:"ask",question:"Which page?"},{provider:"local"});
  assert.equal(fact.diligence,undefined);
});
test("Open comparisons and missing decision windows are visible but never scored",()=>{
  const incomplete=[{kind:"thesis",analysis:"Revenue may grow.",verify:"Check subscriptions."},
    {kind:"falsifier",analysis:"Reject if receipts decline.",verify:"Inspect the cash ledger."}];
  assert.deepEqual(openQuestions("thesis",incomplete),["alternatives","horizon"]);
  assert.deepEqual(openQuestions("challenge",incomplete),["horizon"]);
  assert.deepEqual(openQuestions("ask",incomplete),[]);
});
test("First payment is an open question for zero revenue, and hardware bundles are not pure subscriptions",async()=>{
  for(const [text,re] of [
    ["The venture recognized $0 in revenue.",/首笔付费/],
    ["该企业尚无收入，产品仍在免费试点。",/首笔付费/],
    ["Its business model spans hardware sales and platform subscriptions.",/分项报价|按硬件/]
  ])for(const mode of ["thesis","challenge"]){
    const out=await reviewProject(excerpts(text),[],{mode},{provider:"local"});
    const q=out.diligence?.find(d=>d.topic==="monetization");
    assert.match(q?.question??"",re,text);
    assert.equal(q.sources[0].quote,text);
    assert.doesNotMatch(q.question,/抽查期末|抽一笔确认收入/);
  }
});
test("Financial boilerplate and patent carrying cost cannot stand in for market alternatives",async()=>{
  const docs=excerpts("as an alternative to, or substitute for, net cash provided by operating activities.",
    "Purchased patents), acquisition-related expenses, mark-to-market adjustments on deferred assets.",
    "Subscription revenue grew this quarter.");
  const local=await reviewProject(docs,[],{mode:"challenge"},{provider:"local"});
  const rival=local.diligence.find(d=>d.topic==="competition");
  assert.deepEqual(rival.sources.map(s=>s.evidenceId),["e2"]);
  assert.match(rival.question,/难以判断/);
});
test("A genuine acknowledgement of incomplete conversion is allowed; unsupported certainty is not",()=>{
  const probe=(analysis,quote)=>depthIssue({kind:"answer",analysis,verify:"Trace invoices to bank receipts.",sources:[{quote}]},"ask");
  assert.equal(probe("Management has secured production orders.","Management expects production orders after the pilot."),"depth_unproven_order");
  assert.equal(probe("All registered users are paying customers.","Users register for free."),"depth_unproven_payer");
  assert.equal(probe("The supplier has collected outstanding invoices.","Outstanding invoices require approval."),"depth_unproven_payment");
  assert.equal(probe("The supplier has collected outstanding invoices.","The supplier has collected outstanding invoices."),undefined);
  assert.equal(probe("仅凭专利数量无法证明公司具备定价权。","公司申请了材料技术专利。"),undefined);
  assert.equal(probe("The company has a durable moat.","We store patterns for every user."),"depth_unsupported_moat");
});
test("A second retention disclosure is linked independently, without mixing capped or revoked versions",async()=>{
  const docs=excerpts("Dollar-Based Net Retention Rate was 106%.","Dollar-Based Net Retention Rate was 108%.",
    "Dollar-Based Net Retention Rate was 115%.");
  docs[2].item.aiProcessingAllowed=false;
  const find=async()=> (await reviewProject(docs,[],{mode:"thesis",locale:"en"},{provider:"local"}))
    .diligence.find(d=>d.topic==="growth");
  const pair=await find();
  assert.equal(pair.sources.length,2);
  assert.equal(new Set(pair.sources.map(s=>s.sourceVersionId)).size,2);
  assert.match(pair.question,/cohort definitions/);
  assert.doesNotMatch(JSON.stringify(pair),/115%/);
  docs[1].item.disabledAt="2026-12-18";
  const one=await find();
  assert.equal(one.sources.length,1);
  assert.doesNotMatch(one.question,/both periods/);
});
test("A changed diligence-only excerpt invalidates the rendered result in either language",async t=>{
  const prev=globalThis.React; globalThis.React=React;
  t.after(()=>{if(prev)globalThis.React=prev;else delete globalThis.React;});
  for(const zh of [true,false]){
    const r=await reviewProject(pool,[],{mode:"thesis",locale:zh?"zh":"en"},{provider:"local"});
    const evidence=pool.map(p=>({...p.item}));
    const result={...r,matches:[],differences:[],depthGaps:["alternatives","horizon"]};
    const render=()=>renderToStaticMarkup(React.createElement(AnalystResponse,{result,zh,evidence,
      eligible:new Set(evidence.map(e=>e.id)),onEvidence(){}}));
    const body=render();
    assert.match(body,zh?/下一步核验/:/Diligence questions/);
    assert.match(body,zh?/重审判断/:/revisit the decision/);
    assert.match(body,zh?/第 2 页/:/p. 2/);
    evidence.find(e=>e.id===r.diligence[0].sources[0].evidenceId).sourceVersionId="withdrawn";
    assert.match(render(),zh?/引用材料已更改/:/Sources changed/);
    assert.doesNotMatch(render(),/subscriptions/);
  }
});
