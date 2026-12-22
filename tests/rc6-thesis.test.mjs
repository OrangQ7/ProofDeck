import {test} from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {AnalystResponse} from "../apps/vc-web/src/components/AnalystResponse.tsx";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {analystFormat} from "../apps/gateway/src/modules/vc-screening/analyst-format.ts";
import {validateRows} from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import {depthIssue} from "../apps/gateway/src/modules/vc-screening/analyst-depth.ts";

function makePool() {
  return passages(["Customers pay subscriptions for each active seat.",
    "Annual renewals include expired agreements only when",
    "the same customer is still negotiating a renewal.",
    "Renewals depend on usage and price discounts.",
    "Discounts reduce cash collected on each renewal.",
    "The company receives cash only after invoicing.",
    "Additional services carry a separate delivery charge.",
    "Switching costs have not been measured.",
    "Pilot users have no obligation to pay."
  ].map((quotedText,i)=>({id:"b"+i,materialId:"issuer",sourceVersionId:"v1",blockIndex:i,
    locationType:"page",locationValue:"3",materialTitle:"Quarter.pdf",quotedText,aiProcessingAllowed:true})));
}
const refs=(...a)=>a.map(i=>({ref:"E"+i,whole:true}));
const rows=[
  {kind:"thesis",analysis:"Subscription renewals could sustain cash receipts from active seats.",verify:"Reconcile renewal invoices to bank receipts.",sources:refs(1,2,3,6,8)},
  {kind:"condition",analysis:"Renewal prices must cover delivery costs after discounts.",verify:"Compare renewal orders with agreed discounts and service costs.",sources:refs(4,5)},
  {kind:"falsifier",analysis:"If cash collections fall at the next renewal, reject the investment thesis.",verify:"Match each bank receipt to its renewal invoice and rival quotes.",sources:refs(5,6)}
];
const short=rows.map((r,i)=>i?r:{...r,sources:refs(1)});
async function run(initial,{correction,repair,reject,pool=makePool()}={}) {
  const calls=[];
  const result=await reviewProject(pool,[],{mode:"thesis",locale:"en"},{provider:"openai",apiKey:"offline",independentReview:true},async(_,raw)=>{
    const p=JSON.parse(raw);calls.push(p);
    if(!p.findings)return JSON.stringify({findings:p.retry?(repair??initial):initial});
    const propose=p.allowCorrection && correction;
    return JSON.stringify({complete:!propose&&!reject,checks:p.findings.map(({index})=>({index,
      verdict:index===0?(propose?"missing_context":reject?"unsupported":"supported"):"supported",
      replacement:index===0&&propose?correction:null}))});
  });
  return {calls,result};
}
test("Thesis admits up to eight verified references without sacrificing its separate review",async()=>{
  const a=await run(rows);
  assert.deepEqual(a.result.traces.map(t=>t.phase),["initial","review"]);
  assert.equal(a.result.findings[0].sources.length,5);
  for(const phase of ["initial","repair"])assert.equal(analystFormat("thesis",phase,{}).json_schema.schema.properties.findings.items.properties.sources.maxItems,8);
  assert.equal(analystFormat("ask","initial",{}).json_schema.schema.properties.findings.items.properties.sources.maxItems,4);
  const tooMany=await run([{...rows[0],sources:refs(1,2,3,4,5,6,7,8,9)},...rows.slice(1)]);
  assert.equal(tooMany.result.findings.length,0);
  assert.ok(tooMany.result.issues.some(i=>i.code==="source_count"));
});
test("Parallel reasoning cannot occupy a required section twice or displace another section",async()=>{
  const duplicate={...short[0],analysis:"Subscription renewal could generate higher cash collections."};
  const broken=[short[0],duplicate,short[1]];
  const a=await run(broken,{repair:[short[0],short[2]]});
  assert.deepEqual(a.calls[1].retry.replace.map(r=>r.kind),["thesis","falsifier"]);
  assert.deepEqual(a.calls[1].retry.accepted.map(r=>r.kind),["condition"]);
  assert.deepEqual(a.result.findings.map(f=>f.kind),["thesis","condition","falsifier"]);
  assert.equal(a.calls.length,3);
  const b=await run([...short,duplicate]);
  assert.equal(b.result.findings.length,0);
});
test("A falsifier needs an observable trigger and a reversal, even if the reviewer agrees",async()=>{
  const f={...short[2],sources:[{quote:"Discounts reduce renewal cash."}]};
  for(const analysis of ["If renewal collections rise, continue to monitor cash.",
    "如果回款下滑，就否决这张发票。","若回款下降，等到下个季度再决定是否撤回投资论点。",
    "If collections weaken, should we reject the thesis?",
    "If renewal receipts fall, consider whether to reject the investment thesis.",
    "If renewal receipts fall, reject the invoice.","若情况有变化，就撤回关于现金流的投资判断。",
    "若回款增加，就继续关注。","若下一季收款下滑，也不撤回投资论点。","If receipts decline we will not reject the thesis."]){
    assert.equal(depthIssue({...f,analysis},"thesis"),"depth_not_falsifiable",analysis);
  }
  assert.equal(depthIssue({...f,analysis:"撤回现金流改善的论点。",verify:"用银行回单检查持续下滑的原因。"},"thesis"),"depth_not_falsifiable");
  for(const [analysis,verify] of [
    ["回款是检验续费质量的依据。","核对下一季银行回单，若续约回款持续下降，就撤回增长假设。"],
    ["Subscription renewals are the test of cash generation.","Compare bank receipts at the next renewal. Reject the thesis if receipts fall."],
    ["若续费回款在下个季度下降，就撤回投资判断。","核对续费合同和银行流水。"]
  ])assert.equal(depthIssue({...f,analysis,verify},"thesis"),undefined,analysis);
});
test("A split renewal exception is available to drafting and review without crossing a page or revocation",async()=>{
  const a=await run(short,{correction:rows[0]});
  assert.ok(a.calls[0].thesisContext?.some(pair=>pair.join(",")==="E2,E3"));
  assert.deepEqual(a.calls[0].thesisContext,a.calls[1].thesisContext);
  assert.deepEqual(a.result.traces.map(t=>t.phase),["initial","review","review"]);
  assert.equal(a.result.findings.length,3);
  for(const patch of [{sourceVersionId:"v2"},{materialId:"other"},{locationValue:"4"},{blockIndex:8},{aiProcessingAllowed:false},{disabledAt:"2026-12-18"}]){
    const pool=makePool();Object.assign(pool[2].item,patch);
    const b=await run(short,{pool});
    assert.ok(!b.calls[0].thesisContext?.some(pair=>pair.join(",")==="E2,E3"));
    if(patch.disabledAt||patch.aiProcessingAllowed===false)assert.doesNotMatch(JSON.stringify(b.calls),/same customer is still/);
  }
});
test("Neither an unsupported revision nor a rejected re-review can publish a thesis",async()=>{
  for(const options of [{correction:{...rows[0],analysis:"Subscriptions earned $999 million."}},
    {correction:{...rows[0],sources:refs(999)}},{correction:rows[0],reject:true},{correction:rows[1]}]){
    const a=await run(short,options);
    assert.equal(a.result.findings.length,0);
    assert.ok(a.calls.length<=3);
  }
});
test("Withheld analysis identifies the failed section and a targeted verification step in both languages",async t=>{
  const prev=globalThis.React;globalThis.React=React;t.after(()=>{if(prev)globalThis.React=prev;else delete globalThis.React});
  const {result}=await run(short,{reject:true});
  for(const zh of [true,false]){
    const html=renderToStaticMarkup(React.createElement(AnalystResponse,{zh,eligible:new Set(),result:{...result,matches:[],diligence:[]},onEvidence(){}}));
    assert.match(html,zh?/核心论点/:/Core thesis/);
    assert.doesNotMatch(html,/Subscription renewals could/);
  }
});

test("Repairs get only previously sent refs, and a rejected draft never becomes fallback text",async()=>{
  const bad={...short[0],analysis:"Private-draft-marker. The company has an unassailable moat from renewals."};
  const a=await run([bad,...short.slice(1)],{repair:[short[0]]});
  assert.deepEqual(a.calls[1].retry.replace[0].previousRefs,["E1"]);
  assert.doesNotMatch(JSON.stringify(a.calls[1]),/Private-draft-marker/);
  const b=await run([{...bad,sources:refs(999)},...short.slice(1)]);
  assert.doesNotMatch(JSON.stringify([b.calls[1],b.result]),/Private-draft-marker|E999/);
  const c=await run([{...short[0],sources:refs(5,6)},...short.slice(1)],{reject:true});
  assert.deepEqual(c.result.matches.slice(0,2).map(p=>p.ref),["E5","E6"]);
  assert.doesNotMatch(JSON.stringify(c.result),/Subscription renewals could/);
});
test("A fourth unrecognized section cannot be silently dropped",async()=>{
  const x=await run([...short,{...short[0],kind:"recommendation"}]);
  assert.equal(x.result.findings.length,0);
  assert.ok(x.result.issues.some(i=>i.code==="invalid_kind"));
});
test("A correction with an incorrect magnitude or absent source is attributed to the right section",async()=>{
  const a=await run(short,{correction:{...short[0],sources:refs(999)}});
  assert.ok(a.result.issues.some(i=>i.kind==="thesis"&&i.code==="unknown_ref"));
  assert.equal(a.result.findings.length,0);
  assert.equal(a.calls.length,2);
});

test("A count needs the customer noun and a currency translation needs its own line",async()=>{
  for (const [left,right] of [
    ["There were over 1,800","customers committed to annual subscriptions."],
    ["Product revenues were RMB973.5 million","(US$145.2 million) for the quarter."],
  ]){
    const pool=makePool();
    for(const [i,text] of [[1,left],[2,right]]){pool[i].text=text;pool[i].item.quotedText=text;}
    const a=await run(short,{pool});
    assert.ok(a.calls[0].thesisContext.some(pair=>pair.join(",")==="E2,E3"));
    pool[2].item.sourceVersionId="old";
    const b=await run(short,{pool});
    assert.ok(!b.calls[0].thesisContext?.some(pair=>pair.join(",")==="E2,E3"));
  }
});

test("A held wrapped count can explain a different metric but cannot authorize a number",()=>{
  const pool=makePool();
  for(const [i,text] of [[0,"The service expanded with over 1,800"],[1,"customers committed to annual subscriptions."],[2,"The renewal rate was 91%."]]){
    pool[i].text=text;pool[i].item.quotedText=text;
  }
  const sent=new Map(pool.map(p=>[p.ref,p]));
  const check=(extra={})=>validateRows([{...short[0],analysis:"The renewal rate was 91%.",sources:refs(3,2,1),...extra}],
    {sent,mode:"thesis",heldRefs:new Set(["E1"])})[0];
  assert.ok(check().finding,JSON.stringify(check()));
  for(const extra of [
    {sources:refs(3,1)}, {sources:[...refs(3,1),{ref:"E2",quote:"annual subscriptions"}]},
    {analysis:"The company earned $1,800."}, {analysis:"The company serves 1800 customers."},
    {verify:"Reconcile the $1,800 to receipts."},{analysis:"The company grew 1800%."}
  ])assert.equal(check(extra).code,"financial_scope_unverified");
  for(const patch of [{locationValue:"4"},{materialId:"elsewhere"},{sourceVersionId:"old"},{blockIndex:7}]){
    const item=pool[1].item;
    pool[1].item={...item,...patch};
    assert.equal(check().code,"financial_scope_unverified");
    pool[1].item=item;
  }
  pool[0].text=pool[0].item.quotedText="Net sales $1,800";
  assert.equal(check().code,"financial_scope_unverified");
});
