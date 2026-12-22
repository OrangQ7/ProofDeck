import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { VcEvidenceService } from "../apps/gateway/src/modules/vc-screening/evidence-service.ts";
import { extractAllClaimFields, updateExtractionContext } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";

const facts = (text, context) => extractAllClaimFields(text, context).filter(f => f.metricKey)
  .map(f => [f.metricKey, f.normalizedValueNumeric, f.normalizedUnit, f.periodLabel]);

test("A percentage is never a number of customers, including localized text and PDF spacing", () => {
  for (const text of [
    "Customers: 58%", "Customers: ５８％", "Customers: 5 8%", "客户数：5 8％", "58 percent of our customers use mobile",
    "58 per cent of paying customers recommend the service", "付费客户数：58 ％", "Customers: 58.4 percent",
    "百分之58的客户已续费", "客户数量 58‰", "Customers: 58 % YoY", "58% of 120 users are customers",
    "Our top 5 customers represent 58% of sales.", "前五大客户收入占比为58%。",
  ]) assert.deepEqual(facts(text), [], text);
  for(const text of [
    "58％的客户已付费，共212家客户", "Customers: 58%, total 212 customers", "付费客户达到58%，客户总数为212家。",
    "58 percent of our customers use mobile, out of 212 paying customers",
    "客户数58%，付费客户数212家", "We have 212 customers, of whom 58% renewed.",
  ]) assert.deepEqual(facts(text), [["customer_count",212,"count","unspecified"]],text);
});

test("Awards, hiring, and team subsets cannot stand in for workforce size", () => {
  for (const text of [
    "向147名员工授予限制性股票", "147名员工获得股权激励。", "147 employees received stock grants.",
    "Grantees : 147 employees of the Group, all of whom are eligible participants pursuant to the 2021 Plan",
    "Eligible participants: 92 employees of the group", "Award recipients: 61 employees",
    "获授人：213 名员工", "We awarded RSUs to 147 employees.", "Equity awards were granted to 147 new employees.",
    "RSUs were issued to 147 employees under our equity incentive plan.",
    "The company hired 147 employees.", "公司共有147名研发员工。", "147 employees participated in the survey.",
  ]) assert.deepEqual(facts(text), [], text);
  for (const text of [
    "Total employees: 1,259, including 147 employees who received share awards.",
    "公司员工总数为1259人，其中147名员工获得股权激励。",
    "向147名员工授予股票，公司共有1259名员工。", "We employ 1,259 employees who support customers.",
  ]) assert.deepEqual(facts(text),[["headcount",1259,"count","unspecified"]],text);
  for (const text of ["员工总数为2000，其中147名员工获授股权", "Our 2,000 employees include 147 employees who received stock awards"]) {
    assert.deepEqual(facts(text),[["headcount",2000,"count","unspecified"]],text);
  }
});

test("Contracted, adjusted and ordinary figures keep distinct scopes", () => {
  for (const text of [
    "Contract revenue $8.3 million", "合同收入1.6亿元", "Contracted ARR $2.4 million.",
    "Net income: $1.8 million (non-GAAP)", "Non-GAAP Revenue $10 million", "经调整净利润1.5亿元",
    "合同金额2亿元，ARR暂未披露", "ARR / contract value $2.5m", "Revenue and contract value $8m",
  ]) assert.deepEqual(facts(text), [], text);
  assert.deepEqual(facts("FY2025 ARR USD 3.4 million, revenue USD 1.2 million, contract value USD 5 million"),
    [["arr",3_400_000,"USD/year","FY2025"],["revenue",1_200_000,"USD","FY2025"]]);
  assert.deepEqual(facts("2025年ARR 110万元，营业收入90万元，合同金额300万元。"),
    [["arr",1_100_000,"CNY/year","2025"],["revenue",900_000,"CNY","2025"]]);
  assert.deepEqual(facts("FY2025 non-GAAP net income $9m, GAAP net income $2m."), [["net_income",2_000_000,"USD","FY2025"]]);
});

test("Quarter and half-year disclosures cannot become annual sales", () => {
  for (const [key,label] of [
    ["2025Q3","2025-Q3"], ["2025年三季度","2025-Q3"], ["2025 年第 3 季度","2025-Q3"],
    ["Q3 FY2025","FY2025-Q3"],["FY2025 Q3","FY2025-Q3"],["Q3 2025","2025-Q3"],
    ["2025年上半年","2025-H1"], ["H2 2025","2025-H2"], ["2025年前三季度","2025-YTD09"],
  ]) assert.deepEqual(facts(key+" 营业收入2.1亿元"), [["revenue",210_000_000,"CNY",label]],key);
  assert.deepEqual(facts("Q3 2025 Revenue $2m, FY2025 Revenue $9m"),[
    ["revenue",2_000_000,"USD","2025-Q3"],["revenue",9_000_000,"USD","FY2025"]]);
  assert.deepEqual(facts("Metric: Revenue | Unit: USD million | Q2 FY2025: 1.3 | FY2025: 7.6"),[
    ["revenue",1_300_000,"USD","FY2025-Q2"],["revenue",7_600_000,"USD","FY2025"]]);
});

test("Signs, magnitudes and currencies belong to individual measurements", () => {
  for (const [text,key,value,unit,period] of [
    ["FY2025 Revenue -$1.2m","revenue",-1_200_000,"USD","FY2025"],
    ["FY2025 Revenue ($1.2m)","revenue",-1_200_000,"USD","FY2025"],
    ["2025年营收-120万元","revenue",-1_200_000,"CNY","2025"],
    ["FY2025 net income -$2.3m","net_income",-2_300_000,"USD","FY2025"],
    ["FY2025 net income − £2.3m","net_income",-2_300_000,"GBP","FY2025"],
    ["FY2025 Revenue (USD millions) 2.34","revenue",2_340_000,"USD","FY2025"],
    ["2025年净利润为（120千元）","net_income",-120_000,"CNY","2025"],
  ]) assert.deepEqual(facts(text), [[key,value,unit,period]],text);
  assert.deepEqual(facts("FY2025 total revenue 1.2m, ARR USD 1.4m"),[
    ["arr",1_400_000,"USD/year","FY2025"],["revenue",1_200_000,"currency_unspecified","FY2025"]]);
  assert.deepEqual(facts("FY2025 ARR 1.2m | Revenue £500,000"),[
    ["arr",1_200_000,"currency_unspecified/year","FY2025"],["revenue",500_000,"GBP","FY2025"]]);
  assert.deepEqual(facts("Revenue (USD millions) 1.2, ARR (GBP thousands) 700"),[
    ["arr",700_000,"GBP/year","unspecified"],["revenue",1_200_000,"USD","unspecified"]]);
  assert.deepEqual(facts("Revenue: $1,23m"),[]);
  assert.deepEqual(facts("FY2025 ARR: USD (1.8m)"),[]);
  assert.deepEqual(facts("FY2025 Revenue CAD 1.5 million."),[["revenue",1_500_000,"CAD","FY2025"]]);
  assert.deepEqual(facts("2024年、2025年营业收入分别为-1.8亿元和−3.4亿元。"),[
    ["revenue",-180_000_000,"CNY","2024"],["revenue",-340_000_000,"CNY","2025"]]);
  assert.deepEqual(facts("净利润（万元）(85)"),[["net_income",-850_000,"CNY","unspecified"]]);
});

test("Negative recurring balances and ranges stay pending, never positive", () => {
  for (const text of ["November 2026 ARR: USD -100,000.", "October 2026 ARR $1m–$2m", "FY2025 ARR -£1.2m"]) {
    const [result] = extractAllClaimFields(text);
    assert.equal(result.normalizedValueNumeric,null,text);
    assert.match(result.normalizedValueText,/^待核实 \[arr\]/,text);
  }
  assert.equal(extractAllClaimFields("October 2026 ARR $1m–$2m")[0].periodLabel,"2026-10");
  assert.equal(extractAllClaimFields("October 2026 or November 2026 ARR $1m–$2m")[0].periodLabel,"unspecified");
});

test("Comparative tables do not infer a quarter and nine months from duplicated years", () => {
  const ambiguous = updateExtractionContext({unitHint:"USD thousands"},"2025 2024 2025 2024");
  assert.deepEqual(facts("Revenue 400 300 1100 900",ambiguous),[]);
  assert.deepEqual(facts("营业收入 5.2 4.8",updateExtractionContext({yearColumns:["2025","2024"]},"单位：人民币亿元")),
    [["revenue",520_000_000,"CNY","2025"],["revenue",480_000_000,"CNY","2024"]]);
  assert.deepEqual(facts("Revenue 2.4 2.1",updateExtractionContext({yearColumns:["2025","2024"]},"(Amounts in USD millions)")),
    [["revenue",2_400_000,"USD","2025"],["revenue",2_100_000,"USD","2024"]]);
});

async function appFor(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-phase2-extraction-"));
  const app = await buildServer(dir, true);
  const db = new Database(join(dir, "vc-web.sqlite"));
  t.after(async () => {db.close(); await app.close(); await rm(dir, {recursive:true,force:true});});
  const call = async (url,payload) => {
    const r = await app.inject({url,method:payload?"POST":"GET",payload,headers:{"x-proofdeck-client":"vc-web"}});
    assert.ok(r.statusCode<300,url+" "+r.body.slice(0,180)); return r.json();
  };
  const {dealId} = await call("/v1/vc/companies",{name:"Fictional Elmcourt",stage:"Seed",actor:"test"});
  const route = "/v1/vc/deals/"+dealId;
  const upload = (name,text) => call(route+"/materials",{filename:name,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:"test"});
  return {db,call,route,upload,dealId};
}

test("The database preserves duplicate PDF labels, page order, original IDs and analyst withdrawals", async t => {
  const {db,upload,dealId} = await appFor(t);
  await upload("stub.txt","Standalone text.");
  const {id} = db.prepare("SELECT sv.id FROM source_versions sv JOIN deal_materials dm ON sv.deal_material_id=dm.id WHERE dm.deal_id=?").get(dealId);
  db.prepare("UPDATE deal_materials SET material_type='pdf' WHERE deal_id=?").run(dealId);
  const refresh = db.prepare("UPDATE source_versions SET metadata=json_set(metadata,'$.parsedText',?) WHERE id=?");
  const service = new VcEvidenceService(db);
  const page = "## 第 21 页\n\nExpense\n\n100\n\nExpense\n\n90\n\nExpense\n\n80";
  refresh.run(page,id);
  await service.generateForSourceVersion(id);
  const labels = () => db.prepare("SELECT id,content_hash,block_index FROM evidence_items WHERE source_version_id=? AND quoted_text='Expense' AND disabled_at IS NULL ORDER BY block_index").all(id);
  const rows = labels();
  assert.deepEqual(rows.map(r=>r.block_index),[0,2,4]);
  assert.equal(rows[0].content_hash,createHash("sha256").update([id,"page","21","founder_claim","Expense"].join("\n")).digest("hex"));
  assert.equal((await service.generateForSourceVersion(id)).created,0);
  assert.deepEqual(labels(),rows);
  service.disable({evidenceId:rows[1].id,actor:"test",reason:"withdrawn"});
  refresh.run(page.replace("Expense","Section\n\nExpense"),id);
  await service.generateForSourceVersion(id);
  assert.deepEqual(labels(),[ {...rows[0],block_index:1},{...rows[2],block_index:5} ]);
});

test("Ambiguity is visible in the persisted claim; no customer or headcount conflict is manufactured", async t => {
  const {call,route,upload} = await appFor(t);
  await upload("source.txt", "Quarterly revenue in 2025 was $1.2m.\n\nFY2025 ARR 1.2 million.\n\nCustomers: 58％\n\nWe granted shares to 147 employees.");
  await upload("roster.txt","Customers: 251\n\nEmployees: 675");
  await call(route+"/claims/analyze",{actor:"test"});
  const {claims,conflicts} = await call(route+"/claim-intelligence");
  assert.deepEqual(conflicts.filter(c=>c.status==="open"),[]);
  assert.deepEqual(claims.filter(c=>c.metricKey==="customer_count").map(c=>c.normalizedValueNumeric),[251]);
  assert.deepEqual(claims.filter(c=>c.metricKey==="headcount").map(c=>c.normalizedValueNumeric),[675]);
  const review = claims.find(c=>c.claimText.includes("Quarterly revenue"));
  assert.equal(review.normalizedValueNumeric,null);
  assert.match(review.normalizedValueText,/^待核实 \[revenue\]/);
  assert.equal(review.verificationState,"unknown");
  assert.equal(review.evidence[0].quotedText,"Quarterly revenue in 2025 was $1.2m.");
  const arr = claims.find(c=>c.metricKey==="arr");
  assert.equal(arr.normalizedUnit,"currency_unspecified/year");
  assert.equal(arr.verificationState,"unknown");
});
