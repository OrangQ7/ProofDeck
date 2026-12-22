import type { DdWorkflowDto, DealDecisionPayloadDto, DrlStatus, JudgmentSubjectDto, RiskDto, ValuationDraftDto } from "./api";
import { newerFigures, noteSummary, subjectTitle } from "./judgment-display";

export interface MemoSection { heading: string; lines: string[] }
const requestStatus: Record<DrlStatus, [string, string]> = {
  not_requested: ["未发送", "Not sent"], requested: ["已发送", "Sent"], received: ["已收到", "Received"],
  verified: ["已核实", "Verified"], discrepancy: ["有出入", "Discrepancy"], not_applicable: ["不适用", "N/A"],
};
export const coverageHelp = (zh: boolean) => zh
  ? "引用覆盖率按有证据的初筛项权重计算。上会完整性按九个上会议题的完成数计算。两者均不代表事实核实率。"
  : "Citation coverage shows the share of weighted criteria supported by a source. Readiness tracks completed sections of the investment memo. Figures still require verification.";

export function reviewStatus(subject: JudgmentSubjectDto | undefined, zh: boolean): string {
  if (subject && !subject.open) return zh ? "冲突已关闭" : "Conflict closed";
  const note = subject?.latest;
  if (!note || !subject) return zh ? "待人工分析" : "Awaiting review";
  if (note.evidenceWithdrawn || newerFigures(subject).length) return zh ? "依据已变，待重新核实" : "Evidence changed, recheck";
  if (note.status === "verified") return note.independent ? (zh ? "已独立核实" : "Independently verified")
    : (zh ? "已对账，待独立核实" : "Reconciled, unverified");
  return note.finding.trim() ? (zh ? "已有分析，待核实" : "Finding recorded, verification pending") : zh ? "待人工分析" : "Awaiting review";
}

export function riskReview(r: RiskDto, dd: DdWorkflowDto, zh: boolean) {
  const key = r.sourceKey?.replace(/^sanity:sanity-impossible-conflict-/, "conflict:");
  const subject = dd.judgment?.find(s => s.key === key);
  const mitigation = r.mitigations.length
    ? zh ? `缓释生效 ${r.mitigations.filter(m => m.effective).length}/${r.mitigations.length}` : `${r.mitigations.filter(m => m.effective).length}/${r.mitigations.length} mitigations effective`
    : zh ? "尚无缓释措施" : "No mitigation recorded";
  return [subject || key?.startsWith("conflict:") ? reviewStatus(subject, zh) : "", mitigation].filter(Boolean).join(" · ");
}

export function reviewRecord(s: JudgmentSubjectDto, zh: boolean) {
  if(s.latest?.evidenceWithdrawn) return zh
    ? "原记录所依据的材料已变更或不再可用，原结论已失效。请重新核实。"
    : "Supporting evidence changed or is unavailable. The earlier finding no longer stands. Recheck the sources.";
  const stale = s.open && newerFigures(s).length > 0;
  const note = noteSummary(s.latest, zh) + (zh && s.latest?.createdAt.endsWith("Z") ? " UTC" : "");
  const by = s.latest && /^(分析师|analyst|gp|local-user)$/i.test(s.latest.author.trim())
    ? (zh ? "（仅记录角色，个人署名缺失）" : " (role only)") : "";
  return (stale ? (zh ? "依据已变，以下为历史记录，需重新核实。 " : "Evidence changed. Recheck this prior record. ") : "") + note + by;
}

function requests(dd: DdWorkflowDto, zh: boolean) {
  const links = new Map<string, string[]>();
  for (const subject of dd.judgment ?? []) {
    const id = subject.latest?.drlItemId;
    if (id) links.set(id, [...(links.get(id) ?? []), subjectTitle(subject, zh)]);
  }
  const lines = [...dd.requests]
    .sort((a, b) => Number(links.has(b.id)) - Number(links.has(a.id)) || Number(b.source === "conflict") - Number(a.source === "conflict") || a.priority.localeCompare(b.priority))
    .map(r => {
      const linked = links.get(r.id)?.join(" / ");
      return [r.priority, requestStatus[r.status][zh ? 0 : 1], (zh ? r.titleZh : r.titleEn) || r.titleZh || r.titleEn,
        linked && (zh ? "关联判断 " : "Linked to ") + linked, r.materialTitle].filter(Boolean).join(" · ");
    });
  for (const [id, labels] of links) {
    if (!dd.requests.some(r => r.id === id)) lines.push(labels.join(" / ") + (zh ? " · 关联补件已不可用，请重新关联" : " · Linked request unavailable"));
  }
  return lines;
}

const amount = (n: number, c: string) => c + " " + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
export function ratioNotes(draft: ValuationDraftDto, zh: boolean, comparisonOnly = false) {
  const ask = draft.fields.find(f => f.key === "preMoney")?.effective;
  if (!ask?.currency || !(ask.amount > 0) || !Number.isFinite(ask.amount)) return [];
  const rows = [...(draft.askRatios ?? [])].filter(r => r.amount > 0 && Number.isFinite(r.ratio) && Number.isFinite(r.amount))
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount);
  if (!rows.length) return [];
  const price = amount(ask.amount, ask.currency);
  const lines = [zh ? `固定投前股权报价 ${price}，只比较不同 ARR 口径。以下为敏感性试算，不构成估值结论。`
    : `Fixed pre-money equity ask ${price}. ARR sensitivity only, not a valuation.`];
  if (ask.kind === "assumption") lines.push(zh ? "投前报价为假设值。" : "The pre-money ask is assumed.");
  else if (ask.kind !== "verified") lines.push(zh ? "投前报价尚未独立核实。" : "The pre-money ask has not been independently verified.");
  if (rows.some(r => r.currency !== ask.currency) && draft.fxRate) {
    lines.push(`1 USD = ${draft.fxRate.amount} ${draft.fxRate.currency}` + (zh ? "（假设汇率）" : " (assumed FX)"));
  }
  for (const r of rows) {
    const period = r.period && r.period !== "unspecified" ? r.period : zh ? "期间未注明" : "Period unknown";
    lines.push(`${period} · ARR ${amount(r.amount, r.currency)} · ${r.ratio === 0 ? "<0.05" : r.ratio.toFixed(1)}× · ${r.citations.map(c => c.label).join(" / ") || (zh ? "草稿输入" : "Draft input")}`);
  }
  if (comparisonOnly) lines.length = 0;
  const [high, low] = rows;
  // No cross-period, cross-currency or unsupported comparison. Never multiply the rounded display ratio.
  if (rows.length === 2 && high && low && high.amount > low.amount && high.currency === ask.currency && low.currency === ask.currency
    && high.period && high.period !== "unspecified" && high.period === low.period && high.citations.length && low.citations.length) {
    const implied = ask.amount * (low.amount / high.amount);
    const output = amount(implied, ask.currency), delta = amount(ask.amount - implied, ask.currency);
    lines.push(zh ? `若维持较高 ARR 对应的未舍入倍数，按较低 ARR 反推的投前股权报价为 ${output}，比原报价低 ${delta}。请先核对统计时点、有效订阅和一次性费用。`
      : `Holding the unrounded multiple on the higher ARR constant, the lower ARR implies ${output}, down ${delta}. Check dates, active subscriptions and one-off fees.`);
  }
  return lines;
}

export function decisionNotes(d: DealDecisionPayloadDto, zh: boolean): string[] {
  if (d.invalidSavedModel) return [zh ? "已保存情景异常，未引用任何示例值。" : "Invalid saved scenario. Illustrative values excluded."];
  if (!d.persisted) return [];
  const { tree, previous } = d;
  const pct = (v: number) => Number((v * 100).toFixed(2)) + "%";
  const mult = (v: number) => v > 0 && v < 0.01 ? "<0.01×" : v.toFixed(2) + "×";
  const before = previous ? (previous.initial ? (zh ? "初始试算 " : "Initial ") : (zh ? "上次保存 " : "Prior ")) + mult(previous.pwMoi) + " → " : "";
  const lines = [
    [zh ? "已保存的独立情景，未联动估值与条款" : "Saved scenario, separate from valuation and terms", d.savedBy, d.savedAt && d.savedAt.slice(0,16).replace("T", " ") + " UTC"].filter(Boolean).join(" · "),
    (zh ? "概率加权毛回报 " : "Gross expected multiple ") + before + mult(tree.pwMoi)
      + (tree.passesHurdle ? (zh ? "，达到门槛 " : ", meets hurdle ") : (zh ? "，低于门槛 " : ", below hurdle ")) + tree.hurdlePwMoi + "×",
  ];
  if (tree.pwMoi < 1) lines.push(zh ? "此情景下预期毛回收额低于投入本金，需复核参数及是否继续推进。" : "Expected gross proceeds below cost. Reassess inputs and whether to proceed.");
  lines.push(zh ? "阶段内四项条件按相互独立假设连乘。相关风险可能重复计入，实际发生概率待验证。" : "Four factors are multiplied assuming conditional independence. Correlated risks may overlap.");
  const dims = zh ? ["市场", "产品", "团队", "财务/融资"] : ["Market", "Product", "Team", "Financing"];
  const stages = zh ? ["早期验证", "跨越鸿沟", "大众规模化"] : ["Early stage", "Crossing the chasm", "Mass market"];
  (["earlyStage", "crossChasm", "massMarket"] as const).forEach((stage, i) => {
    const prev = previous?.tree.stages[stage];
    const parts = (["market", "product", "team", "financial"] as const).map((dim, j) => {
      const node = d.input.tree.stages[stage][dim];
      const changed = prev && prev[dim].probability !== node.probability;
      const label = dims[j] + " " + (changed ? pct(prev[dim].probability) + " → " : "") + pct(node.probability);
      const reason = node.rationale?.trim() || (changed ? zh ? "变动依据待补" : "Rationale missing" : "");
      return label + (reason ? " (" + reason + ")" : "");
    });
    lines.push(stages[i] + " " + pct(tree.stageProbabilities[stage]) + " · " + parts.join(" / "));
  });
  lines.push(tree.outcomes.map(o => (zh ? o.labelZh : o.labelEn) + " " + pct(o.probability) + " × " + mult(o.multiple)).join(" · "));
  return lines;
}

function savedPlan(dd: DdWorkflowDto, zh: boolean): string[] {
  const plan = dd.icPlan;
  if (!plan) return [];
  const routes = {
    strategic: ["战略出售", "Strategic sale"], financial: ["财务买家收购", "Financial buyer"],
    ipo: ["上市", "IPO"], secondary: ["老股转让", "Secondary"],
  } as const;
  const lines: string[] = [];
  if (plan.useOfFunds.trim()) lines.push((zh ? "资金用途：" : "Use of funds: ") + plan.useOfFunds);
  for (const item of plan.milestones) {
    if (!item.milestone.trim()) continue;
    lines.push([ (zh ? "里程碑：" : "Milestone: ") + item.milestone,
      item.metric || (zh ? "待补验证指标" : "Metric pending"),
      item.targetDate || (zh ? "待补目标时间" : "Target time pending") ].join(" · "));
  }
  if (plan.fundSupport.length) lines.push((zh ? "拟提供的基金支持：" : "Proposed fund support: ") + plan.fundSupport.join(zh ? "；" : "; "));
  for (const item of plan.exitOptions) {
    if (!item.name.trim() && !item.rationale.trim()) continue;
    const route = routes[item.route]?.[zh ? 0 : 1];
    lines.push([ (zh ? "退出选项：" : "Exit option: ") + (route || ""), item.name, item.rationale,
      item.verified ? (zh ? "分析师标记已核实" : "Marked verified by analyst") : (zh ? "未核实" : "Unverified") ].filter(Boolean).join(" · "));
  }
  return lines;
}

function approvedValuationNotes(draft: ValuationDraftDto, zh: boolean): string[] {
  const approval = draft.approval;
  if (!approval) return [];
  if (approval.stale) return [zh ? "依据已变，已撤下上次估值结果，需要重新确认。" : "The sources or assumptions changed. The old result is withheld and needs re-confirmation."];
  const row = approval.scenarios.find(s => s.adopted);
  if (!row || row.value == null || !Number.isFinite(row.value) || row.versusAskPct == null || !Number.isFinite(row.versusAskPct)) return [];
  const kinds = {
    verified: ["已核实", "verified"], reconciled: ["暂用，待独立核实", "provisional"],
    confirmed: ["人工选定，未必独立核实", "analyst-selected, not necessarily independently verified"],
    assumption: ["假设", "assumed"], stated: ["公司披露，待核实", "stated, unverified"],
  } as const;
  const labels = (kind: keyof typeof kinds) => kinds[kind][zh ? 0 : 1];
  const unit = (value: { amount: number; currency: string; kind: keyof typeof kinds }) => amount(value.amount, value.currency) + " (" + labels(value.kind) + ")";
  const label = (chinese: string, english: string) => zh ? chinese + "：" : english + ": ";
  const lines = [
    label("带入上会的人", "Carried into IC by") + approval.author,
    label("采用 ARR", "Adopted ARR") + unit(approval.arr) + (row.period ? " · " + row.period : ""),
    label("估值倍数", "Multiple") + approval.multiple + "× " + (approval.basis === "ev" ? "EV/ARR" : (zh ? "投前股权/ARR" : "pre-money equity/ARR")) + " (" + labels(approval.multipleKind) + ")",
  ];
  if (approval.netCash) lines.push(label("融资前净现金", "Pre-round net cash") + unit(approval.netCash));
  if (approval.fxRate && approval.fxCurrency && (row.currency !== approval.preMoney.currency || (approval.netCash && row.currency !== approval.netCash.currency))) {
    lines.push(label("假设汇率", "Assumed FX") + "1 USD = " + approval.fxRate + " " + approval.fxCurrency);
  }
  const pct = (row.versusAskPct > 0 ? "+" : "") + row.versusAskPct + "%";
  lines.push(label("估算投前股权价值", "Illustrative pre-money equity value") + amount(row.value, row.currency)
    + " · " + label("对比投前报价", "Versus pre-money ask") + pct + " (" + unit(approval.preMoney) + ")");
  if (row.citations.length) lines.push(label("ARR 依据", "ARR sources") + row.citations.map(c => c.label).join(" / "));
  lines.push(zh ? "本节是确认带入讨论的情景，不代表独立定价或风险闸门放行。"
    : "This scenario was carried into the discussion. It is not an independent pricing conclusion or clearance to proceed.");
  return lines;
}

export function memoSections(dd: DdWorkflowDto | null | undefined, draft: ValuationDraftDto | null | undefined,
  decision: DealDecisionPayloadDto | null | undefined, zh: boolean): MemoSection[] {
  const review = (dd?.decisionChecks ?? []).flatMap(c => {
    const request = dd?.requests.find(r=>r.itemKey===c.itemKey);
    if (request?.status === "not_applicable" || request?.status === "verified") return [];
    const page = c.locationType === "page", para = c.locationType === "paragraph";
    const loc = zh ? (page ? "第 " + c.locationValue + " 页" : para ? "第 " + c.locationValue + " 段" : c.locationValue)
      : (page ? "p." : para ? "¶" : "") + c.locationValue;
    const label = c.materialTitle.replace(/[\r\n\[\]<>]/g," ");
    return [[zh ? c.titleZh : c.titleEn, zh ? c.whyZh : c.whyEn,
      zh ? c.askZh : c.askEn, label + " · " + loc].join(" ")];
  });
  return [
    { heading: zh ? "影响判断的披露与追问 · 待核实" : "Disclosures to verify before a decision", lines:review },
    { heading: zh ? "报价敏感性 · 待核对" : "Ask sensitivity · for review", lines: draft ? ratioNotes(draft, zh) : [] },
    { heading: zh ? "带入上会的估值情景" : "Confirmed valuation scenario", lines: draft ? approvedValuationNotes(draft, zh) : [] },
    { heading: zh ? "资金用途、里程碑和退出选项" : "Use of funds, milestones and exits", lines: dd ? savedPlan(dd, zh) : [] },
    { heading: zh ? "决策树压力测试" : "Decision stress test", lines: decision ? decisionNotes(decision, zh) : [] },
    { heading: zh ? "补件与关联判断" : "Document requests and review history", lines: dd ? requests(dd, zh) : [] },
  ].filter(s => s.lines.length);
}
