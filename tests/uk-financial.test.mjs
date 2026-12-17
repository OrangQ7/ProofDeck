import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractDealProfile } from "../apps/gateway/src/modules/vc-screening/deal-profile.ts";
import { extractAllClaimFields, updateExtractionContext, reportedStep } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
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

async function financialRequest(t, uk) {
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
  return request;
}

test("Missing amounts never borrow neighbouring figures from English or Chinese decks", () => {
  for (const line of [
    "ARR was not disclosed, revenue £2.4m.",
    "We did not disclose ARR, revenue was £2.4m.",
    "Annual recurring revenue (ARR): not available | Revenue £2.4m",
    "ARR: — | Revenue £2.4m",
  ]) assert.deepEqual(facts(line), [["revenue", 2_400_000, "GBP", "unspecified"]], line);
  assert.deepEqual(facts("ARR: n/a | MRR £100,000"), [["mrr", 100_000, "GBP/month", "unspecified"]]);
  assert.deepEqual(facts("MRR not available, ARR £1.2m"), [["arr", 1_200_000, "GBP/year", "unspecified"]]);
  assert.deepEqual(facts("ARR 尚未披露，本轮融资 200 万美元"), [["funding_raised", 2_000_000, "USD", "unspecified"]]);
  assert.deepEqual(facts("净利润暂未披露，营业收入16.99亿元"), [["revenue", 1_699_000_000, "CNY", "unspecified"]]);
  assert.deepEqual(facts("ARR - £1.2m"), [["arr", 1_200_000, "GBP/year", "unspecified"]]);
  assert.equal(extractAllClaimFields("ARR: not disclosed")[0].normalizedValueText, "ARR: not disclosed");
});

test("Two dated observations retain their own periods and currencies in either narrative order", () => {
  const expected = [["arr", 1_200_000, "GBP/year", "2025"], ["arr", 900_000, "USD/year", "2024"]];
  assert.deepEqual(facts("ARR grew from $900k in 2024 to £1.2m in 2025."), expected);
  assert.deepEqual(facts("ARR grew to £1.2m in 2025 from $900k in 2024."), expected);
  assert.deepEqual(facts("MRR increased from GBP 80k in FY2024 to GBP 100k in FY2025."), [
    ["mrr", 100_000, "GBP/month", "FY2025"], ["mrr", 80_000, "GBP/month", "FY2024"],
  ]);
  assert.deepEqual(facts("ARR rose from 900k in 2024 to £1.2m in 2025."), [
    ["arr", 1_200_000, "GBP/year", "2025"], ["arr", 900_000, "currency_unspecified/year", "2024"],
  ]);
  assert.deepEqual(facts("Revenue rose from £900k in 2024 to €1.2m in 2025."), [
    ["revenue", 1_200_000, "EUR", "2025"], ["revenue", 900_000, "GBP", "2024"],
  ]);
});

test("A missing ARR with disclosed MRR cannot depress the valuation basis twelvefold", async (t) => {
  const request = await financialRequest(t, true);
  const { dealId } = await request("/v1/vc/companies", { name: "Quayside Tools Ltd", stage: "Seed", actor: "Test" });
  const root = "/v1/vc/deals/" + dealId;
  const content = "Quayside Tools Ltd\n\nNovember 2026 ARR: n/a | MRR £100,000";
  await request(root + "/materials", {
    filename: "update.txt", contentBase64: Buffer.from(content).toString("base64"), uploadedBy: "Test",
  });
  await request(root + "/claims/analyze", { actor: "Test" });
  const { input } = await request(root + "/valuation");
  assert.equal(input.arrBasis.metric, "mrr");
  assert.equal(input.currentArr, 1.2);
  assert.deepEqual((await request(root + "/workspace")).conflicts, []);
});

async function importMeridian(t, uk) {
  const request = await financialRequest(t, uk);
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

test("A negative gross margin never becomes a profitable one in prose", () => {
  for (const quote of ["2025年毛利率为-12.5%", "2025 gross margin: −12.5%", "-12.5% gross margin in 2025"]) {
    assert.deepEqual(facts(quote), [["gross_margin", -12.5, "percent", "2025"]], quote);
  }
  assert.deepEqual(facts("Gross margin above 65%"), []);
  assert.deepEqual(facts("2025 gross margin: 12.5%"), [["gross_margin", 12.5, "percent", "2025"]]);
});

test("Month-first, ISO and Chinese dates inside a KPI never supply its amount", () => {
  for (const quote of ["ARR as of March 31, 2026 was £1.2m", "ARR as of Mar. 31st, 2026 was £1.2m", "ARR as of 2026-03-31 was £1.2m", "ARR 截至2026年3月31日为120万英镑"]) {
    assert.deepEqual(facts(quote), [["arr", 1_200_000, "GBP/year", "2026-03"]], quote);
  }
  assert.deepEqual(facts("Revenue for the year ended December 31, 2025 was $3.6 million"), [["revenue", 3_600_000, "USD", "2025"]]);
  assert.deepEqual(facts("Revenue for the three months ended December 31, 2025 was $3.6 million"), [["revenue", 3_600_000, "USD", "2025-12-3M"]]);
});

test("Chinese parallel statements honor the shared trailing scale, not just its currency", () => {
  const quote = "2023年至2025年营业收入分别为1.2、2.8、4.5亿元";
  assert.deepEqual(facts(quote), [
    ["revenue", 120_000_000, "CNY", "2023"], ["revenue", 280_000_000, "CNY", "2024"], ["revenue", 450_000_000, "CNY", "2025"],
  ]);
  assert.equal(reportedStep(quote, 120_000_000), 10_000_000);
  assert.deepEqual(facts("2024年、2025年归母净利润分别为-12.8及16.1万美元"), [
    ["net_income_parent", -128_000, "USD", "2024"], ["net_income_parent", 161_000, "USD", "2025"],
  ]);
  assert.deepEqual(facts("2024年、2025年营收分别为8000万元、1.2亿元"), [
    ["revenue", 80_000_000, "CNY", "2024"], ["revenue", 120_000_000, "CNY", "2025"],
  ]);
});

test("Non-sterling statement headings and Markdown tables keep their printed currency and scale", () => {
  const ctx = updateExtractionContext({}, "2026 2025");
  const amounts = [["revenue", 2_500_000, "EUR", "2026"], ["revenue", 1_600_000, "EUR", "2025"]];
  assert.deepEqual(facts("Revenue (€m) 2.5 1.6", ctx), amounts);
  assert.deepEqual(facts("Revenue 2.5 1.6", updateExtractionContext(ctx, "EUR m")), amounts);
  assert.deepEqual(facts("| €m | 2026 | 2025 |\n|---|---|---|\n| Revenue | 2.5 | 1.6 |"), amounts);
  assert.deepEqual(facts("| USD m | 2026 | 2025 |\n|---|---|---|\n| Revenue | 2.5 | 1.6 |"), [
    ["revenue", 2_500_000, "USD", "2026"], ["revenue", 1_600_000, "USD", "2025"],
  ]);
  assert.deepEqual(facts("Net income (EUR '000) 125 (18)", ctx), [
    ["net_income", 125_000, "EUR", "2026"], ["net_income", -18_000, "EUR", "2025"],
  ]);
});

test("An amount raised from customers and staff serving them are not customer counts", () => {
  assert.deepEqual(facts("We raised £1.2m from customers."), [["funding_raised", 1_200_000, "GBP", "unspecified"]]);
  assert.deepEqual(facts("We have 30 employees supporting customers."), [["headcount", 30, "count", "unspecified"]]);
  assert.deepEqual(facts("We received GBP 450,000 from our customers."), []);
  assert.deepEqual(facts("41 NHS and private clinic customers"), [["customer_count", 41, "count", "unspecified"]]);
  assert.deepEqual(facts("We raised £1.2m from 85 customers.").find(([key]) => key === "customer_count"), ["customer_count", 85, "count", "unspecified"]);
});

test("Guidance in either language remains source text instead of reported operating facts", () => {
  for (const quote of [
    "预计2026年营业收入1.5亿元", "2026年预计ARR增加至840万元，净利润1000万元", "预计2026年毛利率达66%",
    "预计2026年至2027年营业收入分别为1亿元、1.5亿元。", "Target gross margin: 82%", "The company expects gross margin of 78% in Q4 2026.",
    "2027 target: 125 paying customers",
  ]) {
    assert.deepEqual(facts(quote), [], quote);
    assert.equal(extractAllClaimFields(quote)[0].normalizedValueText, quote);
  }
  assert.deepEqual(facts("2025年营收1亿元；2026年预计营收1.5亿元"), [["revenue", 100_000_000, "CNY", "2025"]]);
  assert.deepEqual(facts("2025年营业收入1亿元，超过预期"), [["revenue", 100_000_000, "CNY", "2025"]]);
  assert.deepEqual(facts("2025 gross margin of 60% beat our original target."), [["gross_margin", 60, "percent", "2025"]]);
});

test("A forecast in a neighboring clause does not erase reported results", () => {
  assert.deepEqual(facts("FY2025 revenue was £2.4m, and we forecast FY2026 revenue of £3m."), [["revenue", 2_400_000, "GBP", "FY2025"]]);
  assert.deepEqual(facts("FY2025 revenue £2.4m, driven by three projects."), [["revenue", 2_400_000, "GBP", "FY2025"]]);
  assert.deepEqual(facts("2025年营业收入2.4亿元，预计2026年营业收入3亿元。"), [["revenue", 240_000_000, "CNY", "2025"]]);
  assert.deepEqual(facts("FY2025 gross margin was 43% while management projects FY2026 gross margin of 60%."), [["gross_margin", 43, "percent", "FY2025"]]);
  assert.deepEqual(facts("FY2026 revenue forecast is £3m, but actual FY2025 revenue was £2.4m."), [["revenue", 2_400_000, "GBP", "FY2025"]]);
  assert.deepEqual(facts("Revenue was £2.4m; our FY2026 forecast is £3m."), [["revenue", 2_400_000, "GBP", "unspecified"]]);
  assert.deepEqual(facts("ARR as of March 31, 2026 was £1.2m, but we expect ARR to reach £2m in FY2027."), [["arr", 1_200_000, "GBP/year", "2026-03"]]);
  assert.deepEqual(facts("2025年营业收入2.4亿元，2026年预计收入3亿元。"), [["revenue", 240_000_000, "CNY", "2025"]]);
  assert.deepEqual(facts("Our board projects FY2026 sales of £3m."), []);
  assert.deepEqual(facts("We expect FY2026 revenue of £3m, and FY2027 revenue of £4m."), []);
  assert.deepEqual(facts("2026年目标营业收入3亿元"), []);
});
