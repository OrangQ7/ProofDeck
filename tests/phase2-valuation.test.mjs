import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { buildDefaultValuationInput, evaluateValuationModel } from "../apps/gateway/src/modules/vc-screening/valuation-engine.ts";
import { draftCandidates, TEMPLATE_HEADERS } from "../apps/gateway/src/modules/vc-screening/valuation-draft-service.ts";
import { arrLine, valuationGrounding } from "../apps/vc-web/src/transaction-display.ts";

async function caseFile(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-metric-"));
  const app = await buildServer(dir);
  t.after(async () => { await app.close(); await rm(dir, { recursive:true, force:true }); });
  const actor = "QA";
  const req = async (url, payload, method = payload ? "POST" : "GET", status) => {
    const r = await app.inject({ url, payload, method, headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor } });
    assert.ok(status ? r.statusCode === status : r.statusCode < 300, url + " " + r.statusCode + " " + r.body.slice(0, 180));
    return r.json();
  };
  const { dealId } = await req("/v1/vc/companies", { name: "Fictional Reed Robotics", stage: "Seed", actor });
  const call = (path, ...args) => req("/v1/vc/deals/" + dealId + path, ...args);
  let n = 0;
  const upload = async (txt) => {
    await call("/materials", { filename: "statement-" + (++n) + ".md", contentBase64: Buffer.from(txt).toString("base64"), uploadedBy: actor });
    await call("/claims/analyze", { actor });
  };
  const set = (field, patch) => call("/valuation-draft/fields/" + field, { author: actor, action: "assume", ...patch }, "PUT");
  return { call, upload, set };
}

function expectWithheld(out) {
  assert.equal(out.currentArr, null);
  assert.equal(out.reverseAsk.impliedAnnualGrowthPct, null);
  assert.equal(out.comps.enterpriseValueMid, null);
  assert.equal(out.comps.equityComparable, false);
  assert.equal(out.footballField.find(b => b.method === "comps").enabled, false);
  assert.equal(out.consensus.suppressed, true);
  assert.equal(valuationGrounding(out, true).range, false);
  assert.ok(out.reverseAsk.ownershipAtAskPct > 0, "unrelated entry math stays usable");
}

test("Quarterly turnover and a contract amount cannot be used as annual revenue or ARR", async t => {
  const { upload, call } = await caseFile(t);
  await upload("Q3 FY2025 revenue USD 1,500,000.\n\nTotal contract value USD 8,000,000.");
  const { input, output } = await call("/valuation");
  assert.equal(input.currentArr, null);
  assert.equal(input.arrBasis.issue, "period");
  assert.match(arrLine(output, true), /待核实/);
  expectWithheld(output);
  await upload("FY2025 revenue USD 6,700,000.");
  const full = await call("/valuation");
  assert.equal(full.output.currentArr, 6.7);
  assert.equal(full.input.comps.metricLabel, "Revenue");
  assert.ok(full.output.comps.enterpriseValueMid > 0);
});

test("A newer currency-less filing cannot revive an older ARR or price a default", async t => {
  const { upload, call } = await caseFile(t);
  await upload("October 2026 ARR: USD 1,500,000.");
  assert.equal((await call("/valuation")).output.currentArr, 1.5);
  await upload("November 2026 ARR: 900,000.");
  const { input, output } = await call("/valuation");
  assert.equal(input.currentArr, null);
  assert.equal(input.arrBasis.issue, "currency");
  assert.equal(input.comps.metricValue, null);
  assert.match(arrLine(output, true), /待核实.*币种/);
  expectWithheld(output);
});

test("Only matching monthly snapshots are compared; a large difference with MRR × 12 suspends pricing", async t => {
  const { upload, call, set } = await caseFile(t);
  await upload("November 2026 ARR: USD 1,200,000.\n\nOctober 2026 MRR: USD 65,000.");
  assert.equal((await call("/valuation")).output.currentArr, 1.2);
  await call("/valuation-draft/sources", { project: true });
  await set("multiple", { amount: 5, basis: "equity" });
  await set("preMoney", { amount: 6_000_000, currency: "USD" });
  await upload("November 2026 MRR: USD 55,000.");
  const { input, output } = await call("/valuation");
  assert.equal(input.arrBasis.issue, "run_rate");
  assert.match(arrLine(output, true), /待核实.*MRR/);
  expectWithheld(output);
  const draft = await call("/valuation-draft");
  assert.deepEqual(draft.scenarios, []);
  assert.deepEqual(draft.askRatios, []);
  assert.equal(draft.ready, false);
});

test("Consistent same-month metrics and explicitly labeled source precision remain usable", async t => {
  const { upload, call } = await caseFile(t);
  await upload("November 2026 ARR: USD 1.2m.\n\nNovember 2026 MRR: USD 99,999.");
  const { input, output } = await call("/valuation");
  assert.equal(input.arrBasis.metric, "arr");
  assert.equal(output.currentArr, 1.2);
  assert.ok(output.comps.enterpriseValueMid > 0);
});

test("Conflicting monthly ARR invalidates an approved draft, without erasing either quotation", async t => {
  const { upload, call, set } = await caseFile(t);
  await upload("November 2026 ARR: USD 1,200,000.");
  const initial = await call("/valuation-draft/sources", { project: true });
  const candidate = initial.fields.find(f => f.key === "arr").candidates[0];
  await set("arr", { action: "confirm", candidateId: candidate.id });
  await set("multiple", { amount: 5, basis: "equity" });
  await set("preMoney", { amount: 7_000_000, currency: "USD" });
  const approved = await call("/valuation-draft/approve", { author: "QA" });
  assert.equal(approved.approval.scenarios.find(r => r.adopted).value, 6_000_000);
  await upload("November 2026 ARR: USD 900,000.");
  const changed = await call("/valuation-draft");
  assert.equal(changed.fields.find(f => f.key === "arr").candidates.length, 2);
  assert.deepEqual(changed.scenarios, []);
  assert.deepEqual(changed.askRatios, []);
  assert.equal(changed.approval.stale, true);
  await call("/valuation-draft/approve", { author: "QA" }, "POST", 409);
  expectWithheld((await call("/valuation")).output);
});

test("Missing FX blocks model pricing; a named currency pair restores it; a wrong FX leg never does", async t => {
  const { upload, call, set } = await caseFile(t);
  await upload("November 2026 ARR: GBP 900,000.");
  const blocked = await call("/valuation");
  assert.equal(blocked.input.arrBasis.kind, "fx_missing");
  expectWithheld(blocked.output);
  await set("fxRate", { amount: 0.75, currency: "GBP" });
  const { input, output } = await call("/valuation");
  assert.equal(output.currentArr, 1.2);
  assert.ok(output.comps.enterpriseValueMid > 0);
  for (const stale of [{ fxCurrency: "EUR" }, { fxRate: 0.76 }, { originalAmount: 1_300_000 }]) {
    expectWithheld(evaluateValuationModel({ ...input, arrBasis: { ...input.arrBasis, ...stale } }));
  }
});

test("LTM deal multiples cannot use a changed amount, unrelated label or relabelled forecast", async t => {
  const { upload, call } = await caseFile(t);
  await upload("FY2025 revenue USD 2,100,000.");
  const { input } = await call("/valuation");
  for (const patch of [{ metricValue: 2.7 }, { metricLabel: "ARR" }, { metricLabel: "Contract value" }, { metricLabel: 123 },
    { metricBasis: "forward", multipleBasis: "forward" }]) {
    const out = evaluateValuationModel({ ...input, comps: { ...input.comps, preRoundNetCash: 0, ...patch } });
    assert.equal(out.comps.enterpriseValueMid, null);
    assert.equal(out.comps.equityComparable, false);
    assert.equal(out.consensus.suppressed, true);
    assert.equal(out.currentArr, 2.1);
  }
});

test("An explicit analyst input replaces the empty metric; standalone calculations remain independent", async t => {
  const { call } = await caseFile(t);
  expectWithheld((await call("/valuation")).output);
  await call("/valuation", { currentArr: 1.7 }, "PUT");
  const { input, output } = await call("/valuation");
  assert.equal(input.arrBasis.kind, "analyst");
  assert.equal(output.currentArr, 1.7);
  assert.equal(input.comps.metricValue, 1.7);
  assert.ok(output.comps.enterpriseValueMid > 0);
  const scenario = buildDefaultValuationInput({ stage: "Seed", currentArr: 1 });
  Object.assign(scenario.comps, { metricValue: 4, peerMultiples: [4, 6], preRoundNetCash: 1, illiquidityDiscountPct: 0 });
  assert.equal(evaluateValuationModel(scenario).comps.impliedPreMoneyMid, 21);
});

test("Spreadsheet assumptions require complete signed numbers and valid grouping", () => {
  const values = (amount, label = "ARR") => draftCandidates({
    id: "fixture", materialTitle: "Example", locationType: "cell", locationValue: "A2:F2",
    locatorMetadata: { sheet: "估值导入", row: 2, headers: TEMPLATE_HEADERS },
    quotedText: "字段: " + label + " | 数值: " + amount + " | 币种: USD | 期间: 2026 | 性质: 报告数值 | 说明: 例"
  }, "report").map(r => r.amount);
  for (const x of ["12,34,56", "1e5", "0x42", "2%", "1,200,000-", "−100"]) assert.deepEqual(values(x), []);
  assert.deepEqual(values("1,200,000"), [1_200_000]);
  assert.deepEqual(values("−521,000", "净现金"), [-521_000]);
});

test("A new unreadable amount suspends pricing until a later clear month supersedes it", async t => {
  const { upload, call } = await caseFile(t);
  await upload("September 2026 ARR USD 940,000.");
  await upload("October 2026 ARR $1m–$2m");
  const pending = await call("/valuation");
  assert.equal(pending.input.arrBasis.issue, "unclear");
  expectWithheld(pending.output);
  await upload("November 2026 ARR USD 1,100,000.");
  assert.equal((await call("/valuation")).output.currentArr, 1.1);
});

test("Fiscal quarters sort separately from calendar quarters; an ambiguous current period stays pending", async t => {
  const { upload, call } = await caseFile(t);
  await upload("Q4 FY2025 ARR USD 860,000.\n\nQ1 FY2025 ARR USD 560,000.");
  assert.equal((await call("/valuation")).output.currentArr, 0.86);
  await upload("Q4 2025 ARR USD 760,000.");
  const { input, output } = await call("/valuation");
  assert.equal(input.arrBasis.issue, "period");
  expectWithheld(output);
});

test("A manually supplied currency is scoped to its selected quotation, period and scenario", async t => {
  const { upload, call, set } = await caseFile(t);
  await upload("November 2026 ARR: 920,000.");
  const draft = await call("/valuation-draft/sources", { project: true });
  const candidate = draft.fields.find(f => f.key === "arr").candidates[0];
  await set("arr", { action: "confirm", candidateId: candidate.id, currency: "GBP" });
  await set("multiple", { amount: 6, basis: "equity" });
  const priced = await set("preMoney", { amount: 6_000_000, currency: "GBP" });
  assert.equal(priced.ready, true);
  const row = priced.scenarios.find(r => r.adopted);
  assert.equal(row.value, 5_520_000);
  assert.equal(row.period, "2026-11");
  assert.equal(row.citations[0].evidenceId, candidate.evidenceId);
  expectWithheld((await call("/valuation")).output);
});

test("A separately entered forecast can drive a trial even when equal to the current amount", async t => {
  const { upload, call } = await caseFile(t);
  await upload("FY2025 revenue USD 2,100,000.");
  const comps = { metricBasis: "forward", multipleBasis: "forward", metricValue: 2.1, preRoundNetCash: 0, forecastEntered: true };
  await call("/valuation", { comps }, "PUT");
  const { output } = await call("/valuation");
  assert.ok(output.comps.enterpriseValueMid > 0);
  assert.equal(output.consensus.suppressed, true);
  await upload("November 2026 ARR USD 960,000.");
  const next = await call("/valuation");
  assert.equal(next.input.comps.metricLabel, "ARR");
  assert.equal(next.input.comps.metricValue, null);
  assert.equal(next.output.comps.enterpriseValueMid, null);
});
