import { test } from "node:test";
import assert from "node:assert/strict";
import { businessIssue, operatingFacts } from "../apps/gateway/src/modules/vc-screening/business-facts.ts";
import { validateOutput } from "../apps/gateway/src/modules/vc-screening/screening-agent-service.ts";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {AnalystResponse} from "../apps/vc-web/src/components/AnalystResponse.tsx";

test("Status, currency, magnitude and subject must be supported together",()=>{
  const quotes=["Signed contracts totaled GBP 4 million.","Cash collected was USD 4 thousand."];
  assert.equal(businessIssue("Cash collected was GBP 4 million.",quotes),"amount_mismatch");
  assert.equal(businessIssue("Cash collected was USD 4 million.",quotes),"amount_mismatch");
  assert.equal(businessIssue("已签约合同为 GBP 4 million，回款 USD 4 thousand。",quotes),null);
  assert.equal(businessIssue("MRR 为 USD 51,000。",["ARR was USD 51,000.","MRR was USD 8,000."]),"metric_mismatch");
  assert.equal(businessIssue("本轮融资为 USD 9 million。",["上一轮融资 USD 9 million。"]),"period_mismatch");
  assert.equal(businessIssue("Revenue was USD 2 million.",["Revenue in May was USD 2 million."]),null);
});

test("Two cohorts retain their numbers across reordering and changes in language",()=>{
  for(const n of [17,113,408,927]){
    for(const q of ["There are "+n+" trial accounts and 8 paying accounts.",
                    "付费账户为8个，试用账户为"+n+"个。",
                    "试用账户为"+n+"个，其中付费账户为8个。"]){
      assert.equal(businessIssue(n+" paying accounts.",[q]),"metric_mismatch");
      assert.equal(businessIssue("付费账户为8个。",[q]),null);
      assert.equal(businessIssue("There were "+n+" trial accounts.",[q]),null);
    }
  }
});

test("A conversion cannot be invented by removing the number. A request for evidence remains open.",()=>{
  for(const [source,claim,check] of [
    ["There are 11 pilot accounts.","这些用户已转为付费。","请确认是否已经付费。"],
    ["公司签了意向书，交割待定。","The round has closed.","Has the round closed?"],
    ["The contracts were signed.","客户已全额回款。","核对是否已收到货款。"],
    ["Sales opportunities remain in the pipeline.","已签下采购订单。","Check whether we received purchase orders."]
  ]){
    assert.equal(businessIssue(claim,[source]),"unconfirmed_as_fact");
    assert.equal(businessIssue(check,[source]),null);
    assert.equal(businessIssue(claim,[source,claim]),null);
  }
  assert.equal(businessIssue("已签下采购订单。是否能按期交付？",["目前仍在销售管线。"]),"unconfirmed_as_fact");
});

test("Footnotes, growth modifiers, endpoint directions and negatives stay local",()=>{
  assert.equal(operatingFacts("Free cash flow7 was RMB3.7 billion.")[0].amount,"3.7");
  assert.equal(businessIssue("自由现金流为负，达到人民币3.7十亿。",["Free cash flow7 was RMB3.7 billion."]),"amount_mismatch");
  assert.equal(businessIssue("Revenue fell from $14 million to $21 million.",[]),"amount_mismatch");
  assert.equal(businessIssue("Revenue increased from $14 million to $21 million.",[]),null);
  assert.equal(businessIssue("ARR grew 41%.",["Net new ARR totaled $14 million, up 41%."]),"metric_mismatch");
  assert.equal(businessIssue("ARR grew 41%.",["Ending ARR was $14 million, up 41%."]),null);
});

test("Summary, risk, request for documents and scored rationale cannot promote an unsigned amount",()=>{
  const input={dimensionKey:"traction",criteria:[{criterionKey:"sales"}],evidence:[
    {id:"p",quotedText:"Sales pipeline was USD 9 million."},
    {id:"a",quotedText:"Confirmed orders were USD 9 million.",publicLead:true}
  ]};
  const valid={dimensionKey:"traction",summary:"Status reviewed.",criticalRisks:[],criteria:[{
    criterionKey:"sales",assessment:"Sales pipeline totaled USD 9 million.",score:2,confidence:0.8,
    inference:false,evidenceIds:["p","a"],conflictingEvidenceIds:[],missingInformation:["Check signed orders."]}]};
  assert.equal(validateOutput(valid,input).criteria[0].score,2);
  const bad="Confirmed orders were USD 9 million.";
  for(const edit of [v=>v.summary=bad,v=>v.criticalRisks.push(bad),v=>v.criteria[0].assessment=bad,
                    v=>v.criteria[0].missingInformation.push(bad),v=>v.criteria[0].assessment="Cash collected was USD 5 million."]){
    const v=structuredClone(valid);
    edit(v);
    assert.throws(()=>validateOutput(v,input),{code:"vc_screening_business_mismatch"});
  }
});

test("The answer panel explains partial and withheld business mismatches in both languages",t=>{
  const old=globalThis.React;globalThis.React=React;
  t.after(()=>{if(old)globalThis.React=old;else delete globalThis.React});
  for(const zh of [true,false])for(const partial of [true,false]){
    const output=renderToStaticMarkup(React.createElement(AnalystResponse,{
      zh,eligible:new Map(),onEvidence(){},result:{engine:"openai",reason:"invalid_response",partial,
        findings:[],matches:[],tools:[],files:1,total:1,reviewed:0,terms:null,conflicts:0,
        issues:[{round:1,index:0,code:"metric_mismatch"}]}}));
    assert.match(output,zh?/业务状态不符/:/business status/);
  }
});
