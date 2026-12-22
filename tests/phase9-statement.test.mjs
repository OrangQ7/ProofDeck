import { test } from "node:test";
import assert from "node:assert/strict";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";

// Reduced statement rows and offering terms. Exercise the same checks for the
// conclusion and for a number repeated in the proposed diligence question.
function check(source, analysis, verify = "Check the journal.") {
  const [p] = passages([{ id:"1", sourceVersionId:"v1", materialId:"m", materialTitle:"Release",
    locationType:"page", locationValue:"1", aiProcessingAllowed:true, quotedText:source }]);
  const row = {kind:"answer", analysis, verify, sources:[{ref:p.ref, whole:true}]};
  return validateRows([row], {mode:"ask", sent:new Map([[p.ref, p]])})[0].code;
}

test("A balance-sheet asset or expense cannot support cash, sales or earnings",()=>{
  for (const [source, right, wrong] of [
    ["Total Assets 84,911$", "Total assets were USD 84,911.", "Closing cash was USD 84,911."],
    ["Total Assets 84,911$", "资产总额为84,911美元。", "流动资产为84,911美元。"],
    ["Software development 84,911", "软件开发成本为84,911美元。", "期末现金余额为84,911美元。"],
    ["Non-current assets USD 84,911", "非流动资产84,911美元。", "流动资产84,911美元。"],
    ["Total operating expenses 71,839", "Operating expenses were USD 71,839.", "Net profit was USD 71,839."],
    ["It spent $71,839 for operating expenses.", "营业费用71,839美元。", "收入为71,839美元。"],
    ["Common stock issued in exchange for intellectual property $84,911", "知识产权换股84,911美元。", "Operating cash flow was USD 84,911."],
  ]) {
    assert.equal(check(source,right),undefined,right);
    assert.equal(check(source,wrong),"metric_mismatch",wrong);
    assert.equal(check(source,"Check the ledger.",wrong),"metric_mismatch",wrong);
  }
});

test("Debt forgiven and debt settled with shares must not exchange amounts",()=>{
  for (const [source, right, wrong] of [
    ["Shareholder loans settled in common shares $15,089", "The USD 15,089 loan was settled in common shares.", "The USD 15,089 loan was forgiven."],
    ["Shareholder loans forgiven to paid-in capital $500", "The USD 500 loan was forgiven.", "The USD 500 loan was settled in common shares."],
    ["Shareholder loans settled in common shares $15,089", "债转股金额为15,089美元。", "The USD 15,089 loan was repaid in cash."],
    ["Shareholder loans settled in common shares $15,089", "股东借款15,089美元转为普通股。", "豁免股东借款15,089美元。"],
    ["Shareholder loans forgiven to paid-in capital $500", "500美元股东借款被豁免。", "债转股金额为500美元。"],
  ]) {
    assert.equal(check(source,right),undefined,right);
    assert.equal(check(source,wrong),"metric_mismatch",wrong);
  }
});

test("Both ends of a proposed offering remain bounds, never actual funding",()=>{
  const source="The company plans to raise between $10,000 and $250,000 through an offering.";
  for (const answer of ["The company plans to raise between $10,000 and $250,000.",
    "The offering minimum was $10,000.", "最高募资额为250,000美元。", "拟募资10,000美元至250,000美元。"])
    assert.equal(check(source,answer),undefined,answer);
  for (const answer of ["The offering minimum was $250,000.", "The company raised $250,000.",
    "公司已募资10,000美元。", "最高募资额为10,000美元。"])
    assert.equal(check(source,answer),"metric_mismatch",answer);
  const cap="Management’s plan is to raise up to $2,500,000.";
  assert.equal(check(cap,"The company plans to raise up to $2,500,000."),undefined);
  assert.equal(check(cap,"The offering maximum was $2,500,000."),undefined);
  assert.equal(check(cap,"The company raised $2,500,000."),"metric_mismatch");
});

test("A proposed raise is distinct from the amount subsequently received",()=>{
  assert.equal(check("We are seeking $80,000.","We raised $80,000."),"forecast_as_actual");
  assert.equal(check("公司拟募资80,000美元。","公司已募资80,000美元。"),"forecast_as_actual");
  assert.equal(check("We are seeking $80,000, but have raised $60,000.","We raised $60,000."),undefined);
  assert.equal(check("We raised $80,000 last year.","We raised $80,000."),undefined);
});
