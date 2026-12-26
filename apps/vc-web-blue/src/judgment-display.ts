import { focusQuote, formatFigure, metricLabel, sourceLabel } from "./text";
import type { DdWorkflowDto, RiskDto, JudgmentIcImpact, JudgmentNoteDto, JudgmentPriceImpact, JudgmentStatus, JudgmentSubjectDto } from "./api";

const METRIC_LABELS_ZH: Record<string, string> = {
  customer_count: "客户数",
  arr: "ARR",
  mrr: "MRR",
  revenue: "营业收入",
  net_income: "净利润",
  gross_margin: "毛利率",
  net_revenue_retention: "净留存率 (NRR)",
  nrr: "净留存率 (NRR)",
  retention: "留存率",
  churn: "流失率",
  headcount: "员工人数",
  funding_raised: "融资金额",
  valuation: "估值",
};

// Only localize system-generated text. Keep manually entered risks, source quotes and notes intact.
const generatedConflict = (risk: RiskDto) => Boolean(risk.sourceKey?.startsWith("sanity:sanity-impossible-conflict-"));
const metricEnglish: Record<string,string> = {
  "营业收入": "Revenue", "净利润": "Net income", "毛利率": "Gross margin",
  "净留存率 (NRR)": "NRR", "付费客户数": "Paying customers", "员工人数": "Headcount",
  "估值": "Valuation", "融资金额": "Funding raised",
};

export function riskTitle(risk: RiskDto, zh: boolean): string {
  if (!zh && generatedConflict(risk)) {
    const m = /^数据冲突：([^（）]+)(?:（(.+)）)?$/.exec(risk.title);
    if (m) return `Conflicting figures for ${metricEnglish[m[1]] ?? m[1].replace(/_/g, " ")}${m[2] ? ` (${m[2]})` : ""}`;
  }
  return humanizeRiskText(risk.title, zh);
}

export function riskObservation(risk: RiskDto, zh: boolean): string {
  const raw = risk.observation ?? "";
  if (!zh && generatedConflict(risk)) {
    const m = /^(?:材料列示的数值不同|同一指标、同一期间在材料里对不上)：(.+?)。(.+)$/.exec(raw);
    if (m) {
      const values = m[1]
        .replace(/(-?[\d.]+) (亿|万)元/g, (_, n, unit) => `CNY ${(Number(n) * (unit === "亿" ? 1e8 : 1e4)).toLocaleString("en-US", {maximumFractionDigits: 2})}`)
        .replaceAll("/年", "/yr").replaceAll("/月", "/mo");
      const next = m[2]
        .replace(/^先核对统计口径、期间与原始凭证。$/, "Check definitions, reporting dates and supporting records.")
        .replace(/^核对合同与订阅明细，区分经常性订阅和一次性实施服务。一次性费用不计入 ARR。$/, "Reconcile active subscriptions with signed contracts. Exclude one-off implementation fees from ARR.")
        .replace(/^人工已核实为 (.+)。风险状态以尽调登记为准。$/, "An analyst verified $1. See the risk register for the current status.")
        .replace(/^对账后暂用 (.+)，依据是公司自己的材料，合同和流水待独立核实。风险状态以尽调登记为准。$/, "The company records support $1 provisionally. Verify contracts and bank statements independently. See the risk register for the current status.")
        .replace(/^先核对原始账目或合同，弄清是口径不同还是写错。$/, "Check the ledger or contract for differences in definition or reporting errors.")
        .replace(/^人工已核实为 (.+)；风险闸门未放行。$/, "An analyst verified $1. The risk gate remains blocked.")
        .replace(/^对账后暂用 (.+)，依据是公司自己的材料，合同和流水待独立核实；风险闸门未放行。$/, "The company records support $1 provisionally. Verify contracts and bank statements independently. The risk gate remains blocked.");
      return `Sources disagree for the same period (${values}). ${next}`;
    }
  }
  return humanizeRiskText(raw, zh);
}

/** Strips raw snake_case keys, English debug parentheticals, and internal hash tails from stored risk/conflict text. */
export function humanizeRiskText(raw: string, zh: boolean): string {
  let text = raw.trim();
  if (!text) return text;
  if (zh) {
    text = text
      .replace(/(?:解释并提供原始数据[：:]\s*)?(\w+) has \d+ cited values[;,]\s*no value was selected automatically\.?/gi, (_,key:string) => `请提供${METRIC_LABELS_ZH[key.toLowerCase()]??metricLabel(key,true)}的原始明细，说明各份材料的统计口径`)
      .replace(/不可调和的数据冲突[:：]?\s*/g, "数据口径冲突：")
      .replace(/\s*[（(][A-Z0-9_]+\s+has\s+\d+\s+cited values[^）)]*[）)]/gi, "")
      .replace(/，物理上不可能同时成立，必须先核对原始账目\/合同。?/g, "，需核对原始合同或账目。")
      .replace(/\[待复核[:：]\s*原触发冲突[^\]]*\]/gi, "（历史误抽，已无一手冲突支撑，待人工确认排除）")
      .replace(/（?unspecified）?/gi, "（未注明期间）")
      .replace(/\b(customer_count|gross_margin|net_revenue_retention|net_income|funding_raised|headcount|revenue|retention|churn|valuation|arr|mrr|nrr)\b/gi, (m) => METRIC_LABELS_ZH[m.toLowerCase()] ?? m);
  }
  return text.replace(/\s{2,}/g, " ").trim();
}

export const judgmentStatusLabel = (s: JudgmentStatus, zh: boolean) =>
  ({ unverified: zh ? "未核实" : "Unverified", in_progress: zh ? "核实中" : "In progress", verified: zh ? "已核实" : "Verified" })[s];

/** "Verified" needs a source outside the company; a figure reconciled from the founder's own documents is only provisional. */
export function settledFigure(note: JudgmentNoteDto, zh: boolean): string {
  return note.independent
    ? (zh ? `已核实：${note.verifiedValue}` : `Verified: ${note.verifiedValue}`)
    : (zh ? `暂用 ${note.verifiedValue}（待独立核实）` : `Provisional ${note.verifiedValue} (unverified)`);
}

/** What still has to happen before the gate opens, in order. Recording a view never opens it. */
export function releaseCondition(note: JudgmentNoteDto | null, zh: boolean): string {
  if (note?.independent) {
    return zh ? "在尽调风险卡中关联已核实补件，并下调残余等级即可放行。" : "Link the verified request in the risk card and lower the residual rating.";
  }
  return zh
    ? "核对合同/流水并标记为已核实 → 在风险卡中补充缓释并下调残余等级。"
    : "Verify source records → add mitigation and lower the residual rating in DD.";
}
export const icImpactLabel = (s: JudgmentIcImpact, zh: boolean) =>
  ({ no_change: zh ? "不影响上会" : "No change to IC", proceed_with_conditions: zh ? "可上会，但附条件" : "Proceed with conditions", defer_ic: zh ? "暂缓上会" : "Defer IC" })[s];
export const priceImpactLabel = (s: JudgmentPriceImpact, zh: boolean) =>
  ({ no_change: zh ? "出价不变" : "Price unchanged", revisit_price: zh ? "需重新评估出价" : "Revisit price" })[s];

export function subjectTitle(subject: JudgmentSubjectDto, zh: boolean): string {
  const raw = (subject.metricKey ?? subject.key).toLowerCase();
  const metric = zh ? (METRIC_LABELS_ZH[raw] ?? metricLabel(raw,true)) : metricLabel(raw,false);
  return subject.periodLabel ? (zh ? `${metric}（${subject.periodLabel}）` : `${metric} (${subject.periodLabel})`) : metric;
}

/** The analyst's verified figure for an open conflict, if the latest record verifies one. The gate is separate and stays as it is. */
export function verifiedNote(workflow: DdWorkflowDto | null | undefined, conflictId: string | null): JudgmentNoteDto | null {
  const subject = conflictId ? workflow?.judgment?.find((s) => s.key === `conflict:${conflictId}`) : undefined;
  return subject?.latest?.status === "verified" && !subject.latest.evidenceWithdrawn && !newerFigures(subject).length ? subject.latest : null;
}

/** Figures cited since the latest record was made: a verification says nothing about documents it never saw. */
export function newerFigures(subject: JudgmentSubjectDto): string[] {
  if (!subject.latest || !subject.open) return [];
  const seen = new Set(subject.latest.sources.map((s) => s.value));
  return [...new Set(subject.sources.map((s) => s.value ?? "?").filter((v) => !seen.has(v)))];
}

/** One line per source: value · material · location · quote. */
export function sourceLines(subject: JudgmentSubjectDto, zh: boolean, quoteMax = 120): string[] {
  return subject.sources.map((s) => `${formatFigure(s.value, zh)} · ${sourceLabel(s.materialTitle ?? (zh ? "未知材料" : "unknown"), s.location, zh)} · “${focusQuote(s.quote, s.value, quoteMax)}”`);
}

export function noteSummary(note: JudgmentNoteDto | null, zh: boolean): string {
  if (!note) return zh ? "尚无人工记录：系统不替人选数字，原口径与阻断保持不变" : "No analyst record yet: no figure is chosen, the block stands";
  const lapsed = note.status === "verified" && note.evidenceWithdrawn;
  const state = lapsed
    ? (zh ? `原结论 ${note.verifiedValue} 已失效：它引用的原文已作废或被改写，需要重新核实` : `The earlier figure ${note.verifiedValue} no longer stands: the passage it cites was withdrawn. Verify again`)
    : note.status === "verified" ? settledFigure(note, zh) : judgmentStatusLabel(note.status, zh);
  const next = note.nextStep ? (zh ? ` · 下一步：${note.nextStep}` : ` · Next: ${note.nextStep}`) : "";
  // What was concluded from a withdrawn passage is history, and must not read as the current view.
  if (lapsed) return `${state}${zh ? "。当时的记录，已不作数：" : ". Earlier record, no longer in force: "}${note.finding} · ${icImpactLabel(note.icImpact, zh)} · ${priceImpactLabel(note.priceImpact, zh)} — ${note.author} ${note.createdAt.slice(0, 16).replace("T", " ")}`;
  return `${state} · ${note.finding} · ${icImpactLabel(note.icImpact, zh)} · ${priceImpactLabel(note.priceImpact, zh)}${next} — ${note.author} ${note.createdAt.slice(0, 16).replace("T", " ")}`;
}

/** Gate line plus the named blockers, shared by the IC preview, Markdown and print. */
export function gateSummary(workflow: DdWorkflowDto | null, zh: boolean): { line: string; blockers: string[] } {
  if (!workflow) return { line: zh ? "风险闸门：未加载" : "Risk gate: not loaded", blockers: [] };
  const g = workflow.riskGate;
  const line = g.gate === "blocked"
    ? (zh ? `风险闸门：阻断（${g.openCritical} 项未缓释严重风险）` : `Risk gate: blocked (${g.openCritical} critical)`)
    : g.gate === "conditional" ? (zh ? "风险闸门：有条件" : "Risk gate: conditional") : (zh ? "风险闸门：通过" : "Risk gate: clear");
  const blockers = [
    ...workflow.risks.filter((r) => !r.excludedFromGate && r.residualRating === "critical").map((r) => riskTitle(r, zh)),
    ...(workflow.unregisteredConflicts ?? []).map((c) => `${zh ? "未登记冲突" : "Unregistered conflict"}：${humanizeRiskText(c.metricKey, zh)}（${c.periodLabel}）${c.values?.length ? ` ${c.values.map((v) => formatFigure(v, zh)).join(" vs ")}` : ""}`),
  ];
  return { line, blockers };
}
