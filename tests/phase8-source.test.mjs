import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";
import { loadMemoSnapshot } from "../apps/vc-web/src/memo-snapshot.ts";

const actor="Finance QA";
const withdrawn=/900K|900,000|90万|900000|withdrawn bank/i;
const replacement=/850K|850,000|85万|850000/;
async function fixture(t, prepare=true) {
  const dir=await mkdtemp(join(tmpdir(),"pd8-export-"));
  const app=await buildServer(dir);
  const db=new Database(join(dir,"vc-web.sqlite"),{readonly:true});
  t.after(async()=>{db.close();await app.close();await rm(dir,{recursive:true,force:true,maxRetries:3});});
  const request=async(url,payload,method=payload?"POST":"GET")=>{
    const r=await app.inject({method,url,payload,headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(r.statusCode<300,url+" "+r.statusCode+" "+r.body.slice(0,120));
    return r.body?r.json():null;
  };
  const {dealId}=await request("/v1/vc/companies",{name:"Example Tide Analytics",stage:"Seed",actor});
  const call=(path,...args)=>request("/v1/vc/deals/"+dealId+"/"+path,...args);
  const add=async(filename,amount,materialId)=>{
    await call("materials",{filename,materialId,uploadedBy:actor,
      contentBase64:Buffer.from("November 2026 ARR GBP "+amount+".").toString("base64")});
    await call("claims/analyze",{actor});
  };
  await add("pitch.md","1,200,000");
  await add("finance.md","900,000");
  const original=(await call("workspace")).evidence.find(e=>e.materialTitle==="finance.md");
  const sync=()=>call("dd-requests/sync",{});
  if(prepare) {
    await sync();
    await call("dd-risks/import",{});
  }
  const change=(action,fields={})=>request("/v1/vc/evidence/"+original.id+"/"+action,{actor,reason:"Finance correction",...fields});
  const rights=(aiProcessingAllowed,storageAllowed)=>request("/v1/vc/materials/"+original.materialId+"/rights",{
    actor,reason:"Permission update",rightsClass:"user_provided",aiProcessingAllowed,storageAllowed},"PATCH");
  const view=async()=>{
    const snapshot=await loadMemoSnapshot(dealId,{memoSnapshot:()=>call("memo-snapshot")});
    const {workspace,workflow:dd,valuation,diagnostics,draft,decision}=snapshot;
    const memo=(locale,workflow=dd)=>buildMarkdownMemo(locale,workspace,null,valuation.output,diagnostics,workflow,null,draft,decision);
    const founder=await Promise.all(["en","zh"].map(async locale=>(await call("dd-workflow/founder-request?locale="+locale)).text));
    return {dd,memo,founder};
  };
  const stored=id=>db.prepare("SELECT * FROM vc_dd_requests WHERE id=?").get(id);
  return {call,request,add,original,sync,change,rights,view,stored};
}

function held({dd,memo,founder},prior){
  for(const locale of ["en","zh"]){
    assert.doesNotMatch(memo(locale),withdrawn);
    if(prior)assert.doesNotMatch(memo(locale,prior),withdrawn);
  }
  for(const text of founder)assert.doesNotMatch(text,withdrawn);
  for(const risk of dd.risks)assert.doesNotMatch(risk.title+" "+risk.observation,withdrawn);
  for(const item of dd.requests)assert.doesNotMatch(item.titleZh+" "+item.titleEn,withdrawn);
  assert.equal(dd.riskGate.gate,"blocked");
}

for(const mode of ["disable","revise","ai","storage"])test("Live IC and founder requests drop unavailable figures before and after sync: "+mode,async t=>{
  const {view,sync,change,rights,add}=await fixture(t);
  const prior=await view();
  assert.match(prior.memo("en"),withdrawn);
  assert.match(prior.founder[0],withdrawn);
  if(mode==="disable")await change("disable");
  else if(mode==="revise")await change("revise",{quotedText:"November 2026 ARR GBP 850,000."});
  else await rights(mode!=="ai",mode!=="storage");
  held(await view(),prior.dd);
  await sync();
  held(await view(),prior.dd);
  if(mode==="ai"||mode==="storage"){
    await rights(true,true);
    const restored=await view();
    assert.match(restored.memo("en"),withdrawn);
    assert.match(restored.founder[0],withdrawn);
  }else if(mode==="disable"){
    await add("finance-corrected.md","850,000");
    await sync();
    const updated=await view();
    held(updated);
    assert.match(updated.memo("en"),replacement);
    assert.match(updated.founder[0],replacement);
  }else{
    // A rewritten excerpt is not the original text of the document.
    assert.doesNotMatch((await view()).founder[0],replacement);
  }
});

test("A replacement document updates the publication view while sent titles, notes and manual records survive",async t=>{
  const {original,view,request,call,stored,add,sync}=await fixture(t);
  const item=(await view()).dd.requests.find(r=>r.source==="conflict");
  await request("/v1/vc/dd-requests/"+item.id,{status:"requested",note:"Internal note only"},"PATCH");
  await call("dd-requests",{line:"financial",priority:"P1",title:"Check support contract"});
  await call("judgment-notes",{author:actor,subjectKey:item.itemKey,finding:"Withdrawn bank schedule supports GBP 900,000",
    status:"verified",verifiedValue:"GBP 900,000",evidenceIds:[original.id],priceImpact:"revisit_price",
    icImpact:"defer_ic",drlItemId:item.id});
  const before=stored(item.id);
  await add("finance.md","850,000",original.materialId);
  await sync();
  const current=await view();
  held(current);
  assert.match(current.memo("en"),replacement);
  assert.match(current.memo("en"),/Check support contract/);
  assert.doesNotMatch(current.founder[0],/Internal note/);
  assert.match(current.founder[0],replacement);
  assert.deepEqual(stored(item.id),before);
  assert.match(before.title_en,withdrawn);
  assert.equal(current.dd.requests.find(r=>r.id===item.id).status,"requested");
  assert.ok(current.dd.judgment.some(s=>s.history.some(h=>withdrawn.test(h.finding))));
});

test("Restricted material cannot seed a new request or appear as a numerical gate reason",async t=>{
  const {view,rights,sync}=await fixture(t,false);
  await rights(false,true);
  await sync();
  const current=await view();
  held(current);
  assert.ok(!current.dd.requests.some(r=>r.source==="conflict"));
  assert.doesNotMatch(JSON.stringify(current.dd.unregisteredConflicts),withdrawn);
  await rights(true,true);
  await sync();
  assert.match((await view()).founder[0],withdrawn);
});
