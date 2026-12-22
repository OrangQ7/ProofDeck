import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {prepareFinance} from "../apps/gateway/src/modules/vc-screening/financial-review.ts";
const data=readFileSync(new URL("./fixtures/financial-holdout.json",import.meta.url));
assert.equal(createHash("sha256").update(data).digest("hex"),"67ebf01959e8b3e1e7478f470a0c41dcdaf0113c958bd65c4ebcd054fc931264");
const {cases,exceptions}=JSON.parse(data);
function input({pages,company}){
  return passages(pages.flatMap((lines,i)=>lines.map((quotedText,j)=>({
    id:company+"-"+i+"-"+j,materialId:company,materialTitle:company+".pdf",sourceVersionId:"version-"+company,
    locationType:"page",locationValue:String(i+1),evidenceType:"founder_claim",quotedText,aiProcessingAllowed:true,
  }))));
}
for(const c of cases)test("Frozen financial columns: "+c.company,()=>{
 const report=prepareFinance(input(c));
 for(const f of c.facts){
   const rows=report.facts.filter(r=>r.label===f.label&&r.page===String(f.page));
   const msg=c.company+" "+f.label+" col "+f.column;
   assert.equal(rows.length,1,msg);
   const r=rows[0], ix=f.column-1, col=r.columns[ix];
   assert.deepEqual([r.values[ix],r.amounts[ix],col.period,col.currency,col.scale,col.currencyBasis],
      [f.value,f.amount,f.period,f.currency,f.scale,"explicit"],msg);
 }
});
for(const c of exceptions)test("Withhold an ambiguous table: "+c.reason,async()=>{
 const pool=input(c);
 const report=prepareFinance(pool);
 assert.equal(report.facts.length,0);assert.ok(report.reconciliationIssues.length>0);
 const result=await reviewProject(pool,[],{mode:"thesis"},{provider:"local"});
 assert.ok(result.reconciliationIssues.some(i=>i.sources.length));assert.equal(result.receipts.length,0);
});
test("Both model passes see the same signed bridge and source refs before publishing",async()=>{
 const pool=input(cases.find(c=>c.company.includes("Thistleharbor")));
 const calls=[];
 const out=await reviewProject(pool,[],{mode:"ask",question:"Compare GAAP and non-GAAP operating income"},
 {provider:"openai",apiKey:"test",independentReview:true},async(_,input)=>{
  const v=JSON.parse(input);calls.push(v);
  const r=v.excerpts.find(e=>e.text.startsWith("GAAP loss"));
  return JSON.stringify(v.findings?{checks:[{index:0,verdict:"supported"}],complete:true}:
    {findings:[{kind:"answer",analysis:"The GAAP operating result was a loss.",verify:"Check the cost ledger.",sources:[{ref:r.ref,whole:true}]}]});
 });
 assert.equal(calls.length,2);assert.equal(out.findings.length,1);assert.deepEqual(calls[0].financialEvidence,calls[1].financialEvidence);
 const eq=calls[0].financialEvidence.equations[0];
 assert.equal(eq.kind,"operating");assert.deepEqual(eq.sumInPrintedUnits,out.reconciliations[0].totalValues);
 assert.ok(eq.refs.every(ref=>calls[0].excerpts.some(p=>p.ref===ref)));
 assert.equal(eq.scope[0][0],"2026-01-01/2026-03-31");
});
test("An invalid independent review never releases a financial claim",async()=>{
 const pool=input({company:"Firm",pages:[["Revenue was $12 million."]]});
 for(const verdict of ["not-json","{}","timeout"]){
   let n=0;
   const out=await reviewProject(pool,[],{mode:"ask",question:"What was the revenue?"},{provider:"openai",apiKey:"test",independentReview:true},
     async()=>{ if(n++===0)return JSON.stringify({findings:[{kind:"answer",analysis:pool[0].text,verify:"Audit the sales.",sources:[{ref:"E1",whole:true}]}]});
       if(verdict==="timeout")throw Error("timeout");return verdict;});
   assert.equal(n,2);assert.equal(out.findings.length,0);assert.equal(out.reason,"review_failed");
 }
});
test("Net proceeds vs planned uses remain visible when a single column does not balance",async()=>{
 const pool=input({company:"Issuance",pages:[["Net proceeds $50 $500","Total use of net proceeds $50 $850"]]});
 const out=await reviewProject(pool,[],{mode:"ask",question:"募资用途能否核对？"},{provider:"local"});
 assert.equal(out.reconciliationIssues[0].kind,"proceeds");assert.equal(out.reconciliationIssues[0].sources.length,2);
 assert.equal(out.reconciliations.length,0);
});

test("Held rows stay searchable but cannot be presented as validated values",async()=>{
 const pool=input({company:"Damaged header",pages:[["(in millions)","Three Months Ended June 30,","2026 2025","Revenue 5,555 4,444"]]});
 const out=await reviewProject(pool,[],{mode:"ask",question:"What was the revenue?"},{provider:"openai",apiKey:"test",independentReview:true},
   async()=>JSON.stringify({findings:[{kind:"answer",analysis:"Revenue was 5,555.",verify:"Check currency.",sources:[{ref:"E4",whole:true}]}]}));
 assert.equal(out.findings.length,0);
 assert.ok(out.issues.some(i=>i.code==="financial_scope_unverified"));
 assert.ok(out.matches.some(s=>s.quote.includes("5,555")));
});
test("Only the exact row, its label and headings accompany a verified table citation",async()=>{
 const pool=input({company:"Period test",pages:[["(USD in thousands)","Three Months Ended December 31,","2026 2025","Revenue 12,300 10,500","Gross profit 5,600 4,200"]]});
 const out=await reviewProject(pool,[],{mode:"ask",question:"What was the revenue?"},{provider:"openai",apiKey:"test",independentReview:true},
   async(_,raw)=>{
    const q=JSON.parse(raw);
    if(q.findings)return JSON.stringify({checks:[{index:0,verdict:"supported"}],complete:true});
    return JSON.stringify({findings:[{kind:"answer",analysis:"Revenue was USD 12,300 thousand.",verify:"Check revenue.",sources:[{ref:"E4",whole:true}]}]});
   });
 assert.equal(out.findings.length,1,JSON.stringify(out.issues));
 const citations=out.findings[0].sources.map(s=>s.quote);
 assert.ok(citations.includes("2026 2025")&&citations.includes("(USD in thousands)"));
 assert.ok(!citations.some(s=>s.includes("5,600")));
});
test("Contradictory scales and currency labels never yield a normalized amount",()=>{
 for(const page of [
   ["(in millions, USD)","Three Months Ended June 30,","2025 2024","CNY CNY","Revenue 22 21"],
   ["(in millions)","(in thousands)","Three Months Ended June 30,","2025 2024","CNY CNY","Revenue 22 21"]
 ]){
   const report=prepareFinance(input({company:"Ambiguity",pages:[page]}));
   assert.equal(report.facts.length,0);assert.ok(report.reconciliationIssues.length);
 }
});
