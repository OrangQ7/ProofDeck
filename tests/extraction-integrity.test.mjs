import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractAllClaimFields, VcClaimService } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { extractDealProfile } from "../apps/gateway/src/modules/vc-screening/deal-profile.ts";
import { extractQuotedTransaction, originalTransaction, quotedAmounts, quotedFields } from "../apps/gateway/src/modules/vc-screening/transaction-terms.ts";
import { VcExternalDdService } from "../apps/gateway/src/modules/vc-screening/external-dd-service.ts";

const facts = text => extractAllClaimFields(text).filter(f => f.metricKey).map(f => [
  f.metricKey, f.normalizedValueNumeric, f.normalizedUnit, f.periodLabel,
]);
const source = quotedText => [{ id: "e1", materialTitle: "board pack.md", locationValue: "1", evidenceType: "founder_claim", quotedText }];
const profile = text => extractDealProfile(text, "pitch-deck.md");
const stage = { companyName: "Hawser Ops", stage: "Series A" };

test("Actually disclosed revenue does not disappear when the same line includes ARR or MRR", () => {
  const expected = [["arr", 1_200_000, "GBP/year", "FY2025"], ["revenue", 2_400_000, "GBP", "FY2025"]];
  for (const line of [
    "FY2025 ARR £1.2m | Revenue £2.4m",
    "FY2025 Revenue £2.4m | ARR £1.2m",
    "FY2025 ARR: £1.2m, revenue: £2.4m.",
    "FY2025 annual recurring revenue £1.2m, total revenue £2.4m.",
  ]) assert.deepEqual(facts(line), expected, line);
  assert.deepEqual(facts("2025年经常性收入120万英镑，营业收入240万英镑。"), [
    ["arr", 1_200_000, "GBP/year", "2025"], ["revenue", 2_400_000, "GBP", "2025"],
  ]);
  assert.deepEqual(facts("FY2025 MRR £100k, total revenue £2.4m."), [
    ["mrr", 100_000, "GBP/month", "FY2025"], ["revenue", 2_400_000, "GBP", "FY2025"],
  ]);
  assert.deepEqual(facts("FY2025 annual recurring revenue £1.2m"), [expected[0]]);
  assert.deepEqual(facts("我们2025年年度经常性收入120万英镑。"), [["arr", 1_200_000, "GBP/year", "2025"]]);
});

test("A disclosed zero is an operating result, not missing information or a numeric footnote", () => {
  assert.deepEqual(facts("FY2025 ARR £0"), [["arr", 0, "GBP/year", "FY2025"]]);
  assert.deepEqual(facts("FY2025 revenue GBP 0"), [["revenue", 0, "GBP", "FY2025"]]);
  assert.deepEqual(facts("FY2025 net income USD 0"), [["net_income", 0, "USD", "FY2025"]]);
  assert.deepEqual(facts("2025年营业收入0元"), [["revenue", 0, "CNY", "2025"]]);
  assert.deepEqual(facts("FY2025 revenue 0"), []);
  assert.deepEqual(facts("FY2025 revenue £0.32"), []);
});

test("Singapore dollar notation remains SGD in recurring revenue and deal terms", () => {
  assert.deepEqual(facts("November 2026 ARR S$1.2m"), [["arr", 1_200_000, "SGD/year", "2026-11"]]);
  assert.deepEqual(facts("November 2026 ARR SG$1.2m | Total revenue US$2.4m"), [
    ["arr", 1_200_000, "SGD/year", "2026-11"], ["revenue", 2_400_000, "USD", "2026-11"],
  ]);
  assert.deepEqual(facts("2025年营业收入240万新加坡元"), [["revenue", 2_400_000, "SGD", "2025"]]);
  const e = source("Raising S$2.5m at S$8.5m pre-money.");
  assert.equal(extractQuotedTransaction(e, "SGD").roundRaiseAmount.amount, 2.5);
  assert.equal(extractQuotedTransaction(e, "SGD").askingPreMoney.amount, 8.5);
  assert.equal(extractQuotedTransaction(e, "USD").askingPreMoney, undefined);
  assert.equal(originalTransaction(e, stage).pre.currency, "SGD");
});

test("An approximate fundraise or price remains a quotation, not an exact model input", () => {
  for (const line of [
    "投前估值约800万美元，本轮融资约200万美元。",
    "投前估值为约800万美元；本轮融资金额约为200万美元。",
    "Approximately £8m pre-money, raising about £2m.",
    "Pre-money valuation: roughly £8m; round size approximately £2m.",
  ]) {
    assert.deepEqual(facts(line), [], line);
    for (const ccy of ["USD", "GBP"]) assert.deepEqual(extractQuotedTransaction(source(line), ccy), { askingPreMoney: undefined, roundRaiseAmount: undefined }, line);
  }
  assert.deepEqual(quotedAmounts("本轮融资200万美元，后续另行确认", quotedFields.roundRaiseAmount), [{ amount: 2_000_000, currency: "USD", millions: 2 }]);
  assert.deepEqual(facts("投前估值800万美元，本轮融资200万美元。").map(f => f[1]).sort((a,b) => a-b), [2_000_000, 8_000_000]);
});

test("Declared company funding stage outranks mentions of other businesses' rounds", () => {
  assert.equal(profile("Sandquay Analytics\nFunding stage: Seed\nSenior team previously scaled companies through Series C rounds.").stage, "Seed");
  assert.equal(profile("澜涌机器人\n融资阶段：天使轮\n客户此前完成了D轮融资。").stage, "Seed");
  assert.equal(profile("Baylink\nFunding stage: Pre-A\nTeam includes five Series C investors.").roundName, "Pre-A");
  assert.equal(profile("Baylink\n融资阶段：B轮\nCompetitor has completed Series C.").stage, "Series B");
  assert.equal(profile("Harborhaze\nFunding stage: Series A+\nNew release").roundName, "A+");
});

test("Issuer-cover exchange codes classify listed companies before looking at financing history", () => {
  for (const badge of ["LSE: HWSR", "Ticker: HWSR (LSE)", "Nasdaq: HWSR", "Listed on Nasdaq: HWSR"]) {
    assert.equal(profile("Hawser Robotics Plc\n"+badge+"\nIn 2018 we secured Series A financing.").stage, "已上市", badge);
  }
  assert.equal(profile("Hawser Robotics Plc\nFunding stage: Seed\nOur biggest customer is HWSR (LSE).").stage, "Seed");
});

test("Current direct Series rounds supply their stated primary raise, not an assumed cheque", () => {
  for (const line of ["£2.5m Series A round at £8.5m pre-money", "Series A round: £2.5m; pre-money valuation: £8.5m"]) {
    assert.equal(extractQuotedTransaction(source(line), "GBP").roundRaiseAmount?.amount, 2.5, line);
    assert.equal(originalTransaction(source(line), stage).round?.amount, 2_500_000, line);
    assert.equal(originalTransaction(source(line), {...stage, stage:"Series B"}).round, undefined, line);
  }
  assert.equal(extractQuotedTransaction(source("£2.5m Series A round closed last year."), "GBP").roundRaiseAmount, undefined);
  assert.equal(extractQuotedTransaction(source("Company lists £2.5m Series A preferred stock."), "GBP").roundRaiseAmount, undefined);
  assert.equal(extractQuotedTransaction(source("£2.5m–£3m Series A round at £8.5m pre-money."), "GBP").roundRaiseAmount, undefined);
});

test("Parenthesized accounting losses retain their sign without confusing metric units", () => {
  for(const line of ["FY2025 net income (£1.25m).", "Net income (£1.25m) in FY2025.", "FY2025 net income £(1.25m).", "FY2025 net loss (£1.25m)."]) {
    assert.deepEqual(facts(line), [["net_income", -1_250_000, "GBP", "FY2025"]], line);
  }
  assert.deepEqual(facts("FY2025 net income (GBP): 1.25m."), [["net_income", 1_250_000, "GBP", "FY2025"]]);
  assert.deepEqual(facts("2025年净利润为（120万元）"), [["net_income", -1_200_000, "CNY", "2025"]]);
});

test("A web search lead stays visible but cannot invent a blocking discrepancy or evidence coverage", async t => {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-extraction-qa-"));
  let app, db;
  t.after(async () => { db?.close(); await app?.close(); await rm(dir, {recursive:true, force:true}); });
  app = await buildServer(dir, true);
  db = new Database(join(dir,"vc-web.sqlite"));
  const call = async (url,payload) => {
    const r = await app.inject({ method: payload ? "POST" : "GET", url, payload, headers: { "x-proofdeck-client": "vc-web" }});
    assert.ok(r.statusCode < 300, url+" "+r.body.slice(0,300));
    return r.json();
  };
  const {dealId} = await call("/v1/vc/companies", {name:"Synthetic Inkbarrow Ltd", stage:"Seed", actor:"Audit"});
  const root = "/v1/vc/deals/" + dealId;
  const upload=async(filename,body)=>{
    await call(root+"/materials", {filename, contentBase64:Buffer.from(body).toString("base64"), uploadedBy:"Audit"});
    await call(root+"/claims/analyze", {actor:"Audit"});
  };
  await upload("official-deck.md","FY2025 ARR GBP 1,200,000.");
  const before = await call(root+"/claim-intelligence");
  const withStub = new VcExternalDdService(db, new VcClaimService(db), { fetchSignals:async () => [
    {workstream:"financial", title:"Unverified search result", url:"https://example.invalid/result", snippet:"FY2025 ARR GBP 5,200,000.", source:"duckduckgo"},
    {workstream:"team", title:"Unverified founder claim", url:"https://example.invalid/team", snippet:"Management team and founder bios.", source:"duckduckgo"},
  ]});
  await withStub.runExternalDd(dealId, "Audit");
  const scraped = await call(root+"/claim-intelligence");
  assert.ok(scraped.claims.some(c=>c.claimType==="inference"&&c.normalizedValueNumeric===5_200_000), "lead remains visible");
  assert.deepEqual(scraped.conflicts.filter(c=>c.status==="open"), []);
  assert.equal(scraped.unknownCount,before.unknownCount);
  const {input}=await call(root+"/valuation");
  assert.equal(input.currentArr,1.2);
  await upload("revised-account.md", "FY2025 ARR GBP 900,000.");
  const fresh=await call(root+"/claim-intelligence");
  assert.deepEqual(fresh.conflicts.filter(c=>c.status==="open").flatMap(c=>c.members.map(m=>m.normalizedValueNumeric)).sort((a,b)=>a-b),[900_000,1_200_000]);
});
