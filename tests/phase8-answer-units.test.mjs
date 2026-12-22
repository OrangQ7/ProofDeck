import {test} from "node:test";
import assert from "node:assert/strict";
import {numericIssue} from "../apps/gateway/src/modules/vc-screening/analyst-checks.ts";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {validateRows} from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";

function verify(quote,analysis,verify="Check the ledger.",snippet=quote){
  const pool=passages([{id:"1",sourceVersionId:"v1",materialId:"file",materialTitle:"Release",locationType:"page",
    locationValue:"1",aiProcessingAllowed:true,quotedText:quote}]);
  return validateRows([{kind:"answer",analysis,verify,sources:[{ref:"E1",quote:snippet}]}],
    {mode:"ask",sent:new Map(pool.map(p=>[p.ref,p]))})[0];
}
test("A financial MM suffix survives review, including when a quote stops at the number",()=>{
  for(const source of ["Revenue £20 MM.","Revenue 20 MM GBP.","Revenue £20MM."]){
    assert.equal(verify(source,"Revenue GBP 20 million.").code,undefined,source);
    assert.equal(verify(source,"Revenue GBP 20.").code,"amount_mismatch",source);
    assert.equal(verify(source,"Verify the ledger.","Was revenue GBP 20?").code,"amount_mismatch",source);
  }
  assert.equal(verify("Pre-money valuation £20 MM.","Pre-money valuation £20.","Check the offer.","Pre-money valuation £20").code,"amount_mismatch");
  for(const quote of ["Revenue £20 mm.","Revenue £20 mM.","Revenue 20 MM.","Revenue £20 MM USD."]){
    for(const analysis of ["Revenue £20 million.","Revenue £20."])assert.equal(numericIssue(analysis,[quote]),"amount_mismatch",quote);
  }
  assert.equal(numericIssue("The optical sensor measures 20 mm.",["The optical sensor measures 20 mm."]),null);
  assert.equal(numericIssue("Revenue USD 20 million.",["Revenue USD 20."]),"amount_mismatch");
});
test("A verbatim quote cannot turn invoice, deferred, pipeline or signed amounts into current revenue",()=>{
  for(const [source,wrong,right] of [
    ["Invoiced revenue USD 4.8m, recognized revenue USD 1.2m.","Revenue USD 4.8m.","Revenue USD 1.2m."],
    ["Deferred revenue USD 4.8m, reported revenue USD 1.2m.","Revenue USD 4.8m.","Revenue USD 1.2m."],
    ["Contracted ARR USD 4.8m, current ARR USD 1.2m.","ARR USD 4.8m.","ARR USD 1.2m."],
    ["Pipeline ARR USD 4.8m, current ARR USD 1.2m.","ARR USD 4.8m.","ARR USD 1.2m."],
    ["开票收入480万元，已确认收入120万元。","收入为480万元。","收入为120万元。"],
    ["合同总收入480万元，已确认收入120万元。","收入为480万元。","收入为120万元。"],
    ["递延收入480万元，已确认收入120万元。","收入为480万元。","收入为120万元。"],
  ]){
    assert.equal(verify(source,wrong).code,"metric_mismatch",source);
    assert.equal(verify(source,right).code,undefined,source);
    assert.equal(verify(source,source).code,undefined,source);
  }
});

test("The amount retains trailing restrictions without changing the next working figure",()=>{
  for(const [source,wrong,right] of [
    ["ARR USD 4.8m contracted but not yet live, current ARR USD 1.2m.","ARR USD 4.8m.","ARR USD 1.2m."],
    ["MRR USD 4.8m, not yet activated, current MRR USD 1.2m.","MRR USD 4.8m.","MRR USD 1.2m."],
    ["ARR 480万元，尚未生效，当前 ARR 120万元。","ARR 480万元。","ARR 120万元。"],
    ["已签约未生效 ARR 480万元，当前 ARR 120万元。","ARR 480万元。","ARR 120万元。"],
    ["Revenue USD 4.8m (invoiced), recognized revenue USD 1.2m.","Revenue USD 4.8m.","Revenue USD 1.2m."],
    ["收入480万元（已开票），实际收入120万元。","收入480万元。","收入120万元。"],
  ]){
    assert.equal(verify(source,wrong).code,"metric_mismatch",source);
    assert.equal(verify(source,right).code,undefined,source);
    assert.equal(verify(source,source).code,undefined,source);
  }
  assert.equal(verify("ARR USD 1.2m excluding contracts not yet live.","ARR USD 1.2m.").code,undefined);
  assert.equal(verify("ARR USD 4.8m, not yet live.","ARR USD 4.8m.","Check activity.","ARR USD 4.8m").code,"metric_mismatch");
});
