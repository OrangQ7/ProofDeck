import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import { AnalystResponse } from "../apps/vc-web/src/components/AnalystResponse.tsx";
import { reviewProject } from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import { passages, transaction } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { scopedConflicts } from "../apps/gateway/src/modules/vc-screening/analyst-counterevidence.ts";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";

const excerpts=(...texts)=>passages(texts.map((quotedText,i)=>({
  quotedText,id:"e"+i,materialId:"m"+i,sourceVersionId:"v"+i,materialTitle:"Source"+i+".txt",
  locationType:"page",locationValue:"1",contentHash:"h"+i,aiProcessingAllowed:true,evidenceType:"founder_claim"
})));
const refs=pool=>pool.map(p=>({ref:p.ref,whole:true}));
const answer=(analysis,sources,kind="answer")=>({analysis,sources,kind,verify:"Check the original."});
const check=(pool,analysis,sources=refs(pool),kind)=>validateRows([answer(analysis,sources,kind)],{
  sent:new Map(pool.map(p=>[p.ref,p])),mode:"ask",terms:transaction(pool)
})[0];
const ask={mode:"ask",question:"What was the revenue?"};
const injected={provider:"openai",apiKey:"offline",independentReview:true};
const simulate=(pool,request,finding,inspect=()=>{},verdict="supported")=>
  reviewProject(pool,[],request,injected,async(_,raw)=>{
    const payload=JSON.parse(raw);
    inspect(payload);
    return JSON.stringify(payload.findings?{checks:[{index:0,verdict}],complete:true}:{findings:[finding]});
  });
const terms=["Pre-money valuation: USD 20 million.","Total round size: USD 4 million.","Fund investment: USD 2 million."];
test("Calculated figures require the cited deal inputs and preserve entry vs exit, units and currency",()=>{
  const pool=excerpts(...terms);
  for(const analysis of ["Post-money valuation: USD 24,000,000.","Entry stake: 8.33%.","入场股比为 8.33%。","投后估值为 24000000 美元。"]){
    const row=check(pool,analysis);
    assert.equal(row.finding?.basis,"calculation",analysis+" "+row.code);
  }
  for(const analysis of ["Revenue was USD 24,000,000.","Post-money valuation: GBP 24,000,000.",
    "Post-money valuation: USD 24,000,000 million.","Post-money valuation: 24,000,000 gbp.",
    "Exit ownership: 8.33%.","Entry stake: 8.33%. Gross margin: 8.33%."]){
    assert.equal(check(pool,analysis).code,"calculation_mismatch",analysis);
  }
  assert.ok(check(pool,"Entry stake: 8.33%.",refs(pool).slice(0,2)).code);
  const other="Review the original agreement.";
  const long=excerpts(...terms.map(t=>t+" "+other));
  assert.equal(check(long,"Entry stake: 8.33%.",long.map(({ref})=>({ref,quote:other}))).code,"missing_calculation_inputs");
});
test("A clipped negation survives a split across overlapping passages",()=>{
  const pool=excerpts("x".repeat(1247)+"。尚未取得生产许可证。"+"y".repeat(190));
  assert.equal(pool[1].offset,1250);
  assert.ok(pool[1].text.startsWith("取得"));
  assert.ok(check(pool,"公司已取得生产许可证。",[{ref:pool[1].ref,quote:"取得生产许可证。"}]).code);
});
test("A PDF line ending in negation must accompany the next block on the same page and version",()=>{
  const [a,b]=excerpts("The issuer has not","obtained a production license.");
  const first={...a.item,blockIndex:3};
  const next={...first,id:b.item.id,quotedText:b.text,blockIndex:4};
  const pool=passages([first,next]);
  const statement="The issuer has obtained a production license.";
  assert.equal(check(pool,statement,refs(pool).slice(1)).code,"clipped_qualifier");
  assert.equal(check(pool,statement).code,"negation_mismatch");
  assert.ok(check(pool,"The issuer has not obtained a production license.").finding);
  for(const patch of [{sourceVersionId:"new"},{locationValue:"2"},{materialId:"other"},{blockIndex:6}])
    assert.ok(!passages([first,{...next,...patch}])[1].previousNegation);
});
test("Disambiguate repeated quotes and reject fabricated page, file, identity and sheet",()=>{
  const phrase="secured approval";
  const repeated=excerpts("Company A secured approval. Company B never secured approval.");
  assert.equal(check(repeated,"Company B secured approval.",[{ref:"E1",quote:phrase}]).code,"quote_mismatch");
  const pool=excerpts("The company signed the contract.");
  for(const extra of [{page:2},{file:"Wrong.txt"},{sourceVersionId:"revoked"},{evidenceId:"e99"}])
    assert.equal(check(pool,pool[0].text,[{...refs(pool)[0],...extra}]).code,"source_mismatch");
  Object.assign(pool[0].item,{locationType:"cell",locationValue:"FY!B3:C3",locatorMetadata:{sheet:"Q4"}});
  assert.equal(check(pool,pool[0].text).code,"source_mismatch");
});
test("Disclosures, interpretations and unresolved questions have distinct labels",()=>{
  const pool=excerpts("The company signed the contract.");
  assert.equal(check(pool,pool[0].text).finding.basis,"disclosure");
  assert.equal(check(pool,"A contract could support expansion.").finding.basis,"inference");
  assert.equal(check(pool,"The contract value is unknown.",refs(pool),"gap").finding.basis,"unresolved");
});
test("Material disagreements are visible offline and a rubber-stamp reviewer cannot choose one side",async()=>{
  const pool=excerpts("FY2025 Revenue: $12 million.","FY2025 Revenue: $15 million.");
  const result=await reviewProject(pool,[],ask,{provider:"local"});
  assert.equal(result.differences.length,1);
  assert.deepEqual(result.differences[0].sources.map(s=>s.ref),["E1","E2"]);
  const one=await simulate(pool,ask,answer(pool[0].text,refs(pool).slice(0,1)));
  assert.equal(one.findings.length,0);
  assert.ok(one.issues.some(i=>i.code==="unresolved_counterevidence"));
  const both=await simulate(pool,{mode:"crosscheck"},answer("The reports disagree on revenue.",refs(pool),"tension"));
  assert.equal(both.findings[0]?.basis,"unresolved",JSON.stringify(both.issues));
  assert.equal(scopedConflicts(pool,[],scopedConflicts(pool,[])).length,0);
  for(const second of ["FY2024 Revenue: $15 million.","FY2025 Revenue: $12 million.","FY2025 revenue target: $15 million."])
    assert.equal(scopedConflicts(excerpts(pool[0].text,second),[]).length,0,second);
});
test("Reviewer sees adverse disclosures beyond initial search, never revoked or unapproved text",async()=>{
  const pool=excerpts("Renewal contracts were signed.",...Array(42).fill("Renewal contracts were signed. "+"Standard renewals. ".repeat(50)),
    "Renewal contracts were terminated.","Renewal contracts were revoked privately.","Renewal contracts were disputed privately.");
  pool.at(-2).item.aiProcessingAllowed=false;
  pool.at(-1).item.disabledAt="2026-12-01";
  const payloads=[];
  const out=await simulate(pool,{mode:"ask",question:"Were renewal contracts signed?"},
    answer(pool[0].text,refs(pool).slice(0,1)),p=>payloads.push(p),"contradiction");
  const reviewer=payloads.find(p=>p.findings);
  assert.doesNotMatch(JSON.stringify(payloads),/privately/);
  assert.ok(!payloads[0].excerpts.some(p=>p.ref===pool.at(-3).ref));
  assert.ok(reviewer?.findings[0].counterRefs.includes(pool.at(-3).ref));
  assert.ok(reviewer.excerpts.some(p=>p.text==="Renewal contracts were terminated."));
  assert.equal(out.findings.length,0);
  assert.equal(out.reason,"review_failed");
});
test("A proposed reviewer rewrite cannot silently drop the opposing disclosure",async()=>{
  const pool=excerpts("FY2025 Revenue: $12 million.","FY2025 Revenue: $15 million.");
  const initial=answer("The revenue disclosures disagree.",refs(pool),"gap");
  const replacement=answer("The company reported FY2025 revenue of $12 million.",refs(pool).slice(0,1),"gap");
  let reviews=0;
  const out=await reviewProject(pool,[],ask,injected,async(_,raw)=>{
    if(!JSON.parse(raw).findings)return JSON.stringify({findings:[initial]});
    const check=++reviews===1?{index:0,verdict:"missing_context",replacement}:{index:0,verdict:"supported"};
    return JSON.stringify({complete:true,checks:[check]});
  });
  assert.equal(reviews,1);
  assert.equal(out.findings.length,0);
  assert.equal(out.reason,"review_failed");
});
test("Bilingual source buttons and basis disappear if source version, permissions or text change",async t=>{
  const prev=globalThis.React;
  globalThis.React=React;
  t.after(()=>{if(prev)globalThis.React=prev;else delete globalThis.React;});
  const pool=excerpts("The company signed the contract.");
  const result=await simulate(pool,ask,answer(pool[0].text,refs(pool)));
  const render=(patch={},zh=true,eligible=new Set(["e0"]))=>renderToStaticMarkup(React.createElement(AnalystResponse,
    {result,zh,evidence:[{...pool[0].item,...patch}],eligible,onEvidence(){}}));
  assert.match(render(),/原文披露/);
  assert.match(render(),/第 1 页/);
  assert.match(render({},false),/As disclosed/);
  for(const patch of [{sourceVersionId:"new"},{contentHash:"edited"},{locationValue:"2"},{quotedText:"Removed"},
    {disabledAt:"2026-12-01"},{aiProcessingAllowed:false},{publicLead:true}]){
    assert.match(render(patch),/引用材料已更改/);
    assert.doesNotMatch(render(patch),/signed the contract/);
  }
  assert.match(render({},false,new Set()),/Sources changed/);
});
