import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractAllClaimFields } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";

const facts = (text, ctx) => extractAllClaimFields(text, ctx)
  .filter(f => f.metricKey).map(f => [f.metricKey, f.normalizedValueNumeric, f.normalizedUnit, f.periodLabel]);

test("A share attributed to a group of customers is not the total customer base", () => {
  for (const text of [
    "58% of revenue came from 5 customers.",
    "58 per cent of total sales came from our 5 enterprise clients.",
    "Revenue share of the 5 largest customers: 58%.",
    "Top-5 customers | 58%",
    "58% 的营收来自 5 家客户。",
    "2026年11月，营业收入的58％来自5家企业客户。",
    "来自5家客户的营收占58%。",
  ]) assert.deepEqual(facts(text), [], text);
});

test("Subgroups cannot displace the total or consume an adjacent reported count", () => {
  for (const text of [
    "212 customers, including 5 enterprise clients.",
    "212 customers, including 5 large clients and 10 small clients.",
    "We serve 212 customers with 58% of revenue coming from 5 clients.",
    "212 customers of whom 5 are NHS customers.",
    "212 customers, of which 5 paying customers are based in London.",
    "58% of revenue came from 5 customers, total customers: 212.",
    "营业收入的58%来自5家客户，客户总数为212家。",
    "客户总数为212家，其中5家企业客户在北京。",
  ]) assert.deepEqual(facts(text), [["customer_count",212,"count","unspecified"]], text);
  assert.deepEqual(facts("£2m from 85 customers."), [["customer_count",85,"count","unspecified"]]);
});

test("Row units apply to each reporting period, independent of statement currency", () => {
  for (const text of [
    "Metric: Paying customers | FY2025: 58 | Unit: %",
    "Metric: Customers | FY2025: 58 | Unit: USD",
    "Metric: Customers | FY2025: 58 | Unit: USDk",
    "Metric: Customers | FY2025: 58 | Unit: % of total",
    "Metric: Customers | FY2025: 58 | Unit: basis points",
    "指标：客户数 | 2025年：58 | 单位：％",
    "Metric: Headcount | FY2025: 58 | Unit: percent",
    "Metric: Revenue | FY2025: 58 | Unit: %",
    "| Metric | FY2024 | FY2025 | Unit |\n| Customers | 50 | 58 | % |",
  ]) assert.deepEqual(facts(text), [], text);
  const ctx = { yearColumns:["2024","2025"], unitHint:"USD millions" };
  assert.deepEqual(facts("客户数（％） 50 58", ctx), []);
  assert.deepEqual(facts("客户数 50 58", ctx).map(f=>f[1]), [50,58]);
  assert.deepEqual(facts("客户数（万家） 0.5 1.2", ctx).map(f=>f[1]), [5000,12000]);
  assert.deepEqual(facts("Metric: Customers | FY2025: 1.2 | Unit: thousands"), [["customer_count",1200,"count","FY2025"]]);
  assert.deepEqual(facts("| Metric | FY2025 | Unit |\n| Gross margin | 58 | % |\n| Customers | 212 | count |"), [
    ["gross_margin",58,"percent","FY2025"], ["customer_count",212,"count","FY2025"],
  ]);
});

test("Deal review preserves concentration evidence and blocks only a genuine discrepancy", async t => {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-customer-scope-"));
  const server = await buildServer(dir);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive:true, force:true, maxRetries:3 });
  });
  const actor = "Analyst";
  const request = async (path, payload) => {
    const reply = await server.inject({ url:"/v1/vc/" + path, method:payload ? "POST" : "GET", payload,
      headers:{ "x-proofdeck-client":"vc-web", "x-proofdeck-actor":actor } });
    assert.ok(reply.statusCode < 300, path + " " + reply.statusCode);
    return reply.json();
  };
  const { dealId } = await request("companies", { name:"Customer Scope", stage:"Seed", actor });
  const call = (path, payload) => request("deals/" + dealId + "/" + path, payload);
  async function upload(filename, text) {
    const file = await call("materials", { filename, uploadedBy:actor, contentBase64:Buffer.from(text).toString("base64") });
    assert.equal(file.processingStatus, "ready");
    await call("claims/analyze", { actor });
    await call("dd-requests/sync", {});
    await call("dd-risks/import", {});
  }
  const disclosure = "November 2026: 58% of revenue came from 5 customers.";
  await upload("Deck.md", disclosure);
  await upload("Ledger.md", "November 2026: 212 customers, including 5 enterprise clients.");
  const ws = await call("workspace");
  assert.ok(ws.evidence.some(e => e.quotedText === disclosure));
  assert.deepEqual(ws.conflicts, []);
  const review = await call("dd-workflow");
  assert.equal(review.requests.some(r => r.source === "conflict"), false);
  assert.equal(review.risks.length, 0);
  assert.equal(review.riskGate.gate, "clear");
  await upload("Recount.md", "November 2026: 198 customers.");
  const checked = await call("workspace");
  assert.deepEqual(checked.conflicts.map(c => c.metricKey), ["customer_count"]);
  assert.deepEqual(checked.conflicts[0].members.map(m => m.normalizedValueNumeric).sort((a,b) => a-b), [198,212]);
  assert.equal((await call("dd-workflow")).riskGate.gate, "blocked");
});
