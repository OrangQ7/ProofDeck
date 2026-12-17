import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { draftCandidates } from "../apps/gateway/src/modules/vc-screening/valuation-draft-service.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const actor = "QA Analyst";
async function newDeal(t, name) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-round2-dd-"));
  const server = await buildServer(dir);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function req(url, payload, method = payload ? "POST" : "GET", expected) {
    const r = await server.inject({ url, payload, method,
      headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor } });
    if (expected) assert.equal(r.statusCode, expected, r.body.slice(0, 240));
    else assert.ok(r.statusCode < 300, url + " " + r.statusCode + " " + r.body.slice(0, 260));
    return r.body ? r.json() : undefined;
  }
  const { dealId } = await req("/v1/vc/companies",
    { name, actor, stage: "Seed", sector: "B2B SaaS", geography: "United Kingdom", source: "direct" });
  const root = "/v1/vc/deals/" + dealId;
  const call = (path, payload, method, expected) => req(root + path, payload, method, expected);
  const upload = async (filename, txt, materialId) => {
    const out = await call("/materials", { filename, materialId, contentBase64: Buffer.from(txt).toString("base64"), uploadedBy: actor });
    await call("/claims/analyze", { actor });
    return out;
  };
  const workspace = () => call("/workspace");
  const dd = () => call("/dd-workflow");
  const draft = () => call("/valuation-draft");
  const memo = async (locale = "en") => {
    const [ws, valuation, diag, state, assumptions] = await Promise.all([workspace(), call("/valuation"), call("/diagnostics"), dd(), draft()]);
    return buildMarkdownMemo(locale, ws, null, valuation.output, diag, state, null, assumptions);
  };
  const putField = (field, values, expected) => call("/valuation-draft/fields/" + field, { author: actor, ...values }, "PUT", expected);
  const verifyEvidence = (id) => req("/v1/vc/evidence/" + id + "/revise", { actor, reason: "Compared with signed ledger", evidenceType: "verified_fact" });
  const scenario = async () => {
    const left = await upload("Investment deck.md", "October 2026 ARR: GBP 1,560,000.");
    const right = await upload("Bookkeeper export.md", "October 2026 ARR: GBP 1,140,000.");
    const { conflicts, evidence } = await workspace();
    const conflict = conflicts.find(c => c.metricKey === "arr");
    assert.ok(conflict, JSON.stringify(conflicts));
    await call("/dd-requests/sync", {});
    await call("/dd-risks/import", {});
    const state = await dd();
    const item = state.requests.find(r => r.itemKey === "conflict:" + conflict.id);
    const risk = state.risks.find(r => r.sourceKey?.endsWith(conflict.id));
    assert.ok(item && risk);
    return { left, right, item, risk, conflict, rightId: evidence.find(e => e.materialId === right.id).id };
  };
  return { call, req, upload, workspace, dd, draft, memo, putField, verifyEvidence, scenario };
}

test("the valuation tool cannot promote a typed ARR while its deal already has an unresolved conflict", async t => {
  const { upload, call, draft, putField } = await newDeal(t, "Spindle Gateway Ltd");
  await upload("July investor briefing.md", "July 2026 ARR: GBP 820,000.");
  await upload("July reconciliation.md", "July 2026 ARR: GBP 640,000.");
  const { input } = await call("/valuation");
  assert.equal(input.arrBasis.kind, "unverified_conflict");
  // User has not activated 'Fill from deal documents', so the draft has no source candidates.
  assert.equal((await draft()).project, false);
  const arr = (await draft()).fields.find(f => f.key === "arr");
  assert.equal(arr.candidates.length, 0);
  const denied = await putField("arr", { action: "assume", amount: 820000, currency: "GBP" }, 409);
  assert.match(JSON.stringify(denied), /vc_draft_arr_settled_in_dd/);
  assert.equal(arr.conflict, true);
});

test("a new currency invalidates a previously verified ARR even when its nominal amount is unchanged", async t => {
  const { upload, call, workspace, verifyEvidence, scenario, memo } = await newDeal(t, "Iron Heather SaaS Ltd");
  const { rightId, item, conflict } = await scenario();
  const verified = await verifyEvidence(rightId);
  await call("/judgment-notes", { subjectKey: item.itemKey, status: "verified", finding: "Confirmed sterling total against bank and contracts",
    verifiedValue: "GBP 1,140,000", evidenceIds: [verified.id], icImpact: "proceed_with_conditions", priceImpact: "revisit_price", drlItemId: item.id });
  const before = (await call("/valuation")).input.arrBasis;
  assert.ok(before.kind === "verified" || before.settled === "verified", JSON.stringify(before));
  await upload("Euro ledger.md", "October 2026 ARR: EUR 1,140,000.");
  const ws = await workspace();
  assert.ok(ws.conflicts.find(c => c.id === conflict.id).members.some(m => m.normalizedUnit === "EUR/year"));
  const after = (await call("/valuation")).input.arrBasis;
  assert.equal(after.kind, "unverified_conflict");
  assert.doesNotMatch(await memo(), /→ Verified GBP 1,140,000/);
});

test("a new conflicting number reopens the verified DRL and re-blocks IC, but a second copy of the same figure does not", async t => {
  const { call, req, upload, scenario, dd, memo } = await newDeal(t, "Taper Fir Workflow Ltd");
  const { right, item, risk, conflict } = await scenario();
  await req("/v1/vc/dd-risks/" + risk.id + "/mitigations", { type: "dd_action", description: "Check the subscription reconciliation", drlItemId: item.id });
  await req("/v1/vc/dd-risks/" + risk.id, { residualLikelihood: 1, residualImpact: 1 }, "PATCH");
  const mark = () => req("/v1/vc/dd-requests/" + item.id, { status: "verified", materialId: right.id }, "PATCH");
  await mark();
  assert.equal((await dd()).riskGate.gate, "clear");
  await upload("Controller reconciliation copy.md", "Controller duplicate for the same month.\n\nOctober 2026 ARR: GBP 1,140,000.");
  assert.equal((await dd()).requests.find(r => r.id === item.id).status, "verified");
  await upload("Contracts liability follow-up.md", "October 2026 ARR: GBP 960,000.");
  const state = await dd();
  assert.equal(state.requests.filter(r => r.itemKey === "conflict:" + conflict.id).length, 1);
  assert.equal(state.requests.find(r => r.id === item.id).status, "received");
  assert.equal(state.riskGate.gate, "blocked");
  assert.match(await memo(), /Blocked \(1 open critical risk\)/);
  await call("/dd-requests/sync", {});
  assert.equal((await dd()).requests.filter(r => r.itemKey === item.itemKey).length, 1);
  await mark();
  assert.equal((await dd()).riskGate.gate, "clear");
});

test("founder export includes an active discrepant response for follow-up without repeating the analyst's internal notes", async t => {
  const { call, req, scenario } = await newDeal(t, "Candle Bridge Automation Ltd");
  const { right, item } = await scenario();
  await req("/v1/vc/dd-requests/" + item.id, { status: "discrepancy", materialId: right.id, note: "INTERNAL test founder-side suspicion only" }, "PATCH");
  const reply = await call("/dd-workflow/founder-request?locale=en");
  assert.match(reply.text, /GBP 1\.56M\/yr/);
  assert.match(reply.text, /GBP 1\.14M\/yr/);
  assert.match(reply.text, /Please reconcile/);
  assert.doesNotMatch(reply.text, /INTERNAL|suspicion only/);
});

test("risk review can cite the still-live replacement of a checked excerpt without re-importing the risk", async t => {
  const { scenario, verifyEvidence, dd } = await newDeal(t, "Salt Orchard Software Ltd");
  const { risk, rightId } = await scenario();
  const replacement = await verifyEvidence(rightId);
  const state = await dd();
  const row = state.risks.find(r => r.id === risk.id);
  assert.ok(row, "the same risk is retained");
  assert.ok(row.evidenceIds.includes(replacement.id), "the risk now offers the analyst's active replacement citation");
  assert.ok(state.evidenceLabels[replacement.id]);
  assert.ok(!state.evidenceLabels[rightId]);
});

const sample = (quotedText) => ({ id: "evidence-fixture", quotedText, materialTitle: "Investor note.pdf", locationType: "page", locationValue: "5" });
const values = (text, field) => draftCandidates(sample(text), "report").filter(c => c.field === field);

test("valuation draft retains explicit zero cash and negative net cash, but keeps negative prices out", () => {
  assert.deepEqual(values("Pre-financing net cash: GBP 0.", "netCash").map(c => [c.amount, c.currency]), [[0, "GBP"]]);
  assert.deepEqual(values("Pre-financing net cash: -GBP 240,000.", "netCash").map(c => [c.amount, c.currency]), [[-240000, "GBP"]]);
  assert.deepEqual(values("Net debt: GBP 240,000.", "netCash").map(c => c.amount), [-240000]);
  assert.deepEqual(values("Net cash: GBP −240,000.", "netCash").map(c => c.amount), [-240000]);
  assert.deepEqual(values("Pre-money valuation: -GBP 240,000.", "preMoney"), []);
});

test("a multiple cannot borrow valuation basis or an assumption qualifier from a neighbouring sentence", () => {
  const unlabeled = values("ARR multiple: 8.5x. Enterprise value is discussed further below.", "multiple").find(c => c.amount === 8.5);
  assert.ok(unlabeled);
  assert.equal(unlabeled.basis, null);
  const actual = values("The growth rate is an assumption. EV/ARR multiple: 8.5x.", "multiple").find(c => c.amount === 8.5);
  assert.ok(actual);
  assert.equal(actual.basis, "ev");
  assert.equal(actual.nature, "stated");
  const trial = values("We assume an EV/ARR multiple of 8.5x.", "multiple").find(c => c.amount === 8.5);
  assert.equal(trial.nature, "assumption");
});

test("an explicitly earlier financing stays historical and cannot take effect as today's asking price", async t => {
  const { call, upload, draft, putField } = await newDeal(t, "Redmere Energy Systems Ltd");
  await upload("Previous deal announcement.md", "Last year, pre-money valuation: GBP 12,000,000.");
  await upload("Live transaction notes.md", "Current pre-money valuation: GBP 18,000,000.");
  await call("/valuation-draft/sources", { project: true });
  const p = (await draft()).fields.find(f => f.key === "preMoney");
  assert.equal(p.conflict, false);
  assert.equal(p.effective?.amount, 18000000);
  const formerPrice = p.candidates.find(c => c.amount === 12000000);
  assert.equal(formerPrice?.historical, true);
  await putField("preMoney", { action: "confirm", candidateId: formerPrice.id }, 422);
});
