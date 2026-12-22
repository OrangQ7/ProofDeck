import {test} from "node:test";
import assert from "node:assert/strict";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { bindFiscalPeriods } from "../apps/gateway/src/modules/vc-screening/analyst-fiscal.ts";
import { prepareFinance } from "../apps/gateway/src/modules/vc-screening/financial-review.ts";

const fixture=lines=>passages(lines.map((quotedText,i)=>({
  id:"line-"+i,materialId:"company",materialTitle:"Results.pdf",sourceVersionId:"current",
  quotedText,blockIndex:i,locationType:"page",locationValue:"1",aiProcessingAllowed:true
})));
function inspect(pool,ref,quote){
  const book=prepareFinance(pool);
  return (analysis,verify="Check the actual financial statement.")=>
    validateRows([{kind:"answer",analysis,verify,sources:[{ref,quote}]}],
      {mode:"ask",sent:book.byRef,financialRows:book.facts,heldRefs:book.heldRefs})[0];
}

test("Clipping a monetary translation or a PDF footnote cannot change its sign, scope or period",()=>{
  const pool=fixture([
    "Total revenues were RMB28.8 billion (US$4.3 billion) in the third quarter of 2026.",
    "Vehicle margin2 was 15.3% in the third quarter of 2026, compared with 15.5% in the third quarter of 2025.",
    "Free cash flow5 was RMB2.0 billion (US$292.6 million) in the third quarter of 2026.",
    "Net loss was RMB309.7 million (US$46.2 million) in the third quarter of 2026.",
  ]);
  for(const [ref,quote,good,bad] of [
    ["E1","US$4.3 billion","Revenue was USD 4.3 billion.","Net loss was USD 4.3 billion."],
    ["E2","15.3% in the third quarter","Vehicle margin was 15.3%.","Gross margin was 15.3%."],
    ["E2","15.5% in the third quarter","整车毛利率为15.5%。","整体毛利率为15.5%。"],
    ["E3","RMB2.0 billion","Free cash flow was RMB2.0 billion.","Operating cash flow was RMB2.0 billion."],
    ["E4","US$46.2 million","Net loss was USD 46.2 million.","Net income was USD 46.2 million."],
  ]){
    const check=inspect(pool,ref,quote);
    assert.ok(check(good).finding,good);
    assert.ok(check(bad).code,bad);
    assert.ok(check("Check the ledger.",bad).code,bad);
  }
  const check=inspect(pool,"E1","US$4.3 billion");
  assert.equal(check("Revenue was USD 4.3 billion in the first quarter.").code,"period_mismatch");
  assert.equal(check("Revenue was RMB28.8 billion.").code,"unsupported_number");
});

test("A fiscal quarter is attached only to its own edition, reported date and comparative column",()=>{
  const pool=fixture(["Results for the third quarter fiscal year 2027, ended October 31, 2026.",
    "Revenue 293,608 244,353 844,020"]);
  const row=()=>({refs:["E2"],headingRefs:[],columns:["2026-08-01/2026-10-31",
    "2025-08-01/2025-10-31","2026-02-01/2026-10-31"].map(period=>({period}))});
  const current=row();
  bindFiscalPeriods(pool,[current]);
  assert.deepEqual(current.headingRefs,["E1"]);
  assert.deepEqual(current.columns.map(c=>[c.fiscalYear,c.fiscalQuarter]),
    [["2027",3],["2026",3],[undefined,undefined]]);
  for(const change of [{sourceVersionId:"older"},{materialId:"other"},{storageAllowed:false},
    {aiProcessingAllowed:false},{disabledAt:"yesterday"},{publicLead:true}]){
    const copy=structuredClone(pool), other=row();
    Object.assign(copy[0].item,change);
    bindFiscalPeriods(copy,[other]);
    assert.deepEqual(other,row());
  }
  const conflicting=[...pool,{...pool[0],ref:"E3",text:pool[0].text.replace("third","second")}];
  const uncertain=row();
  bindFiscalPeriods(conflicting,[uncertain]);
  assert.deepEqual(uncertain,row());
});

test("A change in points is distinct from a level, its sign and its comparison window",()=>{
  const lines=["Financial Highlights for the Third Quarter of 2026",
    "(in RMB millions, except for per ordinary share data and percentage)",
    "Q3 2026 Q3 2025 % Change","Gross margin 15.3% 15.5% (0.2)pts"];
  const check=inspect(fixture(lines),"E4",lines[3]);
  assert.ok(check("Gross margin fell 0.2 percentage points year-over-year.").finding);
  assert.equal(check("Gross margin rose 0.2 percentage points year-over-year.").code,"amount_mismatch");
  assert.equal(check("Gross margin fell 0.2 percentage points quarter-over-quarter.").code,"period_mismatch");
  assert.ok(check("Gross margin was 0.2%.").code);
});
