import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";

function issue(analysis, lines, quote) {
  const sent = new Map([lines].flat().map((text, i) => {
    const ref = "E" + i;
    const item = {id:ref, materialId:"brief", materialTitle:"Brief.pdf", sourceVersionId:"version",
      locationType:"page", locationValue:"4", quotedText:text, aiProcessingAllowed:true};
    return [ref,{ref,text,item}];
  }));
  const sources = Array.from(sent.keys(), ref => quote ? {ref,quote} : {ref,whole:true});
  const [row] = validateRows([{kind:"answer",analysis,verify:"Check the original.",sources}],{mode:"ask",sent});
  return row.code ?? null;
}

test("Verbatim snippets cannot reverse an issuer's denial, including just outside the quote", () => {
  for (const [claim, source, quote] of [
    ["公司已实现盈利。","The company has not yet achieved profitability.","achieved profitability"],
    ["The company is now profitable.","公司尚未实现盈利。"],
    ["公司仍未实现盈利。","The company is profitable."],
    ["公司已签署正式合同。","The group has not entered into a binding contract.","entered into a binding contract"],
    ["The company signed a definitive agreement.","公司尚未签订正式协议。"],
    ["合同已签署。","The contract has not yet been signed."],
    ["公司已经回款。","Payment has not yet been received."],
    ["We received payment.","客户货款尚未到账。"],
  ]) assert.equal(issue(claim,source,quote),"negation_mismatch",claim);
});

test("A separate hedge cannot cleanse false monetization claims, including zero revenue", () => {
  for (const [claim,source] of [
    ["广告收入已经实现。","The company has not generated any revenue since inception."],
    ["公司已有稳定收入。后续续约尚未核实。","No revenue since inception."],
    ["The company generates recurring revenue.","本期未确认收入。"],
    ["公司已经产生收入。","As of December 31, 2016, the Company has recognized $0 in revenue."],
    ["The company has stable revenue.","本期确认收入为零。"],
    ["公司已确认收入。","Revenue was $0."],
  ]) assert.equal(issue(claim,source),"no_revenue",claim);
  assert.equal(issue("公司已确认收入。","Revenue was $0.7 million."),null);
  assert.equal(issue("公司已确认收入。","No revenue growth was recorded. Revenue was $1 million."),null);
});

test("Keep questions, qualified statements and matching disclosures", () => {
  const source="We have not yet achieved profitability.";
  for (const text of ["公司尚未实现盈利。","公司是否已实现盈利？","The company is now profitable?", "无法确认公司已经盈利。","If demand strengthens, the company could become profitable."]) {
    assert.equal(issue(text,source),null,text);
  }
  assert.equal(issue("未实现盈利，但公司已经回款。",[source,"The company received payment."]),null);
  assert.equal(issue("公司尚无收入。","No revenue since inception."),null);
  assert.equal(issue("公司已经回款。","The company has received payment."),null);
});

test("Distinguish guidance from realized amounts and planned milestones", () => {
  for (const [claim,source] of [
    ["第一季度营收达到 120 万元。","一季度收入预计为 120 万元。"],
    ["Revenue was $2 million.","Revenue guidance is $2 million."],
    ["Revenue reached $2 million.","收入目标为 $2 million。"],
    ["本季营收为 $5 million。","Revenue $5 million (forecast)."],
    ["公司已实现盈利。","Management expects to be profitable next quarter."],
    ["公司已签订合同。","The group plans to sign a contract."],
  ]) assert.equal(issue(claim,source),"forecast_as_actual",claim);
  assert.equal(issue("公司已实现盈利。","It remains unclear whether the group is profitable."),"unconfirmed_as_fact");
  const line="Revenue guidance is $2 million.";
  assert.equal(issue("预计收入为 $2 million。",line),null);
  assert.equal(issue("Revenue was $2 million?",line),null);
  assert.equal(issue("是否已经实现收入 $2 million？",line),null);
  assert.equal(issue("Revenue was $2 million.",[line,"Revenue was $2 million."]),null);
});

test("Bind an unchanged percentage to the correct margin, growth or retention measure", () => {
  for (const [claim,source] of [
    ["毛利率为 26%。","Revenue rose 26% year over year."],
    ["营业收入增长 43%。","Gross margin was 43%."],
    ["Customer retention was 75%.","客户流失率为 75%。"],
    ["客户留存率为 58%。","Our top 5 customers account for 58% of sales."],
    ["毛利率为 19%。","The company reported a 19% increase in revenue."],
  ]) assert.equal(issue(claim,source),"metric_mismatch",claim);
  assert.equal(issue("营业收入增长 26%。","Revenue rose 26% year over year."),null);
  assert.equal(issue("客户留存率为 75%。","Customer retention rate was 75%."),null);
  assert.equal(issue("毛利率为 19%。","Gross margin increased by 19%."),"amount_mismatch");
  assert.equal(issue("毛利率为 19%。","Gross margin increased to 19%."),null);
  assert.equal(issue("留存率增长 15%。","Customer retention was 15%."),"amount_mismatch");
});

test("Co-occurrence, reversed effects and unrelated attributions cannot prove a causal claim", () => {
  for (const [claim,source] of [
    ["提价直接导致营收增长。","Revenue grew while prices increased."],
    ["Prices drove revenue growth.",["Revenue rose this quarter.","Prices rose this quarter."]],
    ["Revenue growth was driven by higher prices.","Management attributed revenue growth to higher shipments."],
    ["价格上涨导致营收增长。","Higher prices drove margin growth."],
    ["销量增长导致营收下降。","Revenue growth was driven by increased shipments."],
    ["提价推动收入增长。","The revenue increase was not driven by higher prices."],
  ]) assert.equal(issue(claim,source),"unsupported_causality",claim);
  assert.equal(issue("管理层将收入增长归因于交付增加。","Management attributed revenue growth to higher shipments."),null);
  assert.equal(issue("提价是否导致收入增长？","Revenue grew and prices increased."),null);
  assert.equal(issue("Revenue growth may be driven by higher prices.","Revenue grew and prices increased."),null);
  assert.equal(issue("若提价导致收入增长，需进一步核对销量。","Revenue grew and prices increased."),null);
});
