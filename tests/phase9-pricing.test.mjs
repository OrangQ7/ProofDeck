import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {passages, transaction} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {extractQuotedTransaction, originalTransaction} from "../apps/gateway/src/modules/vc-screening/transaction-terms.ts";
import {transactionGrounded} from "../apps/vc-web/src/transaction-display.ts";
import {buildMarkdownMemo} from "../apps/vc-web/src/components/IcMemoModal.tsx";

const source=(quotedText,i)=>({id:"e"+i,materialId:"m"+i,sourceVersionId:"v"+i,locationType:"paragraph",
  materialTitle:"Terms",locationValue:"1",quotedText,aiProcessingAllowed:true});
const actor="Pricing test";

test("A round cannot borrow a price, a cheque or a raise from another stage",()=>{
  for(const terms of [
    ["Seed round size £4M.","Series A pre-money £20M."],
    ["Seed round size £4M. Series A pre-money £20M."],
    ["Seed round size £4M","Series A round; pre-money £20M."],
    ["本轮种子轮融资 GBP 400 万。A轮投前估值 GBP 2000 万。"]
  ]){
    const docs=terms.map(source);
    const model=extractQuotedTransaction(docs,"GBP","Seed");
    assert.equal(model.askingPreMoney,undefined,terms.join("/"));
    assert.equal(model.roundRaiseAmount?.amount,4);
    assert.equal(originalTransaction(docs,{stage:"Seed",companyName:"Test"}).pre,undefined);
    assert.equal(transaction(passages(docs)).status,"missing_or_inconsistent_terms");
  }
  const both=["Seed round size £4M at £20M pre-money.","Series A round size £10M at £40M pre-money."].map(source);
  for(const [stage,price,raise] of [["Seed",20,4],["Series A",40,10]]){
    const model=extractQuotedTransaction(both,"GBP",stage), original=originalTransaction(both,{stage,companyName:"Test"});
    assert.equal(model.askingPreMoney.amount,price);
    assert.equal(model.roundRaiseAmount.amount,raise);
    assert.equal(original.pre.amount,price*1e6);
    assert.equal(original.round.amount,raise*1e6);
  }
});

test("Round history and explicit exclusions do not override a usable same-price equity disclosure",()=>{
  const deal="We are raising £4M at £20M pre-money. Fund cheque £2M.";
  for(const clause of ["We previously closed a £1M pre-seed round.","Previous round included £1M secondary.",
    "This round includes no secondary.","Post-money £24M."]){
    const docs=[clause,deal].map(source);
    assert.equal(extractQuotedTransaction(docs,"GBP","Seed").roundRaiseAmount?.amount,4);
    assert.equal(transaction(passages(docs)).entryPct,8.33);
  }
  for(const clause of ["Post-money £25M.","Raising USD 4M.","The round includes £1M of secondary shares.","本轮包含100万老股。"]){
    const docs=[deal,clause].map(source);
    assert.equal(extractQuotedTransaction(docs,"GBP","Seed").roundRaiseAmount,undefined,clause);
    assert.equal(transaction(passages(docs)).status,"missing_or_inconsistent_terms",clause);
  }
});

test("A mismatched disclosure cannot produce a grounded exit stake or IC claim after a model edit",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"pd-rounds-"));
  const server=await buildServer(dir,true);
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:3});});
  async function request(path,payload,method=payload?"POST":"GET"){
    const r=await server.inject({method,url:"/v1/vc/"+path,payload,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(r.statusCode<300,path+" "+r.statusCode+" "+r.body.slice(0,100));
    return r.json();
  }
  const {dealId}=await request("companies",{name:"Seed Test",stage:"Seed",actor,requestedCheckSize:2_000_000});
  const call=(path,...args)=>request("deals/"+dealId+"/"+path,...args);
  async function upload(filename,text){
    await call("materials",{filename,uploadedBy:actor,contentBase64:Buffer.from(text).toString("base64")});
    await call("claims/analyze",{actor});
  }
  await upload("terms.md","Seed round size £4M at £20M pre-money.\n\nARR £1.2M.");
  await upload("next.md","Series A round size £10M at £40M pre-money.");
  const val=await call("valuation");
  assert.ok(transactionGrounded(val.output));
  assert.equal(val.output.reverseAsk.ownershipAtAskPct,8.33);
  const saved=await call("valuation",{...val.input,currentArr:null,expectedVersion:val.version,
    vcm:{...val.input.vcm,expectedFutureDilution:0.5}},"PUT");
  assert.equal(saved.output.reverseAsk.dilutedOwnershipAtExitPct,4.17);
  const wf=await call("waterfall");
  assert.equal(wf.output.newInvestorFinalExitPct,4.17);
  const local=await call("waterfall",{...wf.input,expectedVersion:wf.version,dilutionMode:"local",
    futureRounds:[{name:"Next round",dilutionPct:0.2}]},"PUT");
  assert.equal(local.scenario.baselineExitOwnershipPct,4.17);
  assert.equal(local.output.newInvestorFinalExitPct,6.67);
  await upload("revision.md","Seed post-money £25M.");
  const snapshot=await call("memo-snapshot");
  assert.equal(snapshot.valuation.output.currentArr,null);
  assert.equal(transactionGrounded(snapshot.valuation.output),false);
  assert.ok(snapshot.waterfall.scenario.assumedFields.includes("roundRaiseAmount"));
  const report=buildMarkdownMemo("en",snapshot.workspace,null,snapshot.valuation.output,snapshot.diagnostics);
  assert.doesNotMatch(report,/Fund entry ownership|Post-money GBP 24M|ARR GBP 1\.2M/);
});
