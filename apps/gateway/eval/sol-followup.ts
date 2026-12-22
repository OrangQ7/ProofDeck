/** A follow-up to the interrupted public benchmark. Keep the old lock and all receipts.
 * Never use an in-flight task, a local token estimate or a missing bill as proof of zero spend. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { auditSolHistory } from "./audit-sol-history.js";
import { PUBLIC_LIMIT_MICROS } from "./sol-budget.js";
import { VC_OPENAI_MODEL } from "../src/modules/vc-screening/openai-model.js";

export function priorRun(root: string) {
  const history = auditSolHistory(dirname(root));
  const state = JSON.parse(readFileSync(join(root, "sol-v1", "status.json"), "utf8").replace(/^\uFEFF/, ""));
  if (history.issues.join() !== "in_flight_task" || history.unresolvedGenerations !== 0 ||
      history.completedRows !== 0 || history.calls !== 3 || history.estimateMicros !== 32000 ||
      state.inFlight?.key !== "GitLab-ask" || state.inFlight?.model !== VC_OPENAI_MODEL || state.done !== false) {
    throw Error("History changed. Reconcile previous requests before a follow-up.");
  }
  return history;
}

export function remainingBudget(amount: string, historicalEstimate: number) {
  // Include the earlier separate Sol + Astra comparison when setting the floor.
  const previousComparisonMicros = 59670;
  const match = /^0\.(\d{1,6})$/.exec(amount.trim());
  const past = match ? Number(match[1]!.padEnd(6, "0")) : NaN;
  if (!Number.isSafeInteger(past) || !Number.isSafeInteger(historicalEstimate) || historicalEstimate < 0 ||
      past < historicalEstimate + previousComparisonMicros || past >= PUBLIC_LIMIT_MICROS) {
    throw Error("Cancelled or invalid prior spend. No generation request sent.");
  }
  return PUBLIC_LIMIT_MICROS - past;
}

export async function confirmBudget(history: ReturnType<typeof priorRun>) {
  if (!process.stdin.isTTY) throw Error("Interactive confirmation required. No generation request sent.");
  console.log("OpenAI 已列出 GPT-6.2 Sol。旧批次中断，首题没有保存完整结果。");
  console.log("请核对 https://platform.openai.com/usage 的历史用量，包括此前的双模型对比和中断请求。");
  console.log("本地已知记录合计估算 $0.09167。请按已核对的累计费用向上取整，至少预留该金额。");
  console.log("输入金额将从 $1 中扣除，剩余部分用于本次 18 题。无法确认时直接回车退出。");
  const rl = createInterface({input:process.stdin,output:process.stdout});
  try {
    const amount = await rl.question("已用金额（美元，格式 0.xx，不要输入密钥）> ");
    return remainingBudget(amount, history.estimateMicros);
  } finally {
    rl.close();
  }
}
