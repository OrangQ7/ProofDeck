import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import ExcelJS from "exceljs";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractAllClaimFields, updateExtractionContext } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { extractDealProfile } from "../apps/gateway/src/modules/vc-screening/deal-profile.ts";

const facts = (text, ctx={}) => extractAllClaimFields(text, ctx).filter(f => f.metricKey).map(f => [
  f.metricKey, f.normalizedValueNumeric, f.normalizedUnit, f.periodLabel,
]);
const profile = text => extractDealProfile(text,"pitch-deck.md");
const cols = {yearColumns:["2026","2025"]};

async function scenario(t, name, stage="Seed") {
  const dir = await mkdtemp(join(tmpdir(),"proofdeck-source-fidelity-"));
  let app;
  t.after(async()=>{ await app?.close(); await rm(dir,{recursive:true,force:true}); });
  app=await buildServer(dir,true);
  const call=async(url,payload)=>{
    const r=await app.inject({url,method:payload?"POST":"GET",payload,headers:{"x-proofdeck-client":"vc-web"}});
    assert.ok(r.statusCode<300,r.statusCode+" "+url+" "+r.body.slice(0,220));
    return r.json();
  };
  const {dealId}=await call("/v1/vc/companies",{name,stage,actor:"Audit"});
  const p="/v1/vc/deals/"+dealId;
  const upload=(filename,body)=>call(p+"/materials",{filename,uploadedBy:"Audit",contentBase64:Buffer.from(body).toString("base64")});
  const analyze=()=>call(p+"/claims/analyze",{actor:"Audit"});
  return {call:path=>call(p+path),upload,analyze};
}

test("A workbook's metric and labeled fiscal or month columns reach the decision sheet", async t => {
  assert.deepEqual(facts("Metric: ARR | FY2025: £1.2m"), [["arr",1_200_000,"GBP/year","FY2025"]]);
  assert.deepEqual(facts("Metric: ARR | FY2025: £1.2m | FY2024: £980k"),[
    ["arr",1_200_000,"GBP/year","FY2025"],["arr",980_000,"GBP/year","FY2024"],
  ]);
  assert.deepEqual(facts("Metric: MRR | 2025-12: £100k"), [["mrr",100_000,"GBP/month","2025-12"]]);
  assert.deepEqual(facts("Metric: ARR | Unit: £k | FY2025: 1200"), [["arr",1_200_000,"GBP/year","FY2025"]]);
  const book=new ExcelJS.Workbook();
  const sheet=book.addWorksheet("Company metrics");
  sheet.addRows([["Metric","Unit","FY2025"],["ARR","GBP",1_200_000]]);
  const app=await scenario(t,"Synthetic Estuary Metrics Ltd");
  const mat=await app.upload("audit-metrics.xlsx",Buffer.from(await book.xlsx.writeBuffer()));
  assert.equal(mat.processingStatus,"ready");
  await app.analyze();
  const {claims}=await app.call("/claim-intelligence");
  const hit=claims.find(c=>c.metricKey==="arr");
  assert.equal(hit.normalizedValueNumeric,1_200_000);
  assert.match(hit.evidence[0].locationValue,/Company metrics!A2:C2/);
  assert.equal((await app.call("/valuation")).input.currentArr,1.2);
});

test("A missing historical table cell never erases or moves the explicitly reported year", () => {
  assert.deepEqual(facts("Revenue (£m) 2.5 —",cols),[["revenue",2_500_000,"GBP","2026"]]);
  assert.deepEqual(facts("Revenue (£m) — 1.6",cols),[["revenue",1_600_000,"GBP","2025"]]);
  assert.deepEqual(facts("ARR (GBP'000) (n/a) 1200",cols),[["arr",1_200_000,"GBP/year","2025"]]);
  for(const blank of ["—",""]) assert.deepEqual(facts("| £m | 2026 | 2025 |\n|---|---|---|\n| Revenue | "+blank+" | 1.6 |"),[["revenue",1_600_000,"GBP","2025"]]);
});

test("Each explicit currency in a comparative statement takes precedence for its own cell", () => {
  assert.deepEqual(facts("Revenue €1,600,000 £2,500,000",cols),[
    ["revenue",1_600_000,"EUR","2026"],["revenue",2_500_000,"GBP","2025"],
  ]);
  assert.deepEqual(facts("| Metric | 2026 | 2025 |\n|---|---|---|\n| Revenue | €1,600,000 | £2,500,000 |"),[
    ["revenue",1_600_000,"EUR","2026"],["revenue",2_500_000,"GBP","2025"],
  ]);
});

test("A statement scale without currency never justifies guessing USD or CNY", () => {
  assert.deepEqual(facts("Revenue 2.5 1.6",updateExtractionContext(cols,"(In millions)")),[
    ["revenue",2_500_000,"currency_unspecified","2026"],["revenue",1_600_000,"currency_unspecified","2025"],
  ]);
  assert.deepEqual(facts("营业收入 25000 16000",cols),[
    ["revenue",25_000,"currency_unspecified","2026"],["revenue",16_000,"currency_unspecified","2025"],
  ]);
  assert.deepEqual(facts("Revenue 2.5 1.6",updateExtractionContext(cols,"(In millions of USD)")),[
    ["revenue",2_500_000,"USD","2026"],["revenue",1_600_000,"USD","2025"],
  ]);
});

test("A percentage change is not the level of gross margin or retention", () => {
  for(const line of ["FY2025 gross margin increased from 31% to 47%.","FY2025 gross margin rose 15% to 47%.","FY2025 gross margin fell by 9 percentage points to 47%."]) {
    assert.deepEqual(facts(line),[["gross_margin",47,"percent","FY2025"]],line);
  }
  assert.deepEqual(facts("Net revenue retention declined by 9 percentage points to 98% in FY2025"),[["net_revenue_retention",98,"percent","FY2025"]]);
  assert.deepEqual(facts("2025年毛利率由32%升至38%"),[["gross_margin",38,"percent","2025"]]);
  assert.deepEqual(facts("FY2025 gross margin increased by 15%."),[]);
  assert.deepEqual(facts("FY2025 gross margin was 51%, 3 pp down year-on-year."),[["gross_margin",51,"percent","FY2025"]]);
});

test("Per-customer recurring amounts are not the company's recurring revenue", () => {
  for(const line of ["Average ARR per customer was £80k in FY2025.","Our customers spend an average of £75k in ARR as of January 2026.","2025年客户平均ARR为8万元人民币。","FY2025 MRR per customer £6250."])
    assert.deepEqual(facts(line),[],line);
  assert.deepEqual(facts("Average customer ARR £80k, total ARR £1.6m in FY2025."),[["arr",1_600_000,"GBP/year","FY2025"]]);
  assert.deepEqual(facts("FY2025 total ARR £1.6m, average MRR per customer £6000"),[["arr",1_600_000,"GBP/year","FY2025"]]);
});

test("The addressable market is not a list of paying customers", () => {
  for(const line of ["The addressable market has 38,000 customers in FY2025.","TAM: 38,000 paying customers.","市场潜在客户数：3000家。"])
    assert.deepEqual(facts(line),[],line);
  assert.deepEqual(facts("We have 85 paying customers out of a total market of 40,000 customers in FY2025."),[["customer_count",85,"count","FY2025"]]);
  assert.deepEqual(facts("TAM: 38,000 potential customers, currently 85 paying customers."),[["customer_count",85,"count","unspecified"]]);
});

test("Headcount and paying-customer ranges are not exact measurements", () => {
  for(const line of ["FY2025 customer count between 120 and 150 paying customers.","FY2025 we had 120–150 paying customers.","2025年付费客户120至150家。","FY2025 employees 100–120","FY2025 customer count 120–150"])
    assert.deepEqual(facts(line),[],line);
  assert.deepEqual(facts("FY2025 had 150 paying customers and 100 employees."),[
    ["customer_count",150,"count","FY2025"],["headcount",100,"count","FY2025"],
  ]);
});

test("Issuer labels retain legal-name commas and drop explanatory aliases", () => {
  assert.equal(profile("Company name: Osprey Solar, Inc.").name,"Osprey Solar, Inc.");
  assert.equal(profile("公司名称：杭州珊桥科技有限公司，以下简称“珊桥科技”").name,"杭州珊桥科技有限公司");
});

test("A confidentiality stamp or deck heading is not the issuer name", () => {
  assert.equal(profile("Confidential and Proprietary\nOrchard Relay Ltd\nFY2026 Investor Introduction").name,"Orchard Relay Ltd");
  assert.equal(profile("Private & Confidential\nMapleline AI\nPrepared April 2026").name,"Mapleline AI");
  assert.equal(profile("Management presentation\nDovecote Solar Ltd\nApril 2026 Investor Introduction").name,"Dovecote Solar Ltd");
});

test("Full-width digits and thin-space thousands keep the numerical value in the quotation", () => {
  assert.deepEqual(facts("FY2025 ARR １，２００，０００英镑"),[["arr",1_200_000,"GBP/year","FY2025"]]);
  assert.deepEqual(facts("２０２５年营业收入１．５亿元"),[["revenue",150_000_000,"CNY","2025"]]);
  assert.deepEqual(facts("FY2025 total revenue £1\u202f234\u202f567"),[["revenue",1_234_567,"GBP","FY2025"]]);
  assert.deepEqual(facts("2025年营收1亿元，2026年预计营收2亿元。"),[["revenue",100_000_000,"CNY","2025"]]);
});

test("Market or office text before a headquarters clause does not change domicile", () => {
  assert.equal(profile("Settler Ltd\nUS market | HQ: Singapore").geography,"Singapore");
  assert.equal(profile("Settler Ltd\nChina operations. Singapore HQ").geography,"Singapore");
  assert.equal(profile("Settler Ltd\nCustomers in China; headquartered in London.").geography,"United Kingdom");
  assert.equal(profile("Settler Ltd\nA customer HQ: Singapore").geography,null);
  assert.equal(profile("Settler Ltd\nHead office: London, UK.").geography,"United Kingdom");
});

test("Same-month seed and pre-seed raises are separate financing rounds", async t=>{
  const app=await scenario(t,"Synthetic Ladder Systems");
  await app.upload("Pre-seed.md","January 2025: £1.0m Pre-seed round");
  await app.upload("Seed.md","January 2025: £2.0m Seed round");
  await app.analyze();
  assert.deepEqual((await app.call("/claim-intelligence")).conflicts.filter(c=>c.status==="open"),[]);
  await app.upload("Seed auditor.md","January 2025: £2.1m Seed round");
  await app.analyze();
  const open=(await app.call("/claim-intelligence")).conflicts.filter(c=>c.status==="open");
  assert.equal(open.length,1);
  assert.deepEqual(open[0].members.map(m=>m.normalizedValueNumeric).sort(),[2_000_000,2_100_000]);
});

test("A disclosed post-money number does not conceal a genuine pre-money disagreement", async t=>{
  const app=await scenario(t,"Synthetic Ternhill Solutions");
  await app.upload("Primary.md","FY2025 pre-money valuation £8m | post-money valuation £10m");
  await app.upload("Terms supplement.md","FY2025 pre-money valuation £9m");
  await app.analyze();
  const open=(await app.call("/claim-intelligence")).conflicts.filter(c=>c.status==="open");
  assert.equal(open.length,1);
  assert.deepEqual(open[0].members.map(m=>m.normalizedValueNumeric).sort(),[8_000_000,9_000_000]);
  assert.ok(open[0].members.every(m=>m.evidence.length));
});

test("Mentioning a past tender does not suppress a separate current primary financing", () => {
  const p=profile("Baywick Software\nFirst completed a secondary tender offer. We are raising a £5m Series A round.");
  assert.equal(p.stage,"Series A");
  assert.deepEqual(p.roundSize,{amount:5_000_000,currency:"GBP"});
  const history=profile("Baywick Software\nWe completed a £2m secondary tender offer. The Series A took place last year.");
  assert.equal(history.stage,null);
  assert.equal(history.roundSize,null);
});
