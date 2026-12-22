import { focusQuote, formatFigure, sourceLabel, metricLabel } from "./text";
import { conflictValues, rawConflictValue } from "../../shared/conflict-values";
import type { ClaimConflict, DdWorkflowDto, JudgmentIcImpact, JudgmentNoteDto, JudgmentPriceImpact, JudgmentStatus, JudgmentSubjectDto } from "./api";

export function comparedFigures(values: string[], zh: boolean, separator = " vs "): string {
  return conflictValues(values, raw => formatFigure(raw, zh), separator);
}

export function conflictSummary(conflict: ClaimConflict, zh: boolean, withSources = false, separator = " vs "): string {
  const { members, metricKey } = conflict;
  const values = members.map(m => m.normalizedValueNumeric == null ? m.claimText : rawConflictValue(m));
  return conflictValues(values, raw => {
    const suffix = !zh || !raw.endsWith(" count") ? "" : metricKey === "headcount" ? " 人" : metricKey === "customer_count" ? " 家" : "";
    return formatFigure(raw, zh) + suffix;
  }, separator, withSources ? members.map(m => m.evidence.map(e => e.materialTitle)) : undefined);
}

const METRIC_LABELS_ZH: Record<string, string> = {
  customer_count: "客户数",
  arr: "ARR",
  mrr: "MRR",
  revenue: "营业收入",
  net_income: "净利润", net_income_adjusted: "扣非净利润", net_income_parent: "归母净利润", net_income_standalone: "母公司净利润", revenue_standalone: "母公司营业收入",
  gross_margin: "毛利率",
  net_revenue_retention: "净留存率 (NRR)",
  nrr: "净留存率 (NRR)",
  retention: "留存率",
  churn: "流失率",
  headcount: "员工人数",
  funding_raised: "融资金额",
  valuation: "估值",
};

/** Strips raw snake_case keys, English debug parentheticals, and internal hash tails from stored risk/conflict text. */
export function humanizeRiskText(raw: string, zh: boolean): string {
  let text = raw.trim();
  if (!text) return text;
  if (!zh) {
    // These are the original generated labels persisted in the risk register.
    // Leave free-form analyst notes and source quotations untouched.
    const title = /^数据冲突：([^（]+)(?:（([^）]+)）)?$/u.exec(text);
    if (title) {
      const key = Object.keys(METRIC_LABELS_ZH).find(k => METRIC_LABELS_ZH[k] === title[1])
        ?? (title[1] === "付费客户数" ? "customer_count" : title[1]);
      return "Conflicting figures for " + metricLabel(key, false) + (title[2] ? " (" + title[2] + ")" : "");
    }
    const detail = /^材料列示的数值不同：(.+?)。(.+)$/u.exec(text);
    if (detail) {
      const values = detail[1]!.replaceAll("/年","/yr").replaceAll("/月","/mo")
        .replace(/([\d.]+) 亿元/g, "CNY $1 × 100m").replace(/([\d.]+) 万元/g, "CNY $1 × 10,000");
      if (detail[2] === "先核对统计口径、期间与原始凭证。")
        return values + ". Check reporting dates, definitions and underlying records.";
      if (detail[2] === "核对合同与订阅明细，区分经常性订阅和一次性实施服务。一次性费用不计入 ARR。")
        return values + ". Reconcile contracts with active subscriptions and exclude one-off implementation fees from ARR.";
    }
    if (text === "风险依据已变更，待复核") return "Risk sources changed, review required";
    if (text === "原文或材料权限已变更，请核对当前依据。") return "Source text or permissions changed. Check current records.";
    if (text === "本轮资金不足以覆盖到下一个里程碑") return "Insufficient funding to reach the next milestone";
    if (text === "融资后跑道偏紧") return "Limited cash runway after the round";
    const runwayThreshold = /^融资后跑道低于 (12|18) 个月参考线$/.exec(text);
    if (runwayThreshold) return `Modeled runway below the ${runwayThreshold[1]}-month screening benchmark`;
  }
  if (zh) {
    text = text
      .replace(/不可调和的数据冲突[:：]?\s*/g, "数据口径冲突：")
      .replace(/\s*[（(][A-Z0-9_]+\s+has\s+\d+\s+cited values[^）)]*[）)]/gi, "")
      .replace(/，物理上不可能同时成立，必须先核对原始账目\/合同。?/g, "，需核对原始合同或账目。")
      .replace(/\[待复核[:：]\s*原触发冲突[^\]]*\]/gi, "（历史误抽，已无一手冲突支撑，待人工确认排除）")
      .replace(/（?unspecified）?/gi, "（未注明期间）")
      .replace(/\b(customer_count|gross_margin|net_revenue_retention|net_income_adjusted|net_income_parent|net_income_standalone|revenue_standalone|net_income|funding_raised|headcount|revenue|retention|churn|valuation|arr|mrr|nrr)\b/gi, (m) => METRIC_LABELS_ZH[m.toLowerCase()] ?? m);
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
  const metric = zh ? (METRIC_LABELS_ZH[raw] ?? raw.toUpperCase()) : metricLabel(raw, false);
  if (!subject.periodLabel || subject.periodLabel === "unspecified") return metric;
  return zh ? `${metric}（${subject.periodLabel}）` : `${metric} (${subject.periodLabel})`;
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

const londonTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  timeZone: "Europe/London", timeZoneName: "short",
});

export function reviewTime(timestamp: string, zh: boolean): string {
  const date = new Date(timestamp);
  if (zh || !Number.isFinite(date.getTime())) return timestamp.slice(0, 16).replace("T", " ") + (timestamp.endsWith("Z") ? " UTC" : "");
  return londonTime.format(date);
}

export function noteSummary(note: JudgmentNoteDto | null, zh: boolean): string {
  if (!note) return zh ? "尚无人工记录：系统不替人选数字，原口径与阻断保持不变" : "Awaiting review. Both figures remain on record.";
  const author = !zh && note.author === "分析师" ? "Analyst" : note.author;
  const time = zh ? note.createdAt.slice(0, 16).replace("T", " ") : reviewTime(note.createdAt, false);
  const lapsed = note.status === "verified" && note.evidenceWithdrawn;
  const state = lapsed
    ? (zh ? `原结论 ${note.verifiedValue} 已失效：它引用的原文已作废或被改写，需要重新核实` : `The earlier figure ${note.verifiedValue} no longer stands: the passage it cites was withdrawn. Verify again`)
    : note.status === "verified" ? settledFigure(note, zh) : judgmentStatusLabel(note.status, zh);
  const next = note.nextStep ? (zh ? ` · 下一步：${note.nextStep}` : ` · Next: ${note.nextStep}`) : "";
  // What was concluded from a withdrawn passage is history, and must not read as the current view.
  if (lapsed) return `${state}${zh ? "。当时的记录，已不作数：" : ". Earlier record, no longer in force: "}${note.finding} · ${icImpactLabel(note.icImpact, zh)} · ${priceImpactLabel(note.priceImpact, zh)} — ${author} ${time}`;
  return `${state} · ${note.finding} · ${icImpactLabel(note.icImpact, zh)} · ${priceImpactLabel(note.priceImpact, zh)}${next} — ${author} ${time}`;
}

/** A closed source is a historical risk until the designated reviewer acts. */
export function reviewRiskTitle(risk: DdWorkflowDto["risks"][number], zh: boolean): string {
  const title = humanizeRiskText(risk.title, zh);
  if (!risk.falsePositiveEligible || risk.excludedFromGate) return title;
  return zh ? `历史疑点待复核 · ${title}` : `Closed source conflict pending review · ${title}`;
}

/** Gate line plus the named blockers, shared by the IC preview, Markdown and print. */
export function gateSummary(workflow: DdWorkflowDto | null, zh: boolean): { line: string; blockers: string[] } {
  if (!workflow) return { line: zh ? "风险闸门：未加载" : "Risk gate: not loaded", blockers: [] };
  const g = workflow.riskGate;
  const line = g.gate === "blocked"
    ? (zh ? `风险闸门：阻断（${g.openCritical} 项未缓释严重风险）` : `Risk gate: blocked (${g.openCritical} critical)`)
    : g.gate === "conditional" ? (zh ? "风险闸门：有条件" : "Risk gate: conditional") : (zh ? "风险闸门：通过" : "No blockers on record");
  const blockers = [
    ...workflow.risks.filter((r) => !r.excludedFromGate && r.residualRating === "critical").map((r) => reviewRiskTitle(r, zh)),
    ...(workflow.unregisteredConflicts ?? []).map((c) => `${zh ? "未登记冲突：" : "Unregistered conflict: "}${metricLabel(c.metricKey, zh)}${zh ? `（${c.periodLabel}）` : ` (${c.periodLabel})`}${c.values?.length ? ` ${comparedFigures(c.values, zh)}` : ""}`),
  ];
  return { line, blockers };
}
