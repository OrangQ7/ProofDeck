import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractAllClaimFields } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const facts = text => extractAllClaimFields(text).filter(c => c.metricKey)
  .map(c => [c.metricKey, c.normalizedValueNumeric, c.normalizedUnit, c.periodLabel]);

test("Sales opportunities, conditional amounts and run-rate movements are not current recurring balances", () => {
  for (const text of [
    "November 2026 pipeline ARR: USD 4.8m.", "November 2026 ARR pipeline: USD 4.8m.",
    "November 2026 ARR: USD 4.8m if all LOIs convert.", "If all LOIs convert, November 2026 ARR reaches USD 4.8m.",
    "Pipeline ARR grew from $2m in 2025 to $4.8m in 2026.", "November 2026 churned ARR USD 250k.",
    "November 2026 signed ARR USD 4.8m.", "2026年11月已签约 ARR 480万元。",
    "2026年11月尚未签约的ARR为480万元。", "2026年11月若意向客户全部签约，ARR将达到480万元。",
    "2026年11月已流失 ARR 480 万元。", "2026年11月净新增 ARR 480 万元。",
  ]) assert.deepEqual(facts(text), [], text);
  assert.deepEqual(facts("November 2026 pipeline ARR USD 4.8m, current ARR USD 1.2m."),
    [["arr", 1_200_000, "USD/year", "2026-11"]]);
  assert.deepEqual(facts("2026年11月实际ARR为120万元，意向ARR为480万元。"),
    [["arr", 1_200_000, "CNY/year", "2026-11"]]);
  for (const text of [
    "November 2026 ARR USD 1.2m (excludes LOIs and pipeline).",
    "November 2026 ARR USD 4.8m if all LOIs convert, current ARR USD 1.2m.",
  ]) assert.deepEqual(facts(text), [["arr", 1_200_000, "USD/year", "2026-11"]], text);
  assert.deepEqual(facts("November 2026 MRR USD 100,000 and expansion MRR USD 5,000."),
    [["mrr", 100_000, "USD/month", "2026-11"]]);
});

test("Unearned and per-account amounts do not replace recognised revenue", () => {
  for (const text of [
    "November 2026 average revenue per customer: USD 40,000.", "FY2026 revenue not yet recognised USD 4.8m.",
    "FY2026 unrecognized revenue USD 4.8m.", "2026年11月待确认收入 480 万元。", "2026年11月递延收入 480 万元。",
    "2025年、2026年递延收入分别为240万元和480万元。", "2026年11月户均收入4万元。",
  ]) assert.deepEqual(facts(text), [], text);
  assert.deepEqual(facts("November 2026 average revenue per customer USD 40,000, total revenue USD 1.2m."),
    [["revenue", 1_200_000, "USD", "2026-11"]]);
  assert.deepEqual(facts("2026年11月递延收入480万元，已确认收入120万元。"),
    [["revenue", 1_200_000, "CNY", "2026-11"]]);
});

test("Concentration, churn, prospects and survey cohorts do not replace a customer total", () => {
  for (const text of [
    "November 2026: Top 5 enterprise customers account for 58% of revenue.",
    "November 2026: 58 prospective customers.", "November 2026: We interviewed 58 customers.",
    "November 2026: 58 customers churned.", "November 2026: 58 pilot customers.",
    "2026年11月5家客户贡献了58%的营收。", "2026年11月流失客户数为58家。",
    "2026年11月试用客户数为58家。", "2026年11月潜在客户数为58家。", "2026年11月新增付费客户58家。",
  ]) assert.deepEqual(facts(text), [], text);
  for (const text of [
    "November 2026: Top 5 enterprise customers represent 58% of revenue, total customers: 212.",
    "November 2026: We interviewed 58 customers out of 212 paying customers.",
    "November 2026: 212 paying customers, including 58 new enterprise customers.",
    "2026年11月目前212家客户。", "2026年11月付费客户数212家（不含试用客户）。",
    "2026年11月流失客户数为58家，客户总数为212家。", "2026年11月客户总数为212家，其中5家贡献了58%的营收。",
  ]) assert.deepEqual(facts(text), [["customer_count", 212, "count", "2026-11"]], text);
});

test("Independent checks distinguish paired operating metrics from ranges and conditional totals", () => {
  for (const text of [
    "2026年11月，试用客户 100 家、付费客户 212 家。",
    "2026年11月：前五大客户占收入 58%，付费客户合计 212 家。",
  ]) assert.deepEqual(facts(text), [["customer_count", 212, "count", "2026-11"]], text);
  for (const text of [
    "2026年11月：销售管线ARR 480万元，实际ARR 120万元。",
    "2026年11月销售管线ARR480万元，包含未签约订单，当前实际ARR120万元。",
  ]) assert.deepEqual(facts(text), [["arr", 1_200_000, "CNY/year", "2026-11"]], text);
  for (const text of [
    "November 2026: ARR USD 4.8m assuming every pilot converts.",
    "November 2026: Assuming every pilot converts, ARR USD 4.8m.",
    "November 2026 ARR of USD 4.8m including USD 3.6m of unsigned LOIs.",
    "November 2026 ARR of USD 4.8m, of which USD 3.6m is unsigned.",
    "2026年11月：ARR480万元，其中包含未签约意向订单360万元。",
  ]) assert.deepEqual(facts(text), [], text);
  assert.deepEqual(facts("November 2026: ARR USD 1.2m and 212 paying customers."), [
    ["arr", 1_200_000, "USD/year", "2026-11"], ["customer_count", 212, "count", "2026-11"],
  ]);
  assert.deepEqual(facts("November 2026: ARR between USD 1.2m and USD 1.5m and 212 paying customers."),
    [["customer_count", 212, "count", "2026-11"]]);
});

test("A Seed deck and finance note retain source quotes without spurious requests, risk or IC blocks", async t => {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-scope-"));
  let server;
  t.after(async () => { await server?.close(); await rm(dir, { recursive: true, force: true }); });
  server = await buildServer(dir);
  const actor = "Analyst";
  const request = async (url, payload) => {
    const reply = await server.inject({ url, method: payload ? "POST" : "GET", payload,
      headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor } });
    assert.ok(reply.statusCode >= 200 && reply.statusCode < 300, url + " " + reply.body.slice(0, 160));
    return reply.json();
  };
  const { dealId } = await request("/v1/vc/companies", { name: "Stonehaven Dispatch", stage: "Seed", sector: "B2B SaaS", actor });
  const call = (path, payload) => request("/v1/vc/deals/" + dealId + path, payload);
  async function upload(filename, lines) {
    const file = await call("/materials", { filename, contentBase64: Buffer.from(lines.join("\n\n")).toString("base64"), uploadedBy: actor });
    assert.equal(file.processingStatus, "ready");
    await call("/claims/analyze", { actor });
  }
  async function check() {
    await call("/dd-requests/sync", {});
    await call("/dd-risks/import", {});
    const ws = await call("/workspace");
    const dd = await call("/dd-workflow");
    const memo = buildMarkdownMemo("en", ws, null, (await call("/valuation")).output, await call("/diagnostics"), dd);
    return { ws, dd, memo };
  }
  const scoped = [
    "November 2026 pipeline ARR: USD 4.8m.",
    "2026年11月递延收入480万元。",
    "November 2026: Top 5 enterprise customers account for 58% of revenue.",
  ];
  await upload("Deck.md", scoped);
  await upload("Finance.md", ["November 2026 ARR: USD 1.2m.", "2026年11月营业收入120万元。", "November 2026: 212 paying customers."]);
  const { ws, dd, memo } = await check();
  for (const line of scoped) assert.ok(ws.evidence.some(e => e.quotedText === line), line);
  const { claims } = await call("/claim-intelligence");
  const measured = claims.filter(c => c.metricKey);
  assert.equal(measured.length, 3);
  assert.deepEqual(Object.fromEntries(measured.map(c => [c.metricKey, c.normalizedValueNumeric])),
    { arr: 1_200_000, customer_count: 212, revenue: 1_200_000 });
  assert.ok(measured.every(c => c.evidence.some(e => e.materialTitle === "Finance.md")));
  assert.equal(ws.conflicts.length, 0);
  assert.equal(dd.requests.some(r => r.source === "conflict"), false);
  assert.equal(dd.risks.length, 0);
  assert.equal(dd.riskGate.gate, "clear");
  assert.match(memo, /No blockers on record/);

  // A second actual ARR for the same period and currency must still block.
  await upload("Second note.md", ["November 2026 ARR: USD 900,000."]);
  const real = await check();
  assert.deepEqual(real.ws.conflicts.map(c => c.metricKey), ["arr"]);
  assert.equal(real.dd.requests.filter(r => r.source === "conflict").length, 1);
  assert.equal(real.dd.risks.length, 1);
  assert.equal(real.dd.riskGate.gate, "blocked");
  assert.match(real.memo, /Blocked \(1 open critical risk\)/);
});
