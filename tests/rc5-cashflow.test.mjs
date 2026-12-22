import {test} from "node:test";
import assert from "node:assert/strict";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {validateRows} from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import {businessIssue} from "../apps/gateway/src/modules/vc-screening/business-facts.ts";
import {numericIssue} from "../apps/gateway/src/modules/vc-screening/analyst-checks.ts";

const net="Net loss was RMB309.7 million (US$46.2 million) in the third quarter of 2026.";
const cash="Free cash flow5 was RMB2.0 billion (US$292.6 million) in the third quarter of 2026.";
function validate(analysis,verify="核对现金流量表与附注。"){
  const pool=passages([net,cash].map((quotedText,i)=>({id:"b"+i,materialId:"issuer",sourceVersionId:"v1",
    locationType:"page",locationValue:"2",materialTitle:"Results.pdf",quotedText,blockIndex:i,aiProcessingAllowed:true})));
  const sent=new Map(pool.map(p=>[p.ref,p]));
  return validateRows([{kind:"answer",analysis,verify,sources:pool.map(p=>({ref:p.ref,whole:true}))}],
    {pool,sent,mode:"ask"})[0].code;
}

test("Reported losses have the same sign across author, verifier and business validation",()=>{
  for(const text of ["净利润为负 RMB309.7 million","净亏损为人民币309.7百万元","净亏损 RMB309.7 million",
    "净利润为 -RMB309.7 million","Net income was negative RMB309.7 million","Net loss was RMB309.7 million"]){
    assert.equal(businessIssue(text,[net]),null,text);
    assert.equal(validate(text+"，自由现金流为正 RMB2.0 billion。"),undefined,text);
    assert.equal(validate("自由现金流为 RMB2.0 billion。",text),undefined,text);
  }
  for(const bad of ["净利润为正 RMB309.7 million","净亏损为 USD309.7 million","净亏损 RMB309.7 billion",
    "净利润为负 RMB2.0 billion","自由现金流为负 RMB2.0 billion","净利润为正 US$46.2 million"]){
    assert.ok(validate(bad),bad);
    assert.ok(validate("自由现金流为 RMB2.0 billion。",bad),bad);
  }
  assert.equal(businessIssue("Net income was RMB309.7 million",[net]),"amount_mismatch");
});

test("An explicitly positive explanatory amount is not an accounting loss",()=>{
  for(const good of ["自由现金流为正（RMB2.0 billion）","自由现金流为正（人民币2.0十亿元）",
    "Free cash flow was positive (RMB2.0 billion)"]){
    assert.equal(validate("净亏损 RMB309.7 million；"+good+"。"),undefined,good);
  }
  for(const bad of ["自由现金流为（RMB2.0 billion）","自由现金流为正（-RMB2.0 billion）",
    "自由现金流为正（RMB2.0 million）","自由现金流为正（USD2.0 billion）"]){
    assert.ok(validate(bad),bad);
  }
  assert.equal(numericIssue("Free cash flow was USD 5 million.",["Free cash flow was (USD 5 million)."]),"amount_mismatch");
  assert.equal(numericIssue("自由现金流为正（人民币5百万元）。",["Free cash flow was negative RMB5 million."]),"amount_mismatch");
});

test("Cash flows in a parallel sentence are checked against their own labelled values",()=>{
  const refs=["Operating cash flow was RMB3.2 billion.","Free cash flow was RMB2.0 billion."];
  for(const good of ["经营现金流和自由现金流分别为 RMB3.2 billion 和 RMB2.0 billion。",
    "自由现金流与经营活动产生的现金流量净额分别为 2.0 十亿元、3.2 十亿元。",
    "Operating cash flow and free cash flow were RMB3.2 billion and RMB2.0 billion, respectively."]){
    assert.equal(numericIssue(good,refs),null,good);
    const reverse=good.replace("3.2","X").replace("2.0","3.2").replace("X","2.0");
    assert.equal(numericIssue(reverse,refs),"metric_mismatch",reverse);
  }
  assert.equal(numericIssue("经营活动产生的现金流量净额为 RMB2.0 billion。",refs),"metric_mismatch");
  assert.equal(numericIssue("经营现金流和自由现金流分别为人民币3.2十亿元和2.0百万元。",refs),"amount_mismatch");
});
