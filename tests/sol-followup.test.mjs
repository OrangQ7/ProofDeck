import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkAccess, evaluationStop, reserveOutput} from "../apps/gateway/eval/analyst-eval.ts";
import {remainingBudget} from "../apps/gateway/eval/sol-followup.ts";

test("Follow-up deducts historical spend in integer microdollars and rejects ambiguous amounts",()=>{
  assert.equal(remainingBudget("0.091670",32000),908330);
  assert.equal(remainingBudget(" 0.10 ",32000),900000);
  assert.equal(remainingBudget("0.345678",32000),654322);
  for (const amount of ["", "0", "1", "1.00", "0.091669", "bogus", "0.14e1", "-0.5", "0.1500009", "$0.2"]) {
    assert.throws(()=>remainingBudget(amount,32000),/No generation/);
  }
  assert.throws(()=>remainingBudget("0.10",NaN));
  assert.throws(()=>remainingBudget("0.10",50000));
});

test("No model requests, secret reflection or redirected access for failed preflights", async()=>{
  let calls=0;
  const request=async(url,opt)=>{
    assert.equal(url,"https://api.openai.com/v1/models");
    assert.equal(opt.method,"GET");
    assert.equal(opt.redirect,"error");
    ++calls;
    return Response.json({error:{message:"dummy-secret"}},{status:403});
  };
  await assert.rejects(checkAccess(" ",request),/missing/);
  assert.equal(calls,0);
  await assert.rejects(checkAccess("dummy-secret",request),e=>e.message.includes("403")&&!e.message.includes("dummy-secret"));
  assert.equal(calls,1);
  for(const [code,kind] of [["ENOTFOUND","DNS"],["EAI_AGAIN","DNS"],["ECONNRESET","connection"],
    ["ERR_TLS_CERT_ALTNAME_INVALID","TLS"],["UND_ERR_CONNECT_TIMEOUT","timeout"],["private-code","network"]]){
    await assert.rejects(checkAccess("dummy-secret",async()=>{throw new Error("dummy-secret",{cause:{code}})}),
      e=>e.message==="OpenAI model list unreachable ("+kind+"). No model request sent.");
  }
  await assert.rejects(checkAccess("test",async()=>Response.json({data:[{id:"gpt-6.2-astra"}]})),/Unavailable model/);
  assert.equal(await checkAccess("test",async()=>Response.json({data:[{id:"gpt-6.2-sol"}]})),"test");
});

test("Stop report separates API failures from unsent local budget blocks",()=>{
  for(const reason of ["http_429","http_401","dns_error","timeout","unexpected_model"]){
    assert.equal(evaluationStop(reason,"unresolved_receipt"),reason);
  }
  assert.equal(evaluationStop(null,"unresolved_receipt"),"unresolved_receipt");
  assert.equal(evaluationStop("provider_error","budget_exhausted"),"budget_exhausted");
  assert.equal(evaluationStop(null,null),null);
});

test("A second or concurrent start cannot overwrite the first result",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"pd-followup-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"sol-followup");
  const results=await Promise.allSettled([reserveOutput(path,true),reserveOutput(path,true)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  const status=join(path,"status.json");
  await writeFile(status,"original");
  await assert.rejects(reserveOutput(path,true),/repeat charge/);
  assert.equal(await readFile(status,"utf8"),"original");
});
