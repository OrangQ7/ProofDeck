import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

async function diligenceCase(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-drl-"));
  const server = await buildServer(dir);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const actor = "Test Analyst";
  async function call(url, payload, method = payload ? "POST" : "GET", error) {
    const result = await server.inject({
      url, method, payload, headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor },
    });
    if (error) {
      assert.equal(result.statusCode, 422, result.body.slice(0, 250));
      assert.ok(result.body.includes(error), result.body);
      return;
    }
    assert.ok(result.statusCode < 300, url + " " + result.body.slice(0, 250));
    return result.body ? result.json() : null;
  }
  const { dealId } = await call("/v1/vc/companies", {
    name: "Alder Quay Ltd", stage: "Seed", sector: "B2B SaaS", geography: "United Kingdom", actor,
  });
  const root = "/v1/vc/deals/" + dealId;
  const upload = (filename, text, materialId) => call(root + "/materials", {
    filename, materialId, contentBase64: Buffer.from(text).toString("base64"), uploadedBy: actor,
  });
  const workflow = () => call(root + "/dd-workflow");
  const workspace = () => call(root + "/workspace");
  for (const [name, amount] of [["Deck.md", "1,200,000"], ["Finance.md", "900,000"]]) {
    await upload(name, "Alder Quay Ltd\n\nNovember 2026 ARR: GBP " + amount + ".");
    await call(root + "/claims/analyze", { actor });
  }
  await call(root + "/dd-requests/sync", {});
  await call(root + "/dd-risks/import", {});
  const dd = await workflow();
  const item = dd.requests.find((r) => r.source === "conflict");
  const risk = dd.risks.find((r) => r.sourceKey?.includes(item.itemKey.slice("conflict:".length)));
  const riskPath = "/v1/vc/dd-risks/" + risk.id;
  await call(riskPath + "/mitigations", { type: "dd_action", description: "Confirm subscriptions.", drlItemId: item.id });
  await call(riskPath, { residualLikelihood: 1, residualImpact: 1 }, "PATCH");
  const patch = (payload, error) => call("/v1/vc/dd-requests/" + item.id, payload, "PATCH", error);
  async function check(status, gate) {
    const state = await workflow();
    assert.equal(state.requests.find((r) => r.id === item.id).status, status);
    assert.equal(state.requestCounts.verified, status === "verified" ? 1 : 0);
    assert.equal(state.risks.find((r) => r.id === risk.id).mitigated, gate === "clear");
    assert.equal(state.riskGate.gate, gate);
    const ws = await workspace();
    const memo = buildMarkdownMemo("en", ws, null, (await call(root + "/valuation")).output, await call(root + "/diagnostics"), state);
    assert.match(memo, gate === "clear" ? /No blockers on record/ : /Blocked \(1 open critical risk\)/);
  }
  const memo = async (locale = "en") => buildMarkdownMemo(
    locale, await workspace(), null, (await call(root + "/valuation")).output, await call(root + "/diagnostics"), await workflow());
  return { upload, workflow, patch, check, item, dir, workspace, call, actor, root, riskPath, memo };
}

test("an unreadable receipt or empty extraction cannot clear a critical ARR risk in DD or IC", async (t) => {
  const { upload, workflow, patch, check } = await diligenceCase(t);
  const bad = await upload("Unreadable statements.txt", " \n ");
  const empty = await upload("Header only.md", "# Register");
  assert.equal(bad.processingStatus, "failed");
  assert.equal(empty.processingStatus, "ready");
  for (const materialId of [bad.id, empty.id]) {
    assert.equal((await workflow()).materials.find((m) => m.id === materialId).canVerify, false);
    await patch({ status: "received", materialId });
    await patch({ status: "verified" }, "vc_dd_material_not_verifiable");
    await patch({ status: "verified", materialId }, "vc_dd_material_not_verifiable");
    await check("received", "blocked");
  }
});

test("a changed document or a new revision needs a fresh review; withdrawal remains audited", async (t) => {
  const { upload, patch, check, workspace, call, actor, dir, item } = await diligenceCase(t);
  const good = await upload("Signed.md", "November 2026: signed subscriptions total GBP 900,000.");
  const bad = await upload("Unreadable.txt", "\n ");
  await patch({ status: "verified", materialId: good.id });
  await check("verified", "clear");
  await patch({ materialId: bad.id });
  await check("received", "blocked");
  await patch({ status: "verified", materialId: good.id });
  await upload("Signed-v2.md", "November 2026: contracts are pending.", good.id);
  await check("received", "blocked");
  await patch({ note: "Check the replacement" });
  await check("received", "blocked");
  await patch({ status: "verified" });
  await check("verified", "clear");
  const current = (await workspace()).evidence.find((e) => e.materialId === good.id && e.sourceVersion === 2);
  await call("/v1/vc/evidence/" + current.id + "/disable", { actor, reason: "The replacement was withdrawn." });
  await check("received", "blocked");
  await patch({ status: "verified" }, "vc_dd_material_not_verifiable");
  const db = new Database(join(dir, "vc-web.sqlite"), { readonly: true });
  try {
    const event = db.prepare("SELECT after_value FROM audit_events WHERE action='dd.request_updated' AND entity_id=? ORDER BY rowid DESC LIMIT 1").get(item.id);
    assert.equal(JSON.parse(event.after_value).status, "received");
  } finally { db.close(); }
});

test("legacy verification of a failed attachment is ignored without rewriting the database on read", async (t) => {
  const { upload, check, dir, item } = await diligenceCase(t);
  const bad = await upload("Unreadable.txt", "\n ");
  const db = new Database(join(dir, "vc-web.sqlite"));
  try {
    db.prepare("UPDATE vc_dd_requests SET status='verified', material_id=? WHERE id=?").run(bad.id, item.id);
    await check("received", "blocked");
    assert.equal(db.prepare("SELECT status FROM vc_dd_requests WHERE id=?").get(item.id).status, "verified");
  } finally { db.close(); }
});

test("a superseded register cannot be offered, cited anew or carried into an active IC conclusion", async (t) => {
  const { upload, patch, workspace, call, root, workflow, item, memo } = await diligenceCase(t);
  const v1 = await upload("Register.md", "Subscriptions signed by 30 November: GBP 900,000.");
  const original = (await workspace()).evidence.find((e) => e.materialId === v1.id);
  await patch({ status: "received", materialId: v1.id });
  const review = (id, error) => call(root + "/judgment-notes", {
    subjectKey: item.itemKey, status: "verified", finding: "Register reviewed", verifiedValue: "GBP 900,000",
    evidenceIds: [id], icImpact: "proceed_with_conditions", priceImpact: "revisit_price", drlItemId: item.id,
  }, "POST", error);
  await review(original.id);
  assert.match(await memo(), /→ Provisional GBP 900,000/);
  await upload("Register-v2.md", "Subscriptions under review. No signed contracts in effect.", v1.id);
  const subject = (await workflow()).judgment.find((j) => j.key === item.itemKey);
  assert.deepEqual(subject.receivedEvidence.map((e) => e.quote), ["Subscriptions under review. No signed contracts in effect."]);
  assert.equal(subject.latest.evidenceWithdrawn, true);
  assert.equal(subject.history.length, 1);
  await review(original.id, "vc_judgment_evidence_invalid");
  const revised = await memo();
  assert.doesNotMatch(revised, /→ Provisional GBP 900,000/);
  assert.match(revised, /no longer stands/);
});

test("withdrawing the sole exclusion citation restores the block until a fresh reviewer decision", async (t) => {
  const { upload, workspace, call, root, workflow, item, actor, riskPath } = await diligenceCase(t);
  const mat = await upload("Scope.md", "The first figure describes a different period.");
  const cited = (await workspace()).evidence.find((e) => e.materialId === mat.id);
  const conflictId = item.itemKey.slice("conflict:".length);
  await call("/v1/vc/conflicts/" + conflictId + "/dismiss", { actor, reason: "Scope difference." });
  await call(root + "/risk-reviewer", { reviewer: "Reviewer", assignedBy: actor, reason: "Delegated" }, "PUT");
  const exclude = (id, error) => call(riskPath + "/reviews", {
    reviewer: "Reviewer", action: "exclude", reason: "Checked the dates.", evidenceIds: [id],
  }, "POST", error);
  const state = async () => {
    const dd = await workflow();
    const risk = dd.risks.find((r) => r.sourceKey?.includes(conflictId));
    return [dd.riskGate.gate, risk.excludedFromGate, risk.reviewHistory.length];
  };
  await exclude(cited.id);
  assert.deepEqual(await state(), ["clear", true, 1]);
  await call("/v1/vc/evidence/" + cited.id + "/disable", { actor, reason: "Wrong entity." });
  assert.deepEqual(await state(), ["blocked", false, 1]);
  await exclude(cited.id, "vc_dd_risk_review_evidence_invalid");
  const current = (await workspace()).evidence.find((e) => e.materialTitle === "Finance.md" && e.quotedText.includes("900,000"));
  await exclude(current.id);
  await exclude(current.id);
  assert.deepEqual(await state(), ["clear", true, 2]);
});

test("both IC languages reconcile DRL totals when some requests differ or do not apply", async (t) => {
  const { upload, workflow, patch, call, memo } = await diligenceCase(t);
  const doc = await upload("Contracts.md", "Subscriptions are pending.");
  await patch({ materialId: doc.id, status: "discrepancy" });
  const other = (await workflow()).requests.find((r) => r.source === "template");
  await call("/v1/vc/dd-requests/" + other.id, { status: "not_applicable" }, "PATCH");
  const total = (await workflow()).requests.length;
  assert.ok((await memo()).includes(total + " total (0 verified, 0 received, 0 sent, " + (total - 2) + " unsent, 1 discrepancy, 1 N/A)"));
  assert.match(await memo("zh"), /有出入 1 · 不适用 1/);
});
