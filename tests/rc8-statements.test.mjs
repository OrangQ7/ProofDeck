import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {buildMarkdownMemo} from "../apps/vc-web/src/components/IcMemoModal.tsx";
import {statementClaims,calendarSpan} from "../apps/gateway/src/modules/vc-screening/statement-claims.ts";
import {extractAllClaimFields,reportedStep} from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import {cells,matchCell} from "./rc8-statement-cells.mjs";

const columns=["Condensed Consolidated Statements of Operations","(All amounts in thousands)",
  "Three months ended September 30,","2025 2026","RMB RMB US$"];
function read(lines){
  return statementClaims(lines.map((text,i)=>({ref:String(i),text,item:{id:"r"+i,sourceVersionId:"v",materialId:"m",
    materialTitle:"Results",locationType:"page",locationValue:"1",contentHash:"abc"}})));
}
test("A translated comparison retains the reporting amounts, a signed loss and all supporting headers",()=>{
  const rows=read([...columns,"Total revenues 600 780 110","Net loss (50) (12) (2)","Net income before taxes 900 990 120"]);
  assert.deepEqual(rows.get("5").map(x=>[x.amount,x.period,x.unit]),[[600000,"2025-09-3M","CNY"],[780000,"2026-09-3M","CNY"]]);
  assert.deepEqual(rows.get("6").map(x=>x.amount),[-50000,-12000]);
  assert.deepEqual(rows.get("7"),[]);
  assert.ok(["r1","r2","r3","r4"].every(h=>rows.get("6")[0].context.includes(h)));
  assert.equal(calendarSpan("FY2026-Q3"),"FY2026-Q3");
  assert.equal(calendarSpan("2026-Q3"),"2026-09-3M");
});
test("A missing scale, mismatched count, segment or conflicting unit never falls through to the first amount",()=>{
  const row="Total revenues 70,000 84,000 12,000";
  for(const header of [columns.filter((_,i)=>i!==1),columns.slice(0,-1),[...columns,"(in millions)"],
    ["Financial information by segment",...columns],columns.map(x=>x.replace("2025 2026","2026 2026"))]){
    assert.deepEqual(read([...header,row]).get(String(header.length)),[]);
  }
  assert.deepEqual(read([...columns,"Net loss — 0 —"]).get("5").map(c=>[c.amount+0,c.period]),[[0,"2026-09-3M"]]);
});
test("Wrapped related-party disclosure supports only the numeric cells after the note",()=>{
  const rows=read([...columns,"Net revenues (including revenue from a related party of nil, and RMB34,560",
    "for three months ended September 30, 2025 and 2026, respectively) 120,000 150,000 21,000"]);
  assert.deepEqual(rows.get("5"),[]);
  assert.deepEqual(rows.get("6").map(x=>x.amount),[120000000,150000000]);
  assert.ok(rows.get("6")[0].context.includes("r5"));
});
test("Bilingual bounds, deferred tax valuation allowances and pre-tax lines are not point observations",()=>{
  for(const text of ["Total revenues to be between RMB31.7 billion (US$4.7 billion) and RMB33.1 billion",
    "2026年第四季度营业收入介于317亿元至331亿元。","2026年营业收入为5亿至6亿元","2026年毛利率为42%至46%",
    "Valuation allowance (30,000)","Net income before income tax 169,665","Net loss from operations & before provision for income tax (71,839)"]){
    assert.deepEqual(extractAllClaimFields(text).filter(c=>c.normalizedValueNumeric!=null),[],text);
  }
  for(const [text,amount,period] of [["2026年第三季度营业收入人民币288.34亿元。",28834000000,"2026-Q3"],
    ["2026年前三季度营业收入26.09675亿元。",2609675000,"2026-YTD09"],["2026年归母净利润为-1,200万元",-12000000,"2026"],
    ["FY2025 revenue grew from $2m to $3m",3000000,"FY2025"]]){
    const c=extractAllClaimFields(text)[0];assert.equal(c.normalizedValueNumeric,amount,text);assert.equal(c.periodLabel,period);
  }
});
test("Rounded numbers retain precision, including negative summary amounts",()=>{
  assert.equal(reportedStep("Net loss (624.4) (1,705.3) (309.7) (50.4)% (81.8)%",-309700000),100000);
  assert.equal(reportedStep("Total revenues 27,364.7 25,666.9 28,834.4 5.4% 12.3%",28834400000),100000);
  assert.equal(reportedStep("Net loss was RMB309.7 million",-309700000),100000);
});
const files=process.env.PROOFDECK_PUBLIC_PDFS;
test("Reconcile 50 rendered statement cells, current memo and withdrawal across real PDFs", {skip:!files,timeout:180000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"pd-rc8-"));
  const app=await buildServer(dir);
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true,maxRetries:3})});
  const actor="Statement QA";
  const send=async(path,payload)=>{
    const r=await app.inject({url:"/v1/vc/"+path,method:payload?"POST":"GET",payload,headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(r.statusCode>=200&&r.statusCode<300,path+" "+r.statusCode+" "+r.body.slice(0,80));
    return r.body?r.json():null;
  };
  assert.equal(cells.length,50);
  for(const name of new Set(cells.map(x=>x.company))){
    const expected=cells.filter(x=>x.company===name);
    const {dealId}=await send("companies",{name,stage:"Unspecified",actor});
    const get=(path,body)=>send("deals/"+dealId+"/"+path,body);
    for(const filename of new Set(expected.map(x=>x.file))){
      const buf=await readFile(join(files,filename));
      const doc=await get("materials",{filename,uploadedBy:actor,contentBase64:buf.toString("base64")});
      assert.equal(doc.processingStatus,"ready");
    }
    await get("claims/analyze",{actor});
    const {claims}=await get("claim-intelligence");
    for(const x of expected){
      const hit=matchCell(claims,x);
      assert.ok(hit,JSON.stringify(x));
      assert.ok(hit.evidence.some(r=>r.relationship==="context"&&/in thousands/i.test(r.quotedText)));
      assert.ok(hit.evidence.some(r=>r.relationship==="context"&&/months ended/i.test(r.quotedText)));
    }
    const ws=await get("workspace");
    assert.deepEqual(ws.conflicts.filter(c=>c.status==="open"),[]);
    const valuation=await get("valuation");
    const memo=buildMarkdownMemo("zh",ws,null,valuation.output);
    const latest=expected.filter(x=>x.metric==="revenue"&&x.period.startsWith("2026")).sort((a,b)=>b.period.localeCompare(a.period))[0];
    const exact=latest.amount.toLocaleString("en-US")+" "+latest.unit;
    assert.ok(memo.includes(exact),name+" "+exact);
    assert.ok(ws.filingFacts.some(f=>f.amount===latest.amount&&f.period===latest.period));
    assert.ok(!claims.some(c=>c.normalizedValueNumeric!=null&&(/before income tax|to be between/i.test(c.claimText) ||
      Math.abs(c.normalizedValueNumeric)>1e11)));
    if(name==="Hesai"||name==="Li Auto"){
      assert.ok(!claims.some(c=>["net_income","revenue"].includes(c.metricKey)&&c.normalizedUnit==="USD"));
      assert.ok(!claims.some(c=>[90323000,135266000,31700000000].includes(c.normalizedValueNumeric)));
      assert.ok(!["verified","company_stated"].includes(valuation.arrBasis?.kind));
    }
    assert.equal((await get("claims/analyze",{actor})).created,0);
    if(name==="Li Auto"){
      const scale=matchCell(claims,latest).evidence.find(e=>e.relationship==="context"&&/in thousands/i.test(e.quotedText));
      await send("evidence/"+scale.id+"/disable",{actor,reason:"Withdrawal test"});
      const changed=await get("workspace");
      assert.ok(!changed.filingFacts.some(f=>f.amount===latest.amount));
      assert.ok(!buildMarkdownMemo("zh",changed,null,(await get("valuation")).output).includes(exact));
      assert.equal(matchCell((await get("claim-intelligence")).claims,latest),undefined);
    }
  }
});
