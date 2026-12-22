import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { LocalEvidenceScreeningRuntime } from "../apps/gateway/src/modules/vc-screening/screening-agent-service.ts";
import { vcApi } from "../apps/vc-web/src/api.ts";
import { planScreening, runScreeningBatch } from "../apps/vc-web/src/batch-screening.ts";
import { dashboardDealView } from "../apps/vc-web/src/brief-priorities.ts";
import { DealTriageTable } from "../apps/vc-web/src/components/DealTriageTable.tsx";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pd-batch-flow-"));
  const server = await buildServer(root);
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(url, /^\/v1\/vc\//);
    const method = init.method ?? "GET";
    requests.push(method + " " + url);
    const r = await server.inject({ url, method, headers:init.headers, payload:init.body });
    return new Response(r.statusCode === 204 ? null : r.body, { status:r.statusCode });
  });
  const ids = [];
  for (const name of ["Southbank", "Heathrow", "Pimlico"]) {
    const { dealId } = await vcApi.createCompany({name,stage:"Seed",sector:"B2B SaaS",actor:"QA"});
    await vcApi.uploadMaterial(dealId,new File([name+"\n\nFY2025 revenue GBP 2 million."],"deck.md"));
    ids.push(dealId);
  }
  const deals = (await vcApi.dashboard()).items;
  const plan = await planScreening(vcApi,ids.map(id=>deals.find(d=>d.id===id)));
  assert.deepEqual(plan.map(row=>row.status),["ready","ready","ready"]);
  return { ids, plan, config:await vcApi.runtimeConfig(), requests };
}

test("Batch flow checks claims, screens in order, skips newly restricted rows and preserves selection on refresh", async t => {
  const { ids, plan, config, requests } = await fixture(t);
  const extra = await vcApi.uploadMaterial(ids[1],new File(["Customer contract"],"private.md"));
  await vcApi.updateMaterialRights(extra.id,{rightsClass:"user_provided",aiProcessingAllowed:false,storageAllowed:true,reason:"Private contract"});
  const states = new Map();
  await runScreeningBatch(vcApi,plan,config,row=>states.set(row.deal.id,row.status),()=>false);
  assert.deepEqual([...states.values()],["completed","ineligible","completed"]);
  assert.equal(requests.filter(path=>path.endsWith("/claims/analyze")).length,0);
  assert.equal(requests.filter(path=>path.startsWith("POST ") && path.endsWith("/screening-runs")).length,3);
  assert.equal((await vcApi.screeningRuns(ids[1])).items.length,0);
  for (const id of [ids[0],ids[2]]) {
    const [run] = (await vcApi.screeningRuns(id)).items;
    assert.equal(run.modules.length,8);
    assert.equal((await vcApi.screeningRun(run.id)).usage.modelCalls,0);
    const intel = await vcApi.companyWorkspace(id);
    assert.ok(intel.filingFacts.some(f=>f.amount===2000000));
  }
  const refreshed = (await vcApi.dashboard()).items.map(dashboardDealView);
  assert.equal(refreshed.filter(d=>d.latestRunId).length,2);
  const old = globalThis.React;
  globalThis.React = React;
  t.after(()=>{if (old) globalThis.React=old; else delete globalThis.React;});
  const render = deals => renderToStaticMarkup(React.createElement(DealTriageTable,
    {locale:"en",deals,sortField:"rank",selectedIds:ids.slice(0,2)}));
  for (const deals of [plan.map(row=>row.deal),refreshed]) {
    const html=render(deals);
    assert.equal((html.match(/checked=""/g)??[]).length,2);
    assert.match(html, /aria-label="Select Southbank to compare or screen"[^>]*checked=""/);
    assert.match(html, /aria-label="Select Heathrow to compare or screen"[^>]*checked=""/);
  }
});

test("A settings change between submissions stops the remaining real queue without a second run",async t=>{
  const { ids, plan, config }=await fixture(t);
  const states = new Map();
  const api = {...vcApi,screeningRun:async id=>{
    const run=await vcApi.screeningRun(id);
    if (run.status==="completed" && run.dealId===ids[0]) {
      const next=await vcApi.saveRuntimeConfig({revision:config.revision,provider:"local",pdfVisionMode:"off"});
      assert.notEqual(next.revision,config.revision);
    }
    return run;
  }};
  await runScreeningBatch(api,plan,config,row=>states.set(row.deal.id,row.status),()=>false);
  assert.deepEqual([...states.values()],["completed","changed","stopped"]);
  for (const id of ids.slice(1)) assert.equal((await vcApi.screeningRuns(id)).items.length,0);
});

test("An active deal rejects duplicate submissions and a rejected mode switch leaves the confirmed revision intact",async t=>{
  const { ids, config } = await fixture(t);
  const gate = Promise.withResolvers();
  const original = LocalEvidenceScreeningRuntime.prototype.evaluate;
  t.mock.method(LocalEvidenceScreeningRuntime.prototype,"evaluate",async function(...args){
    await gate.promise;
    return original.apply(this,args);
  });
  const { id } = await vcApi.startScreening(ids[0],config.revision);
  try {
    await assert.rejects(vcApi.startScreening(ids[0],config.revision),{code:"vc_screening_active",status:409});
    await assert.rejects(vcApi.saveRuntimeConfig({revision:config.revision,provider:"local",pdfVisionMode:"off"}),
      {code:"vc_screening_runtime_busy",status:409});
    assert.deepEqual(await vcApi.runtimeConfig(),config);
  } finally {
    gate.resolve();
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.equal((await vcApi.screeningRun(id)).status,"completed");
  assert.equal((await vcApi.screeningRuns(ids[0])).items.length,1);
});
