import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { memoEvidence, sameMemoSources } from "../apps/vc-web/src/memo-evidence.ts";
import { loadMemoSnapshot, sameMemoSnapshot } from "../apps/vc-web/src/memo-snapshot.ts";

const actor = "Test analyst";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-memo-"));
  let app;
  t.after(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });
  app = await buildServer(dir);
  const request = async (url, payload, method = payload ? "POST" : "GET") => {
    const r = await app.inject({ method, url, payload, headers: {
      "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor,
    } });
    assert.ok(r.statusCode >= 200 && r.statusCode < 300, url + " " + r.statusCode + " " + r.body.slice(0, 200));
    return r.json();
  };
  const { dealId } = await request("/v1/vc/companies", { name: "Fictional Stockdale", stage: "Seed", sector: "B2B SaaS", actor });
  const call = (path, ...args) => request("/v1/vc/deals/" + dealId + "/" + path, ...args);
  for (const [filename, arr] of [["Deck.md", "1,200,000"], ["Finance.md", "900,000"]]) {
    await call("materials", { filename, uploadedBy: actor,
      contentBase64: Buffer.from("November 2026 ARR GBP " + arr + ".").toString("base64") });
  }
  await call("claims/analyze", { actor });
  const reader = {memoSnapshot: id => {assert.equal(id,dealId);return call("memo-snapshot");}};
  return {call, load: overrides=>loadMemoSnapshot(dealId,{...reader,...overrides})};
}

test("An IC preview expires on price, terms, diligence, judgment and founder question changes in another tab", async t => {
  const { call, load } = await fixture(t);
  let before = await load();
  const changed = async (path, body, method) => {
    await call(path, body, method);
    const after = await load();
    assert.equal(sameMemoSources(before.workspace, after.workspace), true, path + " leaves original evidence unchanged");
    assert.equal(sameMemoSnapshot(before, after), false, path + " must invalidate the preview");
    assert.equal(sameMemoSnapshot(after, await load()), true, path + " should export after re-review");
    before = after;
  };
  await changed("valuation", { askingPreMoney: 24, roundRaiseAmount: 4, investmentAmount: 2 }, "PUT");
  await changed("waterfall", { esopPoolPct: 0.12 }, "PUT");
  await changed("dd-requests/sync", {});
  await changed("judgment-notes", { author: actor, subjectKey: "conflict:" + before.workspace.conflicts[0].id,
    finding: "Implementation fees need a separate schedule.", status: "in_progress",
    nextStep: "Obtain signed schedules.", priceImpact: "revisit_price", icImpact: "defer_ic" });
  await changed("follow-up", { draft: "Please send the implementation fee schedule." }, "PUT");
  assert.equal(before.followup, "Please send the implementation fee schedule.");
});

test("Freshness keeps approval, diagnostics and failed materials but ignores the report generation clock", async t => {
  const { load } = await fixture(t);
  const snapshot = await load();
  const reread = structuredClone(snapshot);
  reread.diagnostics.generatedAt = "2099-12-01T00:00:00Z";
  assert.equal(sameMemoSnapshot(snapshot, reread), true);
  for (const update of [
    a => { a.draft.approval = { stale: true }; },
    a => { a.decision.savedAt = "2026-12-01T12:10:00Z"; },
    a => { a.workflow.riskGate.openCritical++; },
    a => { a.diagnostics.cashValley.status = "covered"; },
    a => { a.materials[0].processingStatus = "failed"; },
    a => { a.workspace.evidence[0].aiProcessingAllowed = false; },
  ]) {
    const after = structuredClone(snapshot);
    update(after);
    assert.equal(sameMemoSnapshot(snapshot, after), false);
  }
  const unavailable = async () => { throw Error("unavailable"); };
  await assert.rejects(load({ memoSnapshot: unavailable }), /unavailable/);
  for(const key of ["workflow","draft","diagnostics","decision"]) {
    await assert.rejects(load({memoSnapshot:async()=>({...snapshot,[key]:{...snapshot[key],dealId:"other"}})}),/memo_deal_mismatch/);
  }
  await assert.rejects(load({memoSnapshot:async()=>({...snapshot,valuation:null})}),/memo_incomplete/);
  const noTerms = await load({ memoSnapshot: async()=>({...snapshot,waterfall:null}) });
  assert.equal(noTerms.waterfall, null);
  assert.equal(sameMemoSnapshot(snapshot, noTerms), false);
});

test("A documented discrepancy prompts reconciliation even when no screening cites that page", async t=>{
  const {load}=await fixture(t);
  const {workspace,workflow}=await load();
  const input={data:workspace,run:null,ddWorkflow:workflow};
  assert.match(memoEvidence(input,false).materialWarning,/documents report different figures/);
  assert.match(memoEvidence(input,true).materialWarning,/材料中的数字不一致/);
  const ref=workspace.conflicts[0].members[0].evidence[0];
  workspace.evidence.find(e=>e.id===ref.id).disabledAt="2026-12-19T00:00:00Z";
  const view=memoEvidence(input,false);
  assert.match(view.materialWarning,/lack current sources/);
  assert.doesNotMatch(view.materialWarning,/documents report different figures/);
});
