import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import ExcelJS from "exceljs";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {routeEvidenceToDimension} from "../apps/gateway/src/modules/vc-screening/evidence-routing.ts";
import {VcClaimService} from "../apps/gateway/src/modules/vc-screening/claim-service.ts";

const actor="QA";
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),"pd-load-"));
  const server=await buildServer(dir);
  const db=new Database(join(dir,"vc-web.sqlite"));
  t.after(async()=>{db.close();await server.close();await rm(dir,{recursive:true,force:true});});
  async function api(path,payload,method=payload?"POST":"GET"){
    const result=await server.inject({url:"/v1/vc/"+path,method,payload,headers:{"x-proofdeck-client":"vc-web"}});
    assert.ok(result.statusCode<300,path+" "+result.statusCode+" "+result.body.slice(0,150));
    return result.body ? result.json() : null;
  }
  const {dealId}=await api("companies",{name:"River test",stage:"Seed",actor});
  const root="deals/"+dealId;
  const upload=(filename,data,materialId)=>api(root+"/materials",{
    filename,materialId,uploadedBy:actor,contentBase64:Buffer.from(data).toString("base64")
  });
  return {db,api,dealId,root,upload};
}

test("Identical import reuses only committed checks, and another connection invalidates counts",async t=>{
  const {db,api,dealId,root,upload}=await fixture(t);
  await upload("report.txt","FY2025 revenue USD 4 million.");
  const check=()=>api(root+"/claims/analyze",{actor});
  assert.equal((await check()).created,1);
  assert.equal((await upload("copy.txt","FY2025 revenue USD 4 million.")).duplicate,true);
  assert.equal((await check()).created,0);
  const audit=()=>JSON.parse(db.prepare("SELECT after_value FROM audit_events WHERE action='claims.extracted' AND deal_id=? ORDER BY rowid DESC LIMIT 1").pluck().get(dealId));
  assert.equal(audit().reused,true);
  db.exec("UPDATE evidence_items SET disabled_at=1234");
  assert.equal((await check()).claims,0);
  assert.ok(!audit().reused);
  const claims=new VcClaimService(db);
  assert.throws(()=>db.transaction(()=>{
    db.exec("UPDATE evidence_items SET disabled_at=NULL");
    assert.equal(claims.analyzeDeal(dealId,actor).claims,1);
    throw Error("abort test");
  })(),/abort test/);
  assert.equal(claims.analyzeDeal(dealId,actor).claims,0);
});

test("A changed spreadsheet with the previewed filename always uses the new bytes",async t=>{
  const {api,root,upload}=await fixture(t);
  async function bytes(marker){
    const book=new ExcelJS.Workbook();
    const sheet=book.addWorksheet("Audit");
    sheet.addRow(["Line","Value"]);
    sheet.addRow([marker,21]);
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  const a=await bytes("Unconfirmed draft"),b=await bytes("Final version");
  const filename="revised.xlsx";
  await api("imports/profile-preview",{filename,contentBase64:a.toString("base64")});
  assert.equal((await api(root+"/workspace")).evidence.length,0);
  assert.equal((await upload(filename,b)).processingStatus,"ready");
  const ws=await api(root+"/workspace");
  assert.ok(ws.evidence.some(e=>e.quotedText.includes("Final version")));
  assert.ok(ws.evidence.every(e=>!e.quotedText.includes("Unconfirmed draft")));
});

test("A streaming shortlist preserves tie order while allowing a stronger last passage",()=>{
  function* material(){
    for(let i=0;i<3200;i++)yield {id:"s"+i,materialTitle:"deck",quotedText:"revenue",claimDimensionKeys:[]};
    yield {id:"late",materialTitle:"deck",quotedText:"ARR revenue growth",claimDimensionKeys:["traction"]};
  }
  const ranked=routeEvidenceToDimension(material(),"traction",[]);
  assert.equal(ranked.length,24);
  assert.deepEqual(ranked.map(r=>r.item.id),["late",...Array.from({length:23},(_,i)=>"s"+i)]);
});

test("Large deals route late disclosures, withhold restricted text, and reuse all eight unchanged model inputs", async t=>{
  const {db,api,root,upload}=await fixture(t);
  const long=Array.from({length:2100},(_,i)=>"Installation appendix entry "+i+".").join("\n\n");
  const text=long+"\n\nFY2025 revenue USD 2,400,000. Growth was driven by 45 paying customers.";
  await upload("appendix.md",text);
  const hidden=await upload("other.md","PRIVATE-CONTENT: Our retention data and ARR USD 12m.");
  await api(root+"/claims/analyze",{actor});
  await api("materials/"+hidden.id+"/rights",{actor,rightsClass:"user_provided",storageAllowed:true,aiProcessingAllowed:false,reason:"Private source"},"PATCH");
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(new URL(url).hostname,"mock.invalid");
    const body=JSON.parse(init.body);
    assert.equal(body.model,"gpt-6.2-sol");
    const input=JSON.parse(body.messages[1].content);
    calls.push(input);
    const content=JSON.stringify({dimensionKey:input.dimensionKey,summary:"Checked",criticalRisks:[],
      criteria:input.criteria.map(({criterionKey})=>({criterionKey,score:null,confidence:null,assessment:"Unknown",
        evidenceIds:[],conflictingEvidenceIds:[],missingInformation:["Review required"],inference:false}))});
    return Response.json({model:body.model,usage:{prompt_tokens:12,completion_tokens:7},
      choices:[{finish_reason:"stop",message:{content}}]},{headers:{"x-request-id":"req_test_"+calls.length}});
  });
  await api("runtime-config",{provider:"openai",model:"gpt-6.2-sol",baseUrl:"https://mock.invalid/v1",apiKey:"test-only",pdfVisionMode:"off"},"PUT");
  async function screen(){
    const run=await api(root+"/screening-runs",{actor});
    for(let i=0;i<50;i++){
      await new Promise(resolve=>setImmediate(resolve));
      const state=await api("screening-runs/"+run.id);
      if(state.status==="completed")return state;
      if(state.status==="failed")assert.fail(state.errorSummary);
    }
    assert.fail("unfinished");
  }
  const first=await screen();
  assert.equal(first.usage.modelCalls,8);
  assert.equal(calls.length,8);
  assert.ok(calls.find(c=>c.dimensionKey==="traction").evidence.some(e=>e.quotedText.includes("2,400,000")));
  for(const input of calls){
    assert.ok(input.evidence.length<=24);
    assert.ok(!JSON.stringify(input).includes("PRIVATE-CONTENT"));
    assert.ok(!JSON.stringify(input).includes("Installation appendix"));
    assert.ok(input.claims.every(c=>c.evidenceIds.length && c.evidenceIds.every(id=>input.evidence.some(e=>e.id===id))));
  }
  // The transport prompt is identical for v2. Eligibility and exact module inputs must still match.
  db.prepare("UPDATE screening_module_runs SET prompt_version='step12-dimension-routing-v2' WHERE screening_run_id=?").run(first.id);
  assert.equal((await upload("copy.md",text)).duplicate,true);
  await api(root+"/claims/analyze",{actor});
  const repeat=await screen();
  assert.equal(repeat.usage.modelCalls,0);
  assert.ok(repeat.modules.every(m=>m.reused));
  assert.equal(calls.length,8);
  await upload("sales.md","ARR was USD 5 million. Subscription retention and renewal data.");
  await api(root+"/claims/analyze",{actor});
  const revised=await screen();
  assert.ok(revised.usage.modelCalls>0 && revised.usage.modelCalls<=8);
  assert.ok(calls.slice(8).some(c=>c.evidence.some(e=>e.materialTitle==="sales.md")));
});
async function cohortRun(t) {
  const {db,api,root,upload}=await fixture(t);
  await upload("usage.md","There are 61 paying accounts.");
  await api(root+"/claims/analyze",{actor});
  const change=()=>db.prepare("UPDATE evidence_items SET quoted_text=replace(quoted_text,'paying','trial') WHERE quoted_text LIKE '%61 paying accounts%'").run();
  const hooks={calls:0};
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(new URL(url).hostname,"mock.invalid");
    const body=JSON.parse(init.body),input=JSON.parse(body.messages[1].content);
    hooks.calls++;
    hooks.during?.(input);
    const item=input.evidence.find(e=>e.quotedText.includes("61 "));
    const content=JSON.stringify({dimensionKey:input.dimensionKey,summary:"Checked",criticalRisks:[],
      criteria:input.criteria.map(({criterionKey})=>({criterionKey,score:item?3:null,confidence:item?0.9:null,
        assessment:item?hooks.assertion??item.quotedText:"Unknown",evidenceIds:item?[item.id]:[],
        conflictingEvidenceIds:[],missingInformation:[],inference:false}))});
    return Response.json({model:body.model,usage:{prompt_tokens:12,completion_tokens:7},
      choices:[{finish_reason:"stop",message:{content}}]},{headers:{"x-request-id":"req_scope_"+hooks.calls}});
  });
  await api("runtime-config",{provider:"openai",model:"gpt-6.2-sol",baseUrl:"https://mock.invalid/v1",apiKey:"test-only",pdfVisionMode:"off"},"PUT");
  async function screen(){
    const {id}=await api(root+"/screening-runs",{actor});
    for(let i=0;i<60;i++){
      await new Promise(resolve=>setImmediate(resolve));
      const state=await api("screening-runs/"+id);
      if(["failed","completed"].includes(state.status))return state;
    }
    assert.fail("screening did not settle");
  }
  return {hooks,change,screen,db,view:async()=> (await api(root+"/workspace")).deal};
}

test("A changed cohort hides the former score and a conflicting new assessment never reaches scoring",async t=>{
  const {hooks,change,screen,db,view}=await cohortRun(t);
  const first=await screen();
  assert.equal(first.status,"completed");
  assert.equal((await view()).latestRunId,first.id);
  assert.ok((await view()).screeningScore!=null);
  assert.equal(change().changes,1);
  assert.equal((await view()).screeningScore,null);
  hooks.assertion="There are 61 paying accounts.";
  const next=await screen();
  assert.equal(next.status,"failed");
  assert.ok(next.modules.some(m=>m.errorCode==="vc_screening_business_mismatch"));
  assert.ok(next.modules.every(m=>m.attempt<=1));
  assert.equal((await view()).latestRunId,null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM screening_results WHERE screening_run_id=?").get(first.id).n,1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM screening_results WHERE screening_run_id=?").get(next.id).n,0);
  delete hooks.assertion;
  const corrected=await screen();
  assert.equal(corrected.status,"completed");
  assert.equal((await view()).latestRunId,corrected.id);
});

test("A historic cached contradiction is withheld without rebilling the cached answer",async t=>{
  const {hooks,screen,db,view}=await cohortRun(t);
  const first=await screen();
  assert.equal(first.status,"completed");
  const count=hooks.calls;
  const changed=db.prepare("UPDATE screening_module_runs SET output_json=replace(output_json,'paying accounts','trial accounts') WHERE screening_run_id=? AND output_json LIKE '%paying accounts%'").run(first.id);
  assert.ok(changed.changes);
  const next=await screen();
  assert.equal(next.status,"failed");
  assert.equal(hooks.calls,count);
  assert.equal((await view()).screeningScore,null);
  assert.equal((await view()).latestRunId,null);
});

test("An edit between sending a module and publishing a score invalidates the snapshot",async t=>{
  const {hooks,change,screen,view}=await cohortRun(t);
  hooks.during=input=>{
    if(input.evidence.some(e=>e.quotedText.includes("61 paying accounts"))){
      delete hooks.during;
      assert.equal(change().changes,1);
    }
  };
  const result=await screen();
  assert.equal(result.status,"failed");
  assert.ok(result.modules.some(m=>m.errorCode==="vc_screening_evidence_changed"));
  assert.equal((await view()).latestRunId,null);
});
