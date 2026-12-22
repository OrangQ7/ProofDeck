// Deliberately swap one feature at a time while keeping the quoted digits.
// The source pool is produced by the SHA-checked PDF integration test.
import assert from "node:assert/strict";
import { validateRows } from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import { prepareFinance } from "../apps/gateway/src/modules/vc-screening/financial-review.ts";

const pairs = {
  GitLab: [
    [[/Total revenue 293,608/,/third quarter fiscal year 2027, ended October/i],
      "Third quarter fiscal year 2027 revenue was $293,608 thousand.",
      "Third quarter fiscal year 2027 revenue was $244,353 thousand.","period_mismatch"],
    [[/Total revenue 293,608/],
      "第三财季收入为 $293,608 千。","第三财季收入为293,608。","amount_mismatch"],
    [[/Total revenue of \$293\.6 million, up 20\.2%/],
      "Revenue was $293.6 million.","Revenue was $6 million.","metric_mismatch"],
    [[/Total revenue of \$293\.6 million, up 20\.2%/],
      "Revenue rose by 20.2%.","Gross margin was 20.2%.","metric_mismatch"],
  ],
  CrowdStrike: [
    [[/payroll taxes 371,783/],
      "The quarterly compensation adjustment was $371,783 thousand.",
      "The nine months compensation adjustment was $371,783 thousand.","period_mismatch"],
    [[/payroll taxes 371,783/],
      "The quarterly compensation adjustment was $371,783 thousand.",
      "The quarterly compensation adjustment was $371,783 million.","amount_mismatch"],
    [[/income from operations \$ 405,483/],
      "Non-GAAP operating income was $405,483 thousand.",
      "GAAP operating income was $405,483 thousand.","metric_mismatch"],
    [[/matters, net 11,272/],
      "The quarterly incident adjustment was $11,272 thousand.",
      "The quarterly incident adjustment was GBP 11,272 thousand.","amount_mismatch"],
  ],
  Li_Auto: [
    [[/Vehicle margin2 was 15\.3%/],
      "整车毛利率为15.3%。","整体毛利率为15.3%。","metric_mismatch"],
    [[/Free cash flow5 was RMB2\.0/],
      "Free cash flow was RMB2.0 billion.","Net income was RMB2.0 billion.","metric_mismatch"],
    [[/Total revenues were RMB28\.8 billion/],
      "Revenue was USD 4.3 billion in the third quarter of 2026.",
      "Revenue was USD 4.3 billion in the first quarter of 2026.","period_mismatch"],
    [[/Total revenues 27,364\.7/],
      "收入环比增长12.3%。","收入同比增长12.3%。","period_mismatch"],
  ],
  Hesai: [
    [[/Q3 2026 Q3 2025 % Change/,/Net income 80\.8 256\.2/],
      "Q3 2026 net income was RMB80.8 million.","Q3 2026 net income was RMB256.2 million.","period_mismatch"],
    [[/Net income 80\.8 256\.2/],
      "Net income fell by 68.5%.","Net income grew by 68.5%.","amount_mismatch"],
    [[/Net revenues 1,068\.3 795\.4/],
      "Revenue was RMB 1,068.3 million.","Revenue was USD 1,068.3 billion.","amount_mismatch"],
    [[/Total lidar shipments 729,673 1,829,671/],
      "第三季度激光雷达出货量为729,673台。","第三季度激光雷达出货量为1,829,671台。","period_mismatch"],
  ],
  "a-": [
    [[/Total Assets 84,911/],
      "Total assets were USD 84,911.","Closing cash was USD 84,911.","metric_mismatch"],
    [[/Total operating expenses 71,839/i],
      "Operating expenses were USD 71,839.","Net profit was USD 71,839.","metric_mismatch"],
    [[/Net Loss \(71,839\)/i,/^Period from Inception \(November 16, 2016\) through December 31, 2016/],
      "The company lost USD 71,839 for the period November 16, 2016 through December 31, 2016.",
      "Net loss was USD 71,839 for the full year 2016.","period_mismatch"],
    [[/loans settled in common shares \$ 15,089/i],
      "The USD 15,089 loan was settled in common shares.","The USD 15,089 loan was forgiven.","metric_mismatch"],
  ],
};

export function checkPublicPairs(prefix,pool) {
  const book = prepareFinance(pool);
  const ctx = {sent:book.byRef,pool,mode:"ask",financialRows:book.facts,heldRefs:book.heldRefs};
  for (const [patterns,correct,wrong,code] of pairs[prefix]) {
    const sources = patterns.map(re=>{
      const matches = pool.filter(p=>re.test(p.text) &&
        (prefix!=="CrowdStrike" || p.item.locationValue==="21") &&
        (prefix!=="a-" || p.item.materialTitle==="a-financialreports.pdf") &&
        (prefix!=="a-" || !/Net Loss|Period from Inception/i.test(re.source) || p.item.locationValue==="5"));
      assert.ok(matches.length,re.source);
      return {ref:matches[0].ref,whole:true};
    });
    const check=(analysis,verify="Check the records.")=>
      validateRows([{kind:"answer",analysis,verify,sources}],ctx)[0];
    const good=check(correct);
    assert.ok(good.finding,correct+" "+good.code);
    assert.equal(check(wrong).code,code,wrong);
    assert.equal(check("Check the original figures.",wrong).code,code,"Verification: "+wrong);
  }
}
