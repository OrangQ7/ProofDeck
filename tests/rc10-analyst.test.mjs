import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewProject } from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";

function fixture(...lines) {
  return passages(lines.map((quotedText,i)=>({id:"line"+i,materialId:"issuer",sourceVersionId:"v1",
    blockIndex:i,locationType:"page",locationValue:"3",materialTitle:"Seed.pdf",quotedText,aiProcessingAllowed:true})));
}
const check = (line,analysis,verify="Obtain monthly bank statements.",quote=line)=>{
  const pool=fixture(line);
  return validateRows([{kind:"answer",analysis,verify,sources:[{ref:"E1",quote}]}],
    {mode:"ask",pool,sent:new Map(pool.map(p=>[p.ref,p]))})[0];
};
const dependent = "If this round closes, our cash runway will extend to 18 months.";
const current = "Cash runway is 18 months.";
const warning = "Our auditors expressed substantial doubt about our ability to continue as a going concern.";

test("The same digits cannot move a runway from post-close to today, or a shortfall into coverage", ()=>{
  for(const [line,good,bad] of [
    [dependent,"If the round closes, runway could extend to 18 months.",current],
    ["Cash runway is 6 months, or 18 months after closing.","Current runway is 6 months.",current],
    ["Previously, cash runway was 18 months. Current runway is 6 months.","Current runway is 6 months.","Current runway is 18 months."],
    ["Our cash runway is under 18 months.","Cash lasts less than 18 months.","Cash covers 18 months."],
    ["Current cash covers 6 months and an 18-month lease is pending.","Cash runway is 6 months.",current],
    ["We have sufficient cash for 6 months. With new funding, we expect 18 months of runway.","Cash runway is 6 months.",current],
    ["Our cash balance is insufficient to fund operations for the next 12 months.",
      "Cash is insufficient to cover 12 months.","Cash is sufficient to cover 12 months."],
    ["若本轮融资成功，公司现金可维持18个月运营。","本轮融资后现金可支撑18个月。","公司当前现金可维持18个月运营。"],
    ["公司现有现金不足以维持12个月运营。","现金不足以支撑12个月。","公司现有现金足以维持12个月运营。"],
    ["We have 18 months of runway.","Our cash covers 18 months.","Current runway is 18 years."],
    ["We have 18 customers.","We have 18 customers.",current],
    ["Free cash flow was positive for 18 months.","Free cash flow was positive for 18 months.",current],
    [warning,"The auditor identified substantial doubt about the company as a going concern.","There is no material going-concern risk."],
    ["审计报告指出公司持续经营存在重大不确定性。","持续经营存在重大不确定性。","公司不存在持续经营风险。"]
  ]){
    assert.ok(check(line,good).finding,good);
    assert.ok(check(line,bad).code,bad);
    assert.ok(check(line,good,bad).code,"follow-up: "+bad);
  }
});

test("Shortened quotes retain the closing condition and genuine diligence questions stay open",()=>{
  assert.equal(check(dependent,current,undefined,"our cash runway will extend to 18 months").code,"forecast_as_actual");
  const tail="Our cash runway is 18 months, subject to completing this financing.";
  assert.equal(check(tail,current,undefined,"Our cash runway is 18 months").code,"forecast_as_actual");
  assert.ok(check(dependent,"The company describes a financing scenario.","Can cash cover 18 months without the financing?").finding);
  assert.ok(check("The company now holds sufficient cash for 18 months.",current).finding);
  assert.ok(check("We have 18 months of runway without any new funding.",current).finding);
  assert.ok(check("Cash runway after the round closed is 18 months.",current).finding);
  assert.ok(check("本轮融资款已到账，现有现金足以支撑18个月。","现有现金足以支撑18个月。").finding);
  assert.ok(check("Under the base case, runway is 18 months.","Base case runway is 18 months.").finding);
  assert.ok(check("The substantial doubt about our ability to continue as a going concern has been resolved.",
    "The going-concern risk was resolved.").finding);
});

test("An approving reviewer cannot promote a conditional runway, and offline diligence asks for bank evidence",async()=>{
  const pool=fixture(dependent,warning);
  const request={mode:"ask",question:"How many months of runway are already funded?",locale:"en"};
  const config={provider:"openai",apiKey:"mock",independentReview:true};
  for(const [analysis,expected] of [[current,0],["Runway could reach 18 months if this round closes.",1]]){
    const result=await reviewProject(pool,[],request,config,async(_,input)=>{
      const p=JSON.parse(input);
      return JSON.stringify(p.findings ? {complete:true,checks:p.findings.map(({index})=>({index,verdict:"supported"}))}
        : {findings:[{kind:"answer",analysis,verify:"Request a bank statement.",sources:[{ref:"E1",whole:true}]}]});
    });
    assert.equal(result.findings.length,expected,JSON.stringify(result.issues));
    if(!expected)assert.ok(result.issues.some(i=>i.code==="forecast_as_actual"));
  }
  for(const [mode,locale,pattern] of [["thesis","en",/bank balances.*debt maturities/],["challenge","zh",/银行流水.*交割凭证/]]){
    const result=await reviewProject(pool,[],{mode,locale},{provider:"local"});
    const cash=result.diligence?.find(q=>q.topic==="cash");
    assert.match(cash?.question??"",pattern);
    assert.equal(cash.sources[0].quote,dependent);
  }
});
