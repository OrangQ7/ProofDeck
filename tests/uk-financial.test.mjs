import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractDealProfile } from "../apps/gateway/src/modules/vc-screening/deal-profile.ts";
import { extractAllClaimFields, updateExtractionContext } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { extractQuotedTransaction, originalTransaction } from "../apps/gateway/src/modules/vc-screening/transaction-terms.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const meridian = [
  "# Meridian Software Ltd",
  "HQ: London, UK",
  "31 March 2026 ARR £1.2m",
  "85 paying customers",
  "£2m seed round at £8m pre-money",
].join("\n\n");
const deal = { stage: "Seed", companyName: "Meridian Software Ltd" };
const profile = text => extractDealProfile(text, "deck.md");
const facts = (text, ctx = {}) => extractAllClaimFields(text, ctx)
  .filter(f => f.metricKey)
  .map(f => [f.metricKey, f.normalizedValueNumeric, f.normalizedUnit, f.periodLabel]);
const evidence = quotedText => [{ id: "e1", quotedText, materialTitle: "Meridian.md", locationValue: "4" }];

test("UK cover keeps legal name, location and round independent of ARR", () => {
  const p = profile(meridian);
  assert.equal(p.name, deal.companyName);
  assert.equal(p.geography, "United Kingdom");
  assert.equal(p.stage, "Seed");
  assert.deepEqual(p.roundSize, { amount: 2_000_000, currency: "GBP" });
  assert.equal(profile("Meridian Software Ltd\nLondon, United Kingdom / B2B AI / Seed").geography, "United Kingdom");
  assert.equal(profile("Meridian Software Ltd is a London-based software firm.").geography, "United Kingdom");
  assert.equal(profile("# Meridian Software Ltd\nRegistered office: Edinburgh, Scotland").geography, "United Kingdom");
  assert.equal(profile("# Meridian Software Ltd\nOur customers:\nExample Retail plc").name, deal.companyName);
});

test("A UK customer or Canadian London is not evidence of a UK head office", () => {
  for (const line of ["Customers in London, UK", "Our clients have HQ in London, UK", "HQ: London, Ontario, Canada"]) {
    assert.notEqual(profile("# Meridian Software Ltd\n" + line).geography, "United Kingdom", line);
  }
});

test("Day-first dates do not turn the day into a run rate", () => {
  for (const line of ["31 March 2026 ARR £1.2m", "As at 31/03/2026, ARR GBP 1,200,000", "ARR £1.2m as at 5/03/2026"]) {
    assert.deepEqual(facts(line), [["arr", 1_200_000, "GBP/year", "2026-03"]], line);
  }
  assert.deepEqual(facts("31st March 2026 MRR £100k"), [["mrr", 100_000, "GBP/month", "2026-03"]]);
  assert.deepEqual(facts("31 December 2026 ARR £1.2m"), [["arr", 1_200_000, "GBP/year", "2026-12"]]);
});

test("Sterling turnover distinguishes annual accounts, shorter reporting periods and staff changes", () => {
  assert.deepEqual(facts("Turnover for the year ended 31 March 2026 was £2m."), [["revenue", 2_000_000, "GBP", "2026"]]);
  assert.deepEqual(facts("Three months ended 31 March 2026, revenue £2m"), [["revenue", 2_000_000, "GBP", "2026-03-3M"]]);
  assert.deepEqual(facts("FY2025 turnover was £1.2m"), [["revenue", 1_200_000, "GBP", "FY2025"]]);
  assert.deepEqual(facts("Staff turnover cost £500k"), []);
});

test("UK financial statement columns and accounting negatives keep their scale", () => {
  const ctx = updateExtractionContext({}, "FY2026 FY2025");
  assert.deepEqual(facts("Turnover (£m) 2.5 1.6", ctx), [
    ["revenue", 2_500_000, "GBP", "FY2026"], ["revenue", 1_600_000, "GBP", "FY2025"],
  ]);
  assert.deepEqual(facts("Profit for the year (£’000) 125 (18)", ctx), [
    ["net_income", 125_000, "GBP", "FY2026"], ["net_income", -18_000, "GBP", "FY2025"],
  ]);
  assert.deepEqual(facts("ARR (GBPm) 1.2 0.8", ctx), [
    ["arr", 1_200_000, "GBP/year", "FY2026"], ["arr", 800_000, "GBP/year", "FY2025"],
  ]);
  assert.deepEqual(facts("Turnover 1,200 900", updateExtractionContext(ctx, "£’000")), [
    ["revenue", 1_200_000, "GBP", "FY2026"], ["revenue", 900_000, "GBP", "FY2025"],
  ]);
});

test("A shared sterling column heading also applies to Markdown tables", () => {
  assert.deepEqual(facts("| £m | 2026 | 2025 |\n|---|---|---|\n| Turnover | 2.5 | 1.6 |\n| Profit after tax | 1.2 | (0.5) |"), [
    ["revenue", 2_500_000, "GBP", "2026"], ["revenue", 1_600_000, "GBP", "2025"],
    ["net_income", 1_200_000, "GBP", "2026"], ["net_income", -500_000, "GBP", "2025"],
  ]);
});

test("One-line pitch separates ARR, customer count, round and pre-money", () => {
  const text = "ARR: £1.2m | 85 customers | Raising £2m at £8m pre-money";
  assert.deepEqual(profile(text).roundSize, { amount: 2_000_000, currency: "GBP" });
  assert.deepEqual(Object.fromEntries(facts(text).map(([k,v,u]) => [k,[v,u]])), {
    arr: [1_200_000, "GBP/year"], customer_count: [85, "count"],
    funding_raised: [2_000_000, "GBP"], valuation: [8_000_000, "GBP"],
  });
  assert.deepEqual(facts("Customers: 85"), [["customer_count", 85, "count", "unspecified"]]);
});

test("Seed terms support the pound sign, GBP, mn and clauses separated by commas", () => {
  for (const line of [
    "We are raising a £2.5m seed round at £8.5m pre-money.",
    "GBP 2.5m seed round at GBP 8.5m pre-money",
    "We are raising £2.5mn at £8.5mn pre-money",
    "Seed round: £2.5m, pre-money valuation: £8.5m.",
    "£2.5m seed financing at a pre-money valuation of £8.5m",
    "ARR £1.2m | 85 paying customers | £2.5m seed round at £8.5m pre-money",
    "Seed round £2.5m, cheque £500k; £8.5m pre-money.",
  ]) {
    assert.deepEqual(originalTransaction(evidence(line), deal), {
      round: { amount: 2_500_000, currency: "GBP", evidenceId: "e1" },
      pre: { amount: 8_500_000, currency: "GBP", evidenceId: "e1" },
    }, line);
  }
});

test("Ranges, customer lower bounds and post-money amounts are not exact seed terms", () => {
  for (const line of ["£2m–£3m seed round at £8m post-money", "Seed round: £2m to £3m", "£2m to £3m seed round"]) {
    assert.equal(profile(line).roundSize, null, line);
    assert.deepEqual(originalTransaction(evidence(line), deal), { round: undefined, pre: undefined }, line);
  }
  for (const line of ["85+ paying customers", "Paying customers: 85+", "Over 85 paying customers", "£1.2m+ ARR", "ARR: GBP 1.2m to GBP 1.5m"]) {
    assert.deepEqual(facts(line), [], line);
  }
});

test("Only explicit current fundraising terms in the selected currency enter the model", () => {
  const current = evidence("We are raising a £2m seed round at £8m pre-money.");
  assert.equal(extractQuotedTransaction(current, "GBP").roundRaiseAmount.amount, 2);
  assert.equal(extractQuotedTransaction(current, "GBP").askingPreMoney.amount, 8);
  assert.equal(extractQuotedTransaction(current, "USD").roundRaiseAmount, undefined);
  assert.equal(extractQuotedTransaction(current, "USD").askingPreMoney, undefined);
  const direct = evidence("£2m seed round at £8m pre-money");
  assert.equal(extractQuotedTransaction(direct, "GBP").roundRaiseAmount.amount, 2);
  assert.equal(extractQuotedTransaction(direct, "USD").roundRaiseAmount, undefined);
  assert.equal(extractQuotedTransaction(evidence("£2m seed round closed last year."), "GBP").roundRaiseAmount, undefined);
  assert.equal(extractQuotedTransaction(evidence("£2m–£3m seed round."), "GBP").roundRaiseAmount, undefined);
  assert.equal(extractQuotedTransaction([...direct, ...evidence("£3m seed round")], "GBP").roundRaiseAmount, undefined);
  const prior = evidence("We closed a £2m seed round.");
  assert.equal(originalTransaction(prior, deal).round.amount, 2_000_000);
  assert.equal(extractQuotedTransaction(prior, "GBP").roundRaiseAmount, undefined);
});

test("A USD fund retains the source GBP without making an implicit FX conversion", t => importMeridian(t, false));
test("A UK fund models the disclosed £2m round separately from its £1m cheque", t => importMeridian(t, true));

async function importMeridian(t, uk) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-uk-"));
  const server = await buildServer(dir, uk);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const request = async (url, payload) => {
    const response = await server.inject({
      method: payload ? "POST" : "GET", url, payload, headers: { "x-proofdeck-client": "vc-web" },
    });
    assert.ok(response.statusCode < 300, url + " " + response.body.slice(0, 200));
    return response.json();
  };
  const file = { filename: "Meridian.md", contentBase64: Buffer.from(meridian).toString("base64") };
  const preview = await request("/v1/vc/imports/profile-preview", file);
  assert.equal(preview.name, deal.companyName);
  assert.equal(preview.geography, "United Kingdom");
  assert.deepEqual(preview.roundSize, { amount: 2_000_000, currency: "GBP" });
  const { dealId } = await request("/v1/vc/companies", {
    name: preview.name, stage: preview.stage, requestedCheckSize: 1_000_000, actor: "Test",
  });
  const base = "/v1/vc/deals/" + dealId;
  await request(base + "/materials", { ...file, uploadedBy: "Test" });
  await request(base + "/claims/analyze", { actor: "Test" });
  const workspace = await request(base + "/workspace");
  const valuation = await request(base + "/valuation");
  assert.equal(workspace.operatingFacts.find(f => f.metric === "customer_count").amount, 85);
  assert.equal(workspace.originalTransaction.pre.currency, "GBP");
  assert.equal(workspace.originalTransaction.round.currency, "GBP");
  const { input } = valuation;
  const memo = buildMarkdownMemo("en", workspace, null, valuation.output);
  assert.equal(input.currency, uk ? "GBP" : "USD");
  if (!uk) {
    assert.equal(input.arrBasis.kind, "fx_missing");
    assert.equal(input.arrBasis.originalCurrency, "GBP");
    assert.equal(input.arrBasis.originalAmount, 1_200_000);
    assert.equal(input.transactionSources.askingPreMoney.kind, "assumption");
    assert.equal(input.transactionSources.roundRaiseAmount.kind, "assumption");
  } else {
    assert.equal(input.currentArr, 1.2);
    assert.equal(input.askingPreMoney, 8);
    assert.equal(input.roundRaiseAmount, 2);
    assert.equal(input.investmentAmount, 1);
    assert.equal(input.transactionSources.roundRaiseAmount.kind, "company_stated");
    assert.equal(input.transactionSources.roundRaiseAmount.evidenceId, workspace.originalTransaction.round.evidenceId);
    assert.equal(input.transactionSources.investmentAmount.kind, "deal_check");
    assert.match(memo, /Total raise GBP 2M/);
    assert.match(memo, /Fund cheque GBP 1M/);
    assert.match(memo, /Post-money GBP 10M/);
    assert.match(memo, /Fund entry ownership 10%/);
  }
  assert.match(memo, /8,000,000 GBP/);
  assert.match(memo, /2,000,000 GBP/);
  assert.doesNotMatch(memo, /(?:8,000,000|2,000,000|1,200,000) USD/);
}
