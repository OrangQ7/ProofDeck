import {test} from "node:test";
import assert from "node:assert/strict";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {validateRows} from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import {financeForModel, prepareFinance} from "../apps/gateway/src/modules/vc-screening/financial-review.ts";

const two=[
  "Financial Highlights for the Third Quarter of 2026",
  "(in RMB millions, except for per ordinary share data and percentage)",
  "Q3 2026 Q3 2025 % Change",
  "Net revenues 1,068.3 795.4 34.3%",
  "Gross margin 41.0% 42.1% /",
  "Non-GAAP3 income from operations 100.8 108.9 (7.4)%",
  "Net income 80.8 256.2 (68.5)%",
  "Non-GAAP net income 119.0 287.7 (58.6)%",
  "Net income per ordinary share – basic4 0.06 0.23 (73.9)%",
  "The company also reported cash generated in September.",
  "Net income 68.1 58.4 16.6%",
];
const three=[
  "Key Financial Results","(in millions, except for percentages and per ADS data)",
  "For the Three Months Ended % Change6","September","30,","2025","June 30,","2026",
  "September","30,","2026 YoY QoQ","RMB RMB RMB",
  "Vehicle margin 15.5% 9.4% 15.3% (0.2)pts 5.9pts",
  "Total revenues 27,364.7 25,666.9 28,834.4 5.4% 12.3%",
  "Operating margin (4.3)% (9.0)% (2.4)% 1.9pts 6.6pts",
  "Net loss (624.4) (1,705.3) (309.7) (50.4)% (81.8)%",
  "Net cash (used in)/provided by operating","activities (7,395.6) 15.0 3,229.2 N/A 21,392.2%",
  "Free cash flow (non-GAAP) (8,912.2) (1,300.8) 1,961.9 N/A N/A",
];
function fixture(lines) {
  const pool=passages(lines.map((quotedText,i)=>({
    id:"row-"+i,materialId:"report",sourceVersionId:"edition",materialTitle:"Highlights.pdf",
    locationType:"page",locationValue:"3",quotedText,blockIndex:i,aiProcessingAllowed:true,
  })));
  const book=prepareFinance(pool);
  const check=(refs,analysis,verify="Check the quarterly disclosure.",sent=book.byRef)=>{
    const sources=refs.map(ref=>({ref,whole:true}));
    return validateRows([{kind:"answer",analysis,verify,sources}],{
      mode:"ask",financialRows:book.facts,heldRefs:book.heldRefs,sent,
    })[0];
  };
  return {book,check};
}

test("Only monetary cells in a quarterly comparison inherit its currency and scale",()=>{
  const {book,check}=fixture(two);
  assert.equal(book.facts.length,5);
  const [revenue,margin,ops,net,adjusted]=book.facts;
  assert.deepEqual(net.columns.map(c=>[c.period,c.currency,c.scale]),[
    ["2026-07-01/2026-09-30","CNY",1e6],["2025-07-01/2025-09-30","CNY",1e6],
  ]);
  assert.deepEqual(revenue.amounts,[1068300000,795400000]);
  assert.deepEqual(net.values,[80.8,256.2]);
  assert.equal(net.changePercent,-68.5);
  const sequential=fixture(two.with(2,"Q3 2026 Q2 2026 % Change")).book.facts[3];
  assert.equal(sequential.changePercent,undefined);
  assert.equal(sequential.quarterChangePercent,-68.5);
  assert.equal(net.basis,"GAAP");
  assert.ok(check(["E7"],"Net income fell by 68.5%.").finding);
  assert.equal(check(["E7"],"Net income grew by 68.5%.").code,"amount_mismatch");
  assert.equal(check(["E4"],"Net revenues decreased by 34.3%.").code,"amount_mismatch");
  assert.equal(ops.basis,"non-GAAP");
  assert.equal(adjusted.basis,"non-GAAP");
  assert.equal(margin.marginValues,true);
  assert.deepEqual(margin.amounts,[null,null]);
  assert.deepEqual(check(["E3","E7"],"Q3 2026 net income was RMB 80.8 million.").finding.sources.map(s=>s.ref).sort(),["E1","E2","E3","E7"]);
  assert.equal(check(["E3","E7"],"Q3 2026 net income was RMB 256.2 million.").code,"period_mismatch");
  assert.equal(check(["E3","E7"],"2026年第三季度净利润为人民币256.2百万元。").code,"period_mismatch");
  assert.equal(check(["E4"],"Revenue was USD 1,068.3 million.").code,"amount_mismatch");
  assert.equal(check(["E4"],"Check reported revenue.","Was revenue RMB 1,068.3 billion?").code,"amount_mismatch");
  assert.equal(check(["E8"],"GAAP net income was RMB 119.0 million.").code,"metric_mismatch");
  assert.ok(check(["E8"],"Non-GAAP net income was RMB 119.0 million.").finding);
});

test("A fragmented date header keeps the printed order, quarter lengths, signs and scales",()=>{
  const {book,check}=fixture(three);
  const [vehicle,revenue,margin,loss,operating,cash]=book.facts;
  assert.deepEqual(revenue.columns.map(c=>c.period),["2025-07-01/2025-09-30","2026-04-01/2026-06-30","2026-07-01/2026-09-30"]);
  assert.deepEqual(revenue.amounts,[27364700000,25666900000,28834400000]);
  assert.deepEqual([revenue.changePercent,revenue.quarterChangePercent],[5.4,12.3]);
  assert.deepEqual([vehicle.changePoints,vehicle.quarterChangePoints],[-0.2,5.9]);
  assert.deepEqual(margin.values,[-4.3,-9,-2.4]);
  assert.ok(check(["E13"],"Vehicle margin was 15.3% in the third quarter.").finding);
  assert.equal(check(["E13"],"Gross margin was 15.3%.").code,"metric_mismatch");
  assert.equal(check(["E13"],"Vehicle margin was 15.3% in the second quarter.").code,"period_mismatch");
  assert.deepEqual(loss.amounts,[-624400000,-1705300000,-309700000]);
  assert.equal(operating.quarterChangePercent,21392.2);
  assert.equal(operating.changePercent,undefined);
  assert.deepEqual(operating.refs,["E17","E18"]);
  assert.equal(cash.basis,"non-GAAP");
  assert.equal(cash.changePercent,undefined);
  assert.equal(check(["E14"],"Revenue was RMB 28,834.4 million.").finding.sources.length,13);
  assert.equal(check(["E14"],"Revenue was USD 28,834.4 million.").code,"amount_mismatch");
  assert.equal(check(["E14"],"Revenue was RMB 28,834.4 billion.").code,"amount_mismatch");
  assert.equal(check(["E14"],"Revenue was RMB 25,666.9 million in the third quarter.").code,"period_mismatch");
});

test("Missing scale, duplicate periods and currency or amount column mismatches are withheld",()=>{
  for(const [lines,index,replacement,ref] of [
    [two,1,"(in RMB)","E7"],
    [two,1,"(in millions)","E7"],
    [two,2,"Q3 2026 Q3 2026 % Change","E7"],
    [two,2,"Q3 2026 Q1 2025 % Change","E7"],
    [two,6,"Net income 80.8 (68.5)%","E7"],
    [two,6,"Net income US$80.8 256.2 (68.5)%","E7"],
    [three,11,"RMB RMB USD","E14"],
    [three,10,"2026 QoQ YoY","E14"],
  ]) {
    const {book,check}=fixture(lines.with(index,replacement));
    assert.ok(book.reconciliationIssues.length,replacement);
    assert.equal(book.facts.some(f=>f.refs.includes(ref)),false,replacement);
    assert.ok(book.heldRefs.has(ref),replacement);
    assert.equal(check([ref],"Check the amount of 80.8.").code,"financial_scope_unverified",replacement);
  }
});

test("The model receives all table headings, including later wrapped labels and section changes sharing a scope",()=>{
  const selection={reconciliations:[],reconciliationIssues:[]};
  for(const [lines,refs,needed] of [
    [three,["E14","E18"],["E1","E12","E17"]],
    [["Consolidated results (USD in thousands)","Three months ended September 30, 2026","Cost of revenue:",
      "Expenses 611","Other income:","Interest income 445"],["E4","E6"],["E1","E2","E3","E5"]],
  ]){
    const {book}=fixture(lines);
    const sent=new Map(refs.map(ref=>[ref,book.byRef.get(ref)]));
    const metadata=financeForModel(book,selection,sent);
    assert.equal(metadata.scopes.length,1);
    assert.ok(needed.every(ref=>sent.has(ref)),[...sent.keys()].join(","));
    const full=new Map(sent);
    for(let i=full.size;i<210;i++)full.set("other-"+i,{});
    full.delete(needed.at(-1));
    full.set("extra",{});
    financeForModel(book,selection,full);
    assert.equal(full.size,210);
    assert.equal(full.has(needed.at(-1)),false);
  }
});
