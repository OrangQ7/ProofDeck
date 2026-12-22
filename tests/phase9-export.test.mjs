import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {buildMarkdownMemo} from "../apps/vc-web/src/components/IcMemoModal.tsx";

async function example(t) {
  const dir=await mkdtemp(join(tmpdir(),"pd-export-"));
  const server=await buildServer(dir);
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:3});});
  const actor="QA";
  async function api(path,payload,method=payload?"POST":"GET",err){
    const r=await server.inject({url:"/v1/vc/"+path,payload,method,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    if(err){assert.equal(r.statusCode,422);assert.equal(r.json().error,err);return;}
    assert.ok(r.statusCode<300,r.statusCode+" "+r.body.slice(0,150));
    return r.body?r.json():null;
  }
  const {dealId}=await api("companies",{name:"Brook Analytics",stage:"Seed",actor});
  const deal=(path,...args)=>api("deals/"+dealId+"/"+path,...args);
  const upload=async (filename,text,materialId)=>{
    const r=await deal("materials",{filename,materialId,uploadedBy:actor,contentBase64:Buffer.from(text).toString("base64")});
    await deal("claims/analyze",{actor});
    return (await deal("workspace")).evidence.find(e=>e.materialId===r.id&&!e.disabledAt);
  };
  const deck=await upload("Deck.md","September 2026 ARR GBP 1,350,000.");
  const finance=await upload("Finance.md","September 2026 ARR GBP 932,500.");
  await deal("dd-requests/sync",{});
  await deal("dd-risks/import",{});
  const dd=await deal("dd-workflow");
  const ask=dd.requests.find(r=>r.source==="conflict");
  const risk=dd.risks.find(r=>r.sourceKey?.includes(ask.itemKey.slice("conflict:".length)));
  const path="dd-risks/"+risk.id;
  const patch=(id,err)=>api("dd-requests/"+ask.id,{status:"verified",materialId:id},"PATCH",err);
  const rights=(mat,aiProcessingAllowed,storageAllowed)=>api("materials/"+mat+"/rights",{actor,
    rightsClass:"user_provided",aiProcessingAllowed,storageAllowed,reason:"Agreement changed."},"PATCH");
  const snapshot=async()=>{
    const {workspace,workflow,valuation,diagnostics,draft,decision}=await deal("memo-snapshot");
    const memo=locale=>buildMarkdownMemo(locale,workspace,null,valuation.output,diagnostics,workflow,null,draft,decision);
    return {workflow,memo};
  };
  return {api,actor,deal,deck,finance,upload,patch,rights,path,ask,snapshot};
}

for(const [mode,ai,storage] of [["processing",false,true],["storage",true,false]])test("A revoked "+mode+" right cannot clear the risk gate through an earlier verification",async t=>{
  const {api,upload,patch,rights,path,ask,snapshot}=await example(t);
  const support=await upload("Signed.md","Signed contracts and cancellations.");
  await api(path+"/mitigations",{type:"dd_action",description:"Verify register.",drlItemId:ask.id});
  await api(path,{residualLikelihood:1,residualImpact:1},"PATCH");
  await patch(support.materialId);
  assert.equal((await snapshot()).workflow.riskGate.gate,"clear");
  await rights(support.materialId,ai,storage);
  const {workflow,memo}=await snapshot();
  assert.equal(workflow.riskGate.gate,"blocked");
  assert.equal(workflow.requests.find(r=>r.id===ask.id).status,"received");
  assert.equal(workflow.materials.find(m=>m.id===support.materialId).canVerify,false);
  assert.match(memo("en"),/Blocked/);
  await patch(support.materialId,"vc_dd_material_not_verifiable");
  await rights(support.materialId,true,true);
  assert.equal((await snapshot()).workflow.riskGate.gate,"clear");
});

test("An exclusion needs current, permitted support even after a conflict has been dismissed",async t=>{
  const {actor,api,deal,upload,rights,path,ask,snapshot}=await example(t);
  const support=await upload("Account policies.md","Different account scope.");
  await api("conflicts/"+ask.itemKey.slice("conflict:".length)+"/dismiss",{actor,reason:"Different scopes."});
  await deal("risk-reviewer",{reviewer:"Reviewer",assignedBy:actor,reason:"Second review."},"PUT");
  const exclude=(err)=>api(path+"/reviews",{reviewer:"Reviewer",action:"exclude",reason:"Checked scope.",evidenceIds:[support.id]},"POST",err);
  await exclude();
  assert.equal((await snapshot()).workflow.riskGate.gate,"clear");
  await rights(support.materialId,true,false);
  const {workflow,memo}=await snapshot();
  assert.equal(workflow.riskGate.gate,"blocked");
  assert.equal(workflow.risks.find(r=>path.endsWith(r.id)).reviewHistory.length,1);
  assert.doesNotMatch(memo("en"),/Historical false positive excluded/);
  await exclude("vc_dd_risk_review_evidence_invalid");
});

test("A replaced comparison cannot remain in the exported analyst finding even if its primary citation survives",async t=>{
  const {actor,deal,upload,deck,finance,ask,snapshot}=await example(t);
  await deal("judgment-notes",{author:actor,subjectKey:ask.itemKey,finding:"Deck includes canceled contracts. Reconcile GBP 932,500 against subscriptions.",
    status:"in_progress",evidenceIds:[deck.id],priceImpact:"revisit_price",icImpact:"defer_ic",drlItemId:ask.id});
  assert.match((await snapshot()).memo("en"),/932,500/);
  await upload("Finance.md","September 2026 ARR GBP 813,400.",finance.materialId);
  const {workflow,memo}=await snapshot();
  assert.match(workflow.judgment.find(j=>j.key===ask.itemKey).history[0].finding,/932,500/);
  for(const locale of ["en","zh"])assert.doesNotMatch(memo(locale),/932,500/);
});
