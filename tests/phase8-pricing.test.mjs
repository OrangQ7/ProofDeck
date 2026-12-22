import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractQuotedTransaction, originalTransaction } from "../apps/gateway/src/modules/vc-screening/transaction-terms.ts";
import { passages, transaction } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { arrLine, valuationGrounding } from "../apps/vc-web/src/transaction-display.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const actor="Pricing QA";
async function setup(t, deck="We are raising £4M at £20M pre-money.\n\nARR £1,200,000.") {
  const dir=await mkdtemp(join(tmpdir(),"pd-pricing-"));
  const server=await buildServer(dir,true);
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true});});
  const request=async(path,payload,method=payload?"POST":"GET",status)=>{
    const result=await server.inject({url:"/v1/vc/"+path,method,payload,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(status?result.statusCode===status:result.statusCode<300,
      path+" "+result.statusCode+" "+result.body.slice(0,180));
    return result.statusCode===204 ? undefined : result.json();
  };
  const {dealId}=await request("companies",{name:"Newcross Analytics",stage:"Seed",actor,requestedCheckSize:2_000_000});
  const call=(path,...args)=>request("deals/"+dealId+"/"+path,...args);
  const upload=async (text,filename)=>{
    await call("materials",{filename,uploadedBy:actor,contentBase64:Buffer.from(text).toString("base64")});
    await call("claims/analyze",{actor});
  };
  await upload(deck,"deck.md");
  const save=async(path,{input,version},changes,status)=>{
    assert.match(version,/^[a-f0-9]{64}$/);
    const response=await call(path,{...input,...changes,expectedVersion:version},"PUT",status);
    if(status===409)assert.equal(response.error,"vc_"+path+"_stale");
    else if(!status){
      assert.deepEqual(response,await call(path),"A saved snapshot must match an immediate reread");
      assert.ok(!Object.hasOwn(response.input,"expectedVersion"));
    }
    return response;
  };
  return {request,call,upload,save};
}

test("Stale valuation edits cannot restore old economics, source labels or memo amounts",async t=>{
  const {call,save}=await setup(t);
  const original=await call("valuation"),wf=await call("waterfall");
  const fresh=await save("valuation",original,{askingPreMoney:30,roundRaiseAmount:6,investmentAmount:1});
  await save("valuation",original,{vcm:{...original.input.vcm,expectedFutureDilution:0.5}},409);
  await save("waterfall",wf,{holdingYears:6},409);
  assert.deepEqual(await call("valuation"),fresh);
  const snapshot=await call("memo-snapshot");
  assert.equal(snapshot.valuation.version,fresh.version);
  assert.equal(snapshot.valuation.output.reverseAsk.ownershipAtAskPct,2.78);
  assert.equal(snapshot.waterfall.output.newInvestorFinalExitPct,1.72);
  const text=buildMarkdownMemo("en",snapshot.workspace,null,snapshot.valuation.output,snapshot.diagnostics);
  assert.match(text,/Pre-money GBP 30M.*Total raise GBP 6M.*Fund cheque GBP 1M.*Post-money GBP 36M.*2\.78%/);
  assert.doesNotMatch(text,/Fund entry ownership 8\.33%/);
  const next=await save("valuation",fresh,{vcm:{...fresh.input.vcm,expectedFutureDilution:0.5}});
  assert.equal(next.output.reverseAsk.dilutedOwnershipAtExitPct,1.39);
});

test("Concurrent waterfall edits cannot reset preference or change an independent valuation revision",async t=>{
  const {call,save}=await setup(t);
  const val=await call("valuation"),wf=await call("waterfall");
  const fresh=await save("waterfall",wf,{liquidationMultiple:2,termsStatus:"entered"});
  await save("waterfall",wf,{holdingYears:6},409);
  assert.deepEqual(await call("waterfall"),fresh);
  assert.equal(fresh.input.liquidationMultiple,2);
  assert.equal((await call("valuation")).version,val.version);
  const merged=await save("waterfall",fresh,{holdingYears:6});
  assert.equal(merged.input.liquidationMultiple,2);
  assert.equal(merged.input.holdingYears,6);
});

test("An updated cheque, a withdrawn source or a different deal invalidates open drafts",async t=>{
  const {call,request,save}=await setup(t);
  const before=await call("valuation");
  for(const amount of [1_000_000,2_000_000])
    await call("check-size",{requestedCheckSize:amount,reason:"Reviewed the proposed cheque",actor},"PATCH");
  await save("valuation",before,{askingPreMoney:13},409);
  const current=await call("valuation"),wf=await call("waterfall");
  assert.equal(current.input.investmentAmount,2);
  const other=await request("companies",{name:"Separate firm",stage:"Seed",actor,requestedCheckSize:2_000_000});
  const err=await request("deals/"+other.dealId+"/valuation",{...current.input,expectedVersion:current.version},"PUT",409);
  assert.equal(err.error,"vc_valuation_stale");
  const id=current.input.transactionSources.askingPreMoney.evidenceId;
  await request("evidence/"+id+"/disable",{actor,reason:"The issuer withdrew the quoted transaction."});
  await save("valuation",current,{scenarioDiscountRate:0.2},409);
  await save("waterfall",wf,{liquidationMultiple:2},409);
  assert.equal((await call("valuation")).input.transactionSources.askingPreMoney.kind,"assumption");
});

test("An explicitly cleared ARR stays clear across reload, memo export and subsequent pricing changes",async t=>{
  const {call,save}=await setup(t);
  const initial=await call("valuation");
  assert.equal(initial.input.currentArr,1.2);
  const current=await save("valuation",initial,{currentArr:null});
  const next=await save("valuation",current,{askingPreMoney:23});
  const memo=await call("memo-snapshot");
  for(const {input,output} of [current,next,memo.valuation]){
    assert.equal(input.currentArr,null);
    assert.equal(input.comps.metricValue,null);
    assert.equal(output.currentArr,null);
    assert.equal(output.comps.enterpriseValueMid,null);
    assert.equal(output.arrBasis.kind,"analyst_cleared");
    assert.equal(valuationGrounding(output,false).arr,false);
    assert.match(arrLine(output,false),/analyst cleared/i);
    assert.match(arrLine(output,true),/已清空/);
  }
  assert.ok(memo.workspace.evidence.some(e=>e.quotedText.includes("£1,200,000")));
  const report=buildMarkdownMemo("en",memo.workspace,null,memo.valuation.output,memo.diagnostics);
  assert.match(report,/analyst cleared/i);
  assert.doesNotMatch(report,/ARR GBP 1\.2M/);
  const typed=await save("valuation",next,{currentArr:1.5});
  assert.equal(typed.output.currentArr,1.5);
  assert.equal(typed.input.comps.metricValue,1.5);
  assert.equal(typed.output.arrBasis.kind,"analyst");
});

test("Clearing the model never overrides a live conflict or revives a hidden forecast",async t=>{
  const {request,call,save,upload}=await setup(t);
  const first=await call("valuation");
  const forecast=await save("valuation",first,{comps:{...first.input.comps,metricBasis:"forward",multipleBasis:"forward",forecastEntered:true,metricValue:2}});
  const cleared=await save("valuation",forecast,{currentArr:null});
  assert.equal(cleared.input.comps.forecastEntered,false);
  await upload("ARR £3,000,000.","inconsistent.md");
  const blocked=await call("valuation");
  assert.equal(blocked.input.arrBasis.kind,"unverified_conflict");
  assert.equal((await save("valuation",blocked,{currentArr:3},400)).error,"vc_valuation_reconcile_required");
  await save("valuation",blocked,{askingPreMoney:25});
  const bad=(await call("workspace")).evidence.find(e=>e.quotedText.includes("£3,000,000"));
  await request("evidence/"+bad.id+"/disable",{actor,reason:"Remove the inconsistent source."});
  const after=await call("valuation");
  assert.equal(after.input.currentArr,null);
  assert.equal(after.input.arrBasis.kind,"analyst_cleared");
  assert.equal(after.input.comps.metricValue,null);
  assert.equal(after.input.comps.forecastEntered,false);
});

test("The model, ownership tool and original source agree on explicit MM and Chinese scales",()=>{
  const terms=(quotedText,currency)=>{
    const source=[{id:"source",materialId:"m",materialTitle:"Terms",sourceVersionId:"v",locationType:"paragraph",
      locationValue:"1",evidenceType:"founder_claim",aiProcessingAllowed:true,quotedText}];
    const original=originalTransaction(source,{companyName:"Newcross Analytics",stage:"Seed"});
    const amounts=extractQuotedTransaction(source,currency);
    const result=transaction(passages(source));
    return {original,amounts,result};
  };
  for(const [text,cur,pre,round] of [
    ["We are raising £4 MM at £20 MM pre-money.","GBP",20,4],
    ["Pre-money: $20MM, round size: $4MM.","USD",20,4],
    ["Pre-money: 20 MM GBP, round size: 4 MM GBP.","GBP",20,4],
    ["投前估值人民币 2 千万，本轮融资人民币 680 千元。","CNY",20,0.68],
    ["投前估值人民币 1 十亿，本轮融资人民币 1 亿。","CNY",1000,100],
  ]){
    const {original,amounts,result}=terms(text,cur);
    assert.equal(amounts.askingPreMoney?.amount,pre,text);
    assert.equal(amounts.roundRaiseAmount?.amount,round,text);
    assert.equal(original.pre.amount,pre*1e6);
    assert.equal(original.round.amount,round*1e6);
    assert.equal(result.preMoney,pre*1e6);
    assert.equal(result.round,round*1e6);
    assert.equal(result.postMoney,pre*1e6+round*1e6);
  }
  for(const token of ["20 MM","£20 mm","£20mm","£20 mM","£20 MM USD","£20 MM to £22 MM"]){
    const {original,amounts,result}=terms("Pre-money: "+token+". Round size: £4 MM.","GBP");
    assert.equal(amounts.askingPreMoney,undefined,token);
    assert.equal(original.pre,undefined,token);
    assert.equal(result.status,"missing_or_inconsistent_terms",token);
  }
});

test("Uppercase MM survives actual intake, term modeling, waterfall and IC export",async t=>{
  const {call}=await setup(t,"Our pre-money valuation is £20 MM. We are raising £4 MM. Our fund cheque is £2 MM.");
  const memo=await call("memo-snapshot");
  assert.equal(memo.workspace.originalTransaction.pre.amount,20_000_000);
  assert.equal(memo.workspace.originalTransaction.round.amount,4_000_000);
  assert.equal(memo.valuation.output.askingPostMoney,24);
  assert.equal(memo.valuation.output.reverseAsk.ownershipAtAskPct,8.33);
  assert.equal(memo.waterfall.output.newInvestorFinalExitPct,5.17);
  const answer=await call("analysis",{mode:"ask",locale:"en",question:"Pre-money valuation and ownership?"});
  assert.equal(answer.terms.postMoney,24_000_000);
  assert.equal(answer.terms.entryPct,8.33);
  const report=buildMarkdownMemo("en",memo.workspace,null,memo.valuation.output,memo.diagnostics);
  assert.match(report,/Pre-money GBP 20M.*Total raise GBP 4M.*Fund cheque GBP 2M.*Post-money GBP 24M.*8\.33%/);
});

test("Changes to material permissions invalidate both open pricing forms",async t=>{
  const {call,save,request}=await setup(t);
  const {materialId}=(await call("workspace")).evidence[0];
  for(const [aiProcessingAllowed,storageAllowed] of [[false,true],[false,false]]){
    const prior=await call("valuation"),waterfall=await call("waterfall");
    await request("materials/"+materialId+"/rights",{
      actor,reason:"Permission update",rightsClass:"user_provided",aiProcessingAllowed,storageAllowed
    },"PATCH");
    await save("valuation",prior,{askingPreMoney:30},409);
    await save("waterfall",waterfall,{holdingYears:6},409);
  }
});
