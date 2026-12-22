import test from "node:test";
import assert from "node:assert/strict";
import {decisionChecks} from "../apps/gateway/src/modules/vc-screening/decision-checks.ts";

const source = (quotedText, id = "ev1") => ({id, quotedText, materialTitle:"Review pack", locationType:"page", locationValue:"9"});
const codes = text => decisionChecks([source(text)]).map(c=>c.code);

const pairs = [
  ["concentration", "Our top three customers accounted for 46.2%, 12.1% and 10% of our revenues in successive quarters.", "Our top three customers accounted for 11.2%, 12.1%, and 60% of our revenues in successive quarters."],
  ["short", "Current cash provides three and one-half months of runway.", "Current cash provides six and one-half months of runway."],
  ["short", "In the last 12 months, runway fell to 5.5 months.", "In the last 5 months, runway rose to 16.5 months."],
  ["short", "现有现金可支撑四个月。", "现有现金可支撑十四个月。"],
  ["loi", "The order pipeline relies on non-binding letters of intent.", "The order pipeline consists of binding purchase orders."],
  ["loi", "已签署金额为900万元的非约束性采购意向书。", "已签署金额为900万元的非约束性融资意向书。"],
  ["loi", "Customer LOIs worth $3m are not legally binding.", "All non-binding customer LOIs have been replaced by signed contracts."],
  ["concentration", "One customer accounted for 24% and 11% of the company's net revenue.", "One customer accounted for 11% and 24% of the company's net revenue."],
  ["concentration", "40% of revenue came from 5 customers.", "40% of revenue came from 15 customers."],
  ["concentration", "前五大客户合计占公司营业收入的43%。", "前五大客户合计占公司营业收入的39%。"],
  ["concentration", "单一客户占收入的20%。", "单一客户占收入的比例不超过20%。"],
  ["concentration", "Two customers accounted for 60% of annual revenue.", "Two vendors accounted for 60% of purchases."],
  ["concentration", "100% of revenue was from one client.", "Customers generated 100% of sales."],
  ["termination", "A client that represented 27% of revenue will not renew.", "A client that represented 27% of revenue might not renew."],
  ["termination", "最大客户占收入30%，已发来解约通知。", "若最大客户占收入30%并且解约，后果如何？"],
  ["doubt", "Substantial doubt about our ability to continue as a going concern has not been alleviated.", "Substantial doubt about our ability to continue as a going concern has been alleviated."],
  ["doubt", "持续经营存在重大不确定性。", "持续经营的重大不确定性已解除。"],
  ["short", "Our cash will last 6 months.", "Our cash will last at least 6 months."],
  ["short", "Four months of runway remain.", "In the past 4 months, runway increased to 17 months."],
  ["short", "现有现金仅可支撑3个月。", "现有现金可支撑13个月。"],
  ["short", "Cash will fund operations for one to two months without additional capital.", "Runway increased by two months."],
  ["dependent", "After financing, runway 18 months.", "With funds already received, runway 18 months."],
  ["dependent", "计入本轮融资后，现金跑道18个月。", "本轮融资已到账，现金跑道18个月。"],
];
for (const [code,positive,negative] of pairs) {
  test("Disclosure review / "+positive, () => {
    assert.deepEqual(codes(positive),[code],positive);
    assert.deepEqual(codes(negative),[],negative);
  });
}

test("A termination replaces a generic renewal question and each question preserves its own source", () => {
  const checks = decisionChecks([
    source("One customer accounted for 51% of net sales."),
    source("A client that represented 28% of sales terminated its agreement.", "ev2"),
    source("Cash will last 3 months.", "ev3"),
    source("We have 3 months of runway.", "ev4"),
  ]);
  assert.deepEqual(checks.map(c=>[c.code,c.evidenceId]),[["short","ev3"],["termination","ev2"]]);
  assert.equal(checks[1].quote,"A client that represented 28% of sales terminated its agreement");
  assert.equal(checks[1].locationValue,"9");
});
