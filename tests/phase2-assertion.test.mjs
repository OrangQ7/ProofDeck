import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import { normalizeFinancialTables } from "../apps/gateway/src/modules/vc-screening/financial-tables.ts";

// Use the same validation path as both model responses and reviewer replacements.
function check(analysis, passages, options = {}) {
  const sent = new Map(passages.map((text, i) => {
    const ref = "E" + i;
    return [ref,{ ref, text, item:{ id:ref, materialId:"report", materialTitle:"Report", locationValue:"1", locationType:"page",sourceVersionId:"version",aiProcessingAllowed:true } }];
  }));
  const sources = [...sent.keys()].map((ref,i)=>options.quotes?.[i] ? {ref,quote:options.quotes[i]} : {ref,whole:true});
  const financialRows = options.table ? normalizeFinancialTables([...sent.values()]).facts : undefined;
  if (options.table) assert.ok(financialRows.length);
  const [row] = validateRows([{kind:"answer",analysis,verify:options.verify ?? "Check the original report.",sources}],{sent,mode:"ask",financialRows});
  return row.code ?? null;
}

const grant = "Grantees : 147 employees of the Group, all of whom are eligible participants pursuant to the 2021 Plan";
test("The recipient count cannot certify group headcount in either language", () => {
  for (const wrong of ["集团员工总数为147人","公司有147名员工。","The Group has 147 employees.","Headcount: 147."]) {
    assert.equal(check(wrong,[grant]),"metric_mismatch",wrong);
  }
  assert.equal(check("集团向 147 名员工授予奖励。",[grant]),null);
  assert.equal(check("147 是本批获授员工人数。无法据此核实人员总数。",[grant]),null);
  assert.equal(check("The company granted options to 147 employees.",[grant]),null);
  assert.equal(check("员工总数为 302 人。",[grant,"The company employed 302 employees."]),null);
  assert.equal(check("员工总数为 321 人。",["321 employees received RSUs."],{quotes:["321 employees"]}),"metric_mismatch");
  assert.equal(check("集团有 82 名员工。",["本批限制性股票授予 82 名员工。"]), "metric_mismatch");
  assert.equal(check("集团有 82 名员工。",["The group hired 82 employees."]), "metric_mismatch");
  assert.equal(check("集团有 82 名员工。",["RSUs were issued to 82 employees under the plan."]), "metric_mismatch");
  assert.equal(check("集团有 82 名员工。",["公司有 82 名研发员工。"]), "metric_mismatch");
});

test("A digit from a percentage, shipment or term cannot stand in for customers", () => {
  const line = "Customer retention was 58% under a 5 year contract.";
  assert.equal(check("公司拥有5家客户。",[line]),"metric_mismatch");
  assert.equal(check("客户数为58家。",[line]),"unsupported_number");
  assert.equal(check("公司有5家客户。",[line],{quotes:["retention was 5"]}),"quote_mismatch");
  assert.equal(check("客户数为 638 家。",["Total shipments were 638 units."]),"metric_mismatch");
  assert.equal(check("公司有5家客户，留存率为58%。",[line,"We had 5 customers."]),null);
  assert.equal(check("留存率为58%。无法据此确认客户数。",[line]),null);
  assert.equal(check("客户数为58家。",["58 per cent of our customers are active."]),"unsupported_number");
  assert.equal(check("公司有5家客户。",["Our top 5 customers account for 58% of sales."]),"metric_mismatch");
  assert.equal(check("前5大客户贡献了58%的销售额。",["Our top 5 customers account for 58% of sales."]),null);
});

test("Magnitude, currency and signs must belong to the same evidence figure", () => {
  for (const [analysis,text] of [
    ["收入为 $10.","Revenue was $10 million."],
    ["收入为 $10 million.","Revenue was $10."],
    ["收入为 33 亿元。","收入为 33 千元。"],
    ["收入 2.9 亿美元。","Revenue was US$2.9 million."],
    ["营业收入 USD 21 million.","Revenue was HK$21 million."],
    ["Revenue was $7 million.","Revenue was C$7 million."],
    ["净利润为 108 万元。","净亏损为 108 万元。"],
    ["Operating cash flow was $3.1 million.","Operating cash flow of $(3.1) million."],
    ["净收入 15 万元。","净收入为 −15 万元。"],
    ["Operating income was $78 million.","Operating income was ($78 million)."],
  ]) assert.equal(check(analysis,[text]),"amount_mismatch",analysis);
  assert.equal(check("净利润为 RMB80.8 million（US$12.1 million）。",["Net income was RMB80.8 million (US$12.1 million)."]),null);
  assert.equal(check("净亏损 $4 million。",["Net income was ($4 million)."]),null);
  assert.equal(check("请核对财务附注。",["Revenue was $10 million."],{verify:"核查收入 $10 billion 的构成。"}),"amount_mismatch");
});

test("Clipped context cannot hide the reporting period or a magnitude", () => {
  for (const [analysis,text] of [
    ["全年收入 $52 million","Quarterly revenue was $52 million."],
    ["第三财季营收 $76 million","Second quarter revenue was $76 million."],
    ["2025年全年收入 $19 million","Revenue was $19 million for Q2 2025."],
    ["2026年第二季度收入 RMB15 million","Revenue was RMB15 million (US$2 million) for the third quarter of 2026."],
    ["FY2027 revenue $22 million","Q3 FY2027 revenue $22 million."],
    ["上半年收入 $6 million","Revenue was $6 million for the nine months ended October."],
  ]) assert.equal(check(analysis,[text]),"period_mismatch",analysis);
  assert.equal(check("全年营收 $19 million",["Q3 revenue was $19 million."], {quotes:["revenue was $19 million"]}),"period_mismatch");
  assert.equal(check("营收 $19 thousand",["Revenue was $19 million."], {quotes:["Revenue was $19"]}),"amount_mismatch");
  assert.equal(check("第三财季营收 $19 million",["Q3 FY2027 revenue was $19 million."]),null);
});

test("Bind ARR, contracts, GAAP, operating and cash-flow adjustments to their own lines", () => {
  for (const [analysis,text] of [
    ["ARR 为 $7 million","Contract value was $7 million."],
    ["ARR 为 $7 million","Monthly recurring revenue was $7 million."],
    ["ARR 为 $7 million","Contracted ARR was $7 million."],
    ["GAAP 净利润 $9 million","Net income was $9 million (non-GAAP)."],
    ["净利润 $9 million","Non-GAAP net income was $9 million."],
    ["营业收入 $3 million","Contract revenue was $3 million."],
    ["年度营业收入 700 万元","年化经常性收入 700 万元。"],
    ["Revenue was $9 million.","Total contract value was $9 million."],
    ["净新增 ARR 为 $6.2 billion","Annual recurring revenue was $6.2 billion."],
    ["GAAP经营利润为80万元","GAAP operating loss of 8 万元 and non-GAAP operating income of 80 万元."],
    ["非 GAAP 经营利润 $5 million","GAAP operating income of $5 million."],
    ["经营现金流为 $5 million","Free cash flow was $5 million."],
    ["期末现金余额 85 万元","期初现金余额 85 万元。"],
    ["营收 $12.1 million","Net income was RMB80.8 million (US$12.1 million)."],
    ["经营利润为 2,145","Stock-based compensation expense 2,145"],
    ["回购支出为 12,375","Less: Income tax refunds related to taxation (12,375)"],
  ]) assert.equal(check(analysis,[text]),"metric_mismatch",analysis);
  const adjustment="Less: Income tax refunds related to taxation (12,375)";
  assert.equal(check("加回所得税退款 12,375。",[adjustment]),"amount_mismatch");
  assert.equal(check("扣除所得税退款 12,375。",[adjustment]),null);
  assert.equal(check("回购支出 20,000。",["Share repurchases (20,000)"]),null);
  assert.equal(check("非 GAAP 经营利润为 80 万元。",["GAAP operating loss of 8 万元 and non-GAAP operating income of 80 万元."]),null);
});

test("Bind table cells jointly to the cited period, currency, scale, accounting basis and sign", () => {
  const lines = ["(USD in thousands)","Three Months Ended September 30, 2026 September 30, 2025","Non-GAAP operating income $251 (472)"];
  const probe = analysis => check(analysis,lines,{table:true});
  assert.equal(probe("2026年第三季度非 GAAP 经营利润为 $251 thousand。"),null);
  assert.equal(probe("2025年第三季度非 GAAP 经营亏损为 $472 thousand。"),null);
  assert.equal(probe("2025年第三季度非 GAAP 经营利润为 $251 thousand。"),"period_mismatch");
  assert.equal(probe("2025年第三季度，非 GAAP 经营利润为 $251 thousand。"),"period_mismatch");
  assert.equal(probe("For the quarter ended September 30, 2025, non-GAAP operating income was $251 thousand."),"period_mismatch");
  assert.equal(probe("2026年第二季度非 GAAP 经营利润为 $251 thousand。"),"period_mismatch");
  assert.equal(probe("2026年全年非 GAAP 经营利润为 $251 thousand。"),"period_mismatch");
  assert.equal(probe("2026年第三季度非 GAAP 经营利润为 $251 million。"),"amount_mismatch");
  assert.equal(probe("2026年第三季度非 GAAP 经营利润为 $251。"),"amount_mismatch");
  assert.equal(probe("2026年第三季度非 GAAP 经营利润为 251 千元。"),"amount_mismatch");
  assert.equal(probe("2025年第三季度非 GAAP 经营利润为 $472 thousand。"),"amount_mismatch");
  assert.equal(probe("2026年第三季度 GAAP 经营利润为 $251 thousand。"),"metric_mismatch");
  assert.equal(probe("2026年第三季度经营利润为 $251 thousand。"),"metric_mismatch");
});

test("Repeated magnitudes do not allow mixing a sign from one column with a date from another", () => {
  const lines = ["(USD in millions)","Three Months Ended September 30, 2026 September 30, 2025","Operating income $251 (251)"];
  assert.equal(check("2026年第三季度经营亏损为 $251 million。",lines,{table:true}),"amount_mismatch");
  assert.equal(check("2025年第三季度经营亏损为 $251 million。",lines,{table:true}),null);
});
