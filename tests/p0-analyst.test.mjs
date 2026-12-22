import {test} from "node:test";
import {channel} from "node:diagnostics_channel";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {measure,checkAccess} from "../apps/gateway/eval/analyst-eval.ts";
const model="gpt-6.2-sol", sentence="Revenue was $12 million.";
const evidence=[{id:"e",materialId:"m",materialTitle:"Report",sourceVersionId:"v",locationType:"page",locationValue:"3",evidenceType:"founder_claim",quotedText:sentence,aiProcessingAllowed:true}];
const ask={mode:"ask",question:"What was the revenue?",locale:"en"};
const config={provider:"openai",model:"obsolete",baseUrl:"https://mock.invalid/v1",apiKey:"fake-test"};
const finding={kind:"answer",analysis:sentence,verify:"Check the ledger.",sources:[{ref:"E1",whole:true}]};
const reply=(content,identity=model,id="req_1")=>Response.json({model:identity,usage:{prompt_tokens:20,completion_tokens:10},choices:[{finish_reason:"stop",message:{content:JSON.stringify(content)}}]},{headers:{"x-request-id":id}});
test("Access check fails explicitly when only other models are listed",async()=>{
 await assert.rejects(checkAccess("mock",async()=>Response.json({data:[{id:"other"}]})),/Unavailable model: gpt-6.2-sol/);
});
for (const [label,factory,reason] of [
 ["not authorized",()=>Response.json({error:{code:"invalid_api_key"}},{status:401}),"auth_error"],
 ["model unavailable",()=>Response.json({error:{code:"model_not_found"}},{status:404}),"model_unavailable"],
 ["absent identity",()=>Response.json({choices:[]}),"model_mismatch"],
 ["another model",()=>reply({findings:[finding]},"unexpected"),"model_mismatch"],
 ["invalid snapshot",()=>reply({findings:[finding]},model+"-2026-02-31"),"model_mismatch"]
])test("Analyst rejects "+label+" and never switches model",async t=>{
 const spy=t.mock.method(globalThis,"fetch",async(url,opt)=>{assert.equal(JSON.parse(opt.body).model,model);return factory()});
 const out=await reviewProject(passages(evidence),[],ask,config);
 assert.equal(out.reason,reason);assert.equal(out.findings.length,0);assert.equal(spy.mock.callCount(),1);
 assert.equal(out.receipts.length,1);assert.equal(out.traces[0].model,model);assert.ok(!JSON.stringify(out).includes(config.apiKey));
});
test("A different reviewer cannot certify a good first answer",async t=>{
 let n=0;t.mock.method(globalThis,"fetch",async()=>++n===1?reply({findings:[finding]}):reply({checks:[{index:0,verdict:"supported"}],complete:true},"another"));
 const result=await reviewProject(passages(evidence),[],ask,{...config,independentReview:true});
 assert.equal(n,2);assert.equal(result.reason,"model_mismatch");assert.deepEqual(result.findings,[]);
});
test("Live scoring needs unique request IDs, token records and a second review",async t=>{
 const events=[], log=channel("proofdeck.analyst.attempt"), collect=x=>events.push(x);
 log.subscribe(collect);t.after(()=>log.unsubscribe(collect));
 let n=0;t.mock.method(globalThis,"fetch",async()=>++n===1?reply({findings:[finding]}):reply({checks:[{index:0,verdict:"supported"}],complete:true},model+"-2026-12-01","req_2"));
 const result=await reviewProject(passages(evidence),[],ask,{...config,independentReview:true});
 assert.equal(measure(result,evidence,true).valid,true);
 assert.deepEqual(events.map(e=>[e.phase,e.event]),[["initial","started"],["initial","finished"],["review","started"],["review","finished"]]);
 assert.equal(events[3].receipt.requestId,"req_2");assert.ok(events[1].ms>=0);
 assert.ok(!JSON.stringify(events).includes(config.apiKey)&&!JSON.stringify(events).includes(sentence));
 for(const patch of [{requestId:null},{requestId:"req_1"},{outputTokens:null}]){
 const r=measure({...result,receipts:[result.receipts[0],{...result.receipts[1],...patch}]},evidence,true);
 assert.equal(r.valid,false); assert.equal(r.stop,"incomplete_receipt");
 }
});
test("Workspace mode, consent revision, local fallback label and immutable Sol pin",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"proofdeck-analyst-smoke-"));
 const app=await buildServer(dir);
 t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true})});
 const spy=t.mock.method(globalThis,"fetch",async()=>Response.json({error:{code:"model_not_found"}},{status:404}));
 const send=async(url,payload,method="POST",status=200,withClient=true)=>{
 const r=await app.inject({url,payload,method,headers:withClient?{"x-proofdeck-client":"vc-web"}:{}});
 assert.equal(r.statusCode,status,r.body.slice(0,150));assert.ok(!r.body.includes(config.apiKey));return r.json()};
 const {dealId}=await send("/v1/vc/companies",{name:"Fictional Test",stage:"Seed",actor:"test"},"POST",201);
 const base="/v1/vc/deals/"+dealId,path=base+"/analysis",cfg="/v1/vc/runtime-config";
 await send(base+"/materials",{filename:"test.txt",contentBase64:Buffer.from(sentence).toString("base64"),uploadedBy:"test"},"POST",201);
 await send(path,ask,"POST",403,false);
 const local=await send(path,ask);assert.equal(local.reason,"offline");assert.equal(spy.mock.callCount(),0);
 const active=await send(cfg,config,"PUT");assert.equal(active.model,model);
 await send(path,{...ask,revision:"stale"},"POST",409);assert.equal(spy.mock.callCount(),0);
 const out=await send(path,{...ask,revision:active.revision});assert.equal(out.reason,"model_unavailable");
 assert.equal(spy.mock.callCount(),1);assert.deepEqual(out.findings,[]);
 const paused=await send(cfg,{action:"pause",revision:active.revision},"PUT");assert.equal(paused.provider,"local");
 await send(path,{...ask,revision:active.revision},"POST",409);assert.equal(spy.mock.callCount(),1);
});
