import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { FilesService } from "../apps/gateway/src/modules/files/service.ts";
import { vcApi } from "../apps/vc-web/src/api.ts";
import { importMaterials, importMessage, incompleteImport } from "../apps/vc-web/src/material-import.ts";

const stale = { code: "stale_config", status: 409 };
const seed = { name: "Oak Labs", actor: "QA", stage: "Seed", sector: "SaaS" };
const draft = { instruction: "Propose a product score adjustment", locale: "en" };
const file = () => new File(["Private OH disclosures. FY2025 revenue GBP 2 million."], "deck.md");
async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(),"proofdeck-mode-"));
  const app = await buildServer(folder);
  t.after(async () => { await app.close(); await rm(folder, {recursive:true,force:true}); });
  const sends = [], requests = [];
  let waitForReply;
  t.mock.method(globalThis,"fetch",async (url,init) => {
    if (url.startsWith("/v1/vc/")) {
      requests.push([url, init.body ? JSON.parse(init.body) : null]);
      const r = await app.inject({url,method:init.method ?? "GET",payload:init.body,headers:init.headers});
      return new Response(r.body,{status:r.statusCode});
    }
    assert.match(url,/^https:\/\/fixture\.invalid\//);
    const payload = JSON.parse(init.body);
    sends.push(payload.model);
    if (waitForReply) await waitForReply();
    return Response.json({ model: "gpt-6.2-sol", choices: [{finish_reason:"stop",message:{
      content: JSON.stringify({reply:"Mock proposal",proposals:[]})
    }}] });
  });
  const original = await vcApi.runtimeConfig();
  const {dealId} = await vcApi.createCompany({...seed,revision:original.revision});
  return {dealId, revision:original.revision, sends, requests,
    switchToAI:()=>vcApi.saveRuntimeConfig({revision:original.revision,provider:"openai",
      apiKey:"mock-only",baseUrl:"https://fixture.invalid/v1",pdfVisionMode:"off"}),
    delay: fn => { waitForReply=fn; }};
}

test("An offline preview cannot silently become a paid import or a single screening in another tab",async t=>{
  const {dealId, revision, sends, switchToAI} = await setup(t);
  await vcApi.previewProfile(file(),revision);
  await switchToAI();
  await assert.rejects(vcApi.previewProfile(file(),revision),stale);
  await assert.rejects(vcApi.createCompany({...seed,name:"Must not be created",revision}),stale);
  await assert.rejects(vcApi.uploadMaterial(dealId,file(),undefined,revision),stale);
  await assert.rejects(vcApi.startScreening(dealId,{revision}),stale);
  await assert.rejects(vcApi.copilotPropose({...draft,dealIds:[dealId],revision}),stale);
  const r=await importMaterials(vcApi,dealId,[file()],true);
  assert.equal(r.modeChanged,true);
  assert.deepEqual((await vcApi.materials(dealId)).items,[]);
  assert.deepEqual((await vcApi.screeningRuns(dealId)).items,[]);
  assert.deepEqual(sends,[]);
});

test("Import stops at a mode change between files without transmitting the rest or screening incomplete data", async t=>{
  const {dealId, revision, sends, requests, switchToAI} = await setup(t);
  let n=0;
  const api={...vcApi,uploadMaterial:async(...args)=>{
    if (++n===2) await switchToAI();
    return vcApi.uploadMaterial(...args);
  }};
  const files=[file(),new File(["Not authorised."],"private.md"),new File(["Unused."],"last.md")];
  const r=await importMaterials(api,dealId,files,true,undefined,undefined,revision);
  assert.equal(r.added,1);
  assert.deepEqual(r.unconfirmed,["private.md","last.md"]);
  assert.equal(n,2);
  assert.ok(r.modeChanged && incompleteImport(r));
  assert.match(importMessage(r,true),/模式已更改/);
  assert.equal(requests.filter(([url])=>url.endsWith("/screening-runs")).length,0);
  assert.deepEqual(sends,[]);
});

test("A switch after local extraction cannot redirect the automatic screening",async t=>{
  const {dealId, revision, sends, switchToAI} = await setup(t);
  const api={...vcApi,analyzeClaims:async id=>{
    const result=await vcApi.analyzeClaims(id);
    await switchToAI();
    return result;
  }};
  const r=await importMaterials(api,dealId,[file()],true,undefined,undefined,revision);
  assert.equal(r.added,1);
  assert.equal(r.analysisFailed,false);
  assert.equal(r.screeningFailed,true);
  assert.equal(r.modeChanged,true);
  assert.deepEqual((await vcApi.screeningRuns(dealId)).items,[]);
  assert.deepEqual(sends,[]);
});

test("Queued file writes hold the approved reader until the import has finished",async t=>{
  const {dealId, revision, sends, switchToAI}=await setup(t);
  const gate=Promise.withResolvers(), started=Promise.withResolvers();
  const upload=FilesService.prototype.upload;
  t.mock.method(FilesService.prototype,"upload",async function(...args){
    started.resolve();
    await gate.promise;
    return upload.apply(this,args);
  });
  const work=vcApi.uploadMaterial(dealId,file(),undefined,revision);
  try {
    await started.promise;
    await assert.rejects(switchToAI(),{status:409,code:"vc_import_busy"});
    assert.equal((await vcApi.runtimeConfig()).revision,revision);
  } finally {
    gate.resolve();
    assert.equal((await work).processingStatus,"ready");
  }
  assert.equal((await switchToAI()).provider,"openai");
  assert.deepEqual(sends,[]);
});

test("An authorised single screening stays distinct from batch eligibility and legacy callers",async t=>{
  const {dealId, revision, requests, sends}=await setup(t);
  const r=await importMaterials(vcApi,dealId,[file()],true,undefined,undefined,revision);
  assert.equal(incompleteImport(r),false);
  const [submitted]=requests.filter(([url])=>url.endsWith("/screening-runs"));
  assert.equal(submitted[1].revision,revision);
  assert.equal(submitted[1].expectedRevision,undefined);
  const [run]=(await vcApi.screeningRuns(dealId)).items;
  assert.equal((await vcApi.screeningRun(run.id)).usage.modelCalls,0);
  const {dealId:another}=await vcApi.createCompany({...seed,name:"Oak [DEMO]"});
  await vcApi.uploadMaterial(another,file());
  await assert.rejects(vcApi.startScreening(another,revision),{code:"vc_screening_ineligible",status:409});
  const single=await vcApi.startScreening(another,{revision});
  assert.ok(single.id);
  assert.deepEqual(sends,[]);
});

test("Editing and comparison bind the displayed endpoint and drop late proposals after a mode change",async t=>{
  const {dealId,sends,switchToAI,delay}=await setup(t);
  const {revision}=await switchToAI();
  const input={...draft,dealIds:[dealId],revision};
  assert.equal((await vcApi.copilotPropose(input)).reply,"Mock proposal");
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  delay(async()=>{started.resolve();await gate.promise;});
  const work=vcApi.copilotPropose(input);
  try{
    await started.promise;
    await vcApi.saveRuntimeConfig({revision,provider:"local",pdfVisionMode:"off"});
  } finally {gate.resolve();}
  await assert.rejects(work,stale);
  await assert.rejects(vcApi.copilotPropose(input),stale);
  assert.deepEqual(sends,["gpt-6.2-sol","gpt-6.2-sol"]);
});
