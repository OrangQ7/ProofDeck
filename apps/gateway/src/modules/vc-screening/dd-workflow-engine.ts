/**
 * Due-diligence workflow engine: Data Request List (DRL), risk register, revenue quality and IC readiness.
 *
 * Pure functions only — persistence lives in dd-workflow-service.ts. Everything here encodes general
 * VC/PE diligence methodology (likelihood × impact grading, mitigation types, recurring-revenue analysis,
 * investment-case components); no course text or case data is embedded.
 */

import { rawConflictValue } from "../../../../shared/conflict-values.js";

export type DdLine = "commercial" | "financial" | "legal" | "hr" | "technology";
export type DdPriority = "P0" | "P1";
export type DrlStatus = "not_requested" | "requested" | "received" | "verified" | "discrepancy" | "not_applicable";
export type DrlSource = "template" | "gap" | "conflict" | "risk" | "manual";

export const DD_LINES: DdLine[] = ["commercial", "financial", "legal", "hr", "technology"];
export const DRL_STATUSES: DrlStatus[] = ["not_requested", "requested", "received", "verified", "discrepancy", "not_applicable"];
/** Statuses that assert something about a document, so they must point at a real data-room material. */
export const DRL_STATUSES_NEEDING_MATERIAL: DrlStatus[] = ["received", "verified", "discrepancy"];

export interface DrlTemplateItem {
  itemKey: string;
  line: DdLine;
  priority: DdPriority;
  titleZh: string;
  titleEn: string;
  purposeZh: string;
  purposeEn: string;
  /** Criterion suffixes (e.g. `retention`) this document can move from Unknown/unverified to evidenced. */
  unblocks: string[];
}

/** Generic VC data request list. Keys are stable so a deal's tracked status survives template edits. */
export const DRL_TEMPLATE: DrlTemplateItem[] = [
  { itemKey: "tpl:customer-revenue", line: "commercial", priority: "P0", titleZh: "近 24 个月按客户拆分的收入明细", titleEn: "Revenue by customer for the past 24 months (anonymised where appropriate)", purposeZh: "核实客户集中度和大客户依赖", purposeEn: "Verify customer concentration", unblocks: ["retention", "go_to_market"] },
  { itemKey: "tpl:cohort-retention", line: "commercial", priority: "P0", titleZh: "按月 cohort 的客户数与收入留存原始数据", titleEn: "Monthly customer and revenue retention by cohort", purposeZh: "核实 NRR / 流失率说法", purposeEn: "Verify NRR and churn claims", unblocks: ["retention"] },
  { itemKey: "tpl:customer-references", line: "commercial", priority: "P0", titleZh: "3–5 位可访谈的客户联系人", titleEn: "Introductions to 3–5 customers willing to provide references", purposeZh: "独立核实痛点、产品质量和续约意愿", purposeEn: "Independently test pain, product quality and renewal intent", unblocks: ["pain_severity", "product_quality"] },
  { itemKey: "tpl:pipeline", line: "commercial", priority: "P1", titleZh: "销售管线（阶段、ACV、预计成交时间）", titleEn: "Sales pipeline with stage, ACV and expected close", purposeZh: "核实收入预测的可实现性", purposeEn: "Test whether the revenue plan is reachable", unblocks: ["go_to_market", "growth"] },
  { itemKey: "tpl:management-accounts", line: "financial", priority: "P0", titleZh: "近 24 个月月度管理报表（利润表、资产负债表、现金流）", titleEn: "Monthly management accounts (P&L, balance sheet, cash flow), last 24 months", purposeZh: "核实收入、毛利、烧钱和跑道", purposeEn: "Verify revenue, margin, burn and runway", unblocks: ["growth", "capital_efficiency"] },
  { itemKey: "tpl:audited-accounts", line: "financial", priority: "P0", titleZh: "已签字的近 2–3 年审计报告", titleEn: "Signed annual accounts for the past 2–3 years, including audit reports where available", purposeZh: "确认历史财务数字经过独立审计", purposeEn: "Confirm historical numbers are independently audited", unblocks: ["growth"] },
  { itemKey: "tpl:revenue-by-type", line: "financial", priority: "P0", titleZh: "按收入性质拆分：订阅 / 维护 / 授权 / 实施 / 服务", titleEn: "Revenue split by type: subscription / maintenance / licence / implementation / services", purposeZh: "计算经常性收入占比，检查 ARR 口径", purposeEn: "Compute recurring share and test the ARR definition", unblocks: ["business_model", "growth"] },
  { itemKey: "tpl:arr-bridge", line: "financial", priority: "P0", titleZh: "ARR 桥（新增、扩展、收缩、流失）及 ARR 定义", titleEn: "ARR bridge (new, expansion, contraction, churn) and ARR definition", purposeZh: "核实 ARR 构成与口径", purposeEn: "Verify how ARR is built and defined", unblocks: ["growth", "retention"] },
  { itemKey: "tpl:ebitda-adjustments", line: "financial", priority: "P1", titleZh: "EBITDA 调整项清单及每笔“一次性”项目的支持文件", titleEn: "EBITDA adjustments with support for every 'one-off' item", purposeZh: "识别年年出现的“一次性”加回", purposeEn: "Catch 'one-off' add-backs that recur", unblocks: ["capital_efficiency"] },
  { itemKey: "tpl:forecast", line: "financial", priority: "P1", titleZh: "财务预测及关键假设、招聘计划、资金用途", titleEn: "Financial forecast with key assumptions, hiring plan and use of funds", purposeZh: "核对收入计划与销售产能、资金用途是否匹配", purposeEn: "Check revenue plan against sales capacity and use of funds", unblocks: ["capital_efficiency", "go_to_market"] },
  { itemKey: "tpl:valuation-basis", line: "financial", priority: "P0", titleZh: "创始人对本轮估值的预期、依据和参照的可比公司", titleEn: "Founder's valuation expectation for this round, its basis and the comparables used", purposeZh: "先听卖方怎么定价，再和估值体检对照", purposeEn: "Hear the seller's pricing logic before comparing with the valuation check", unblocks: ["deal_attractiveness"] },
  { itemKey: "tpl:cap-table", line: "legal", priority: "P0", titleZh: "完全稀释股权结构表及全部可转换工具（SAFE、可转债、期权）", titleEn: "Fully diluted cap table and all convertible instruments (SAFEs, notes, options)", purposeZh: "核实持股比例和退出分配", purposeEn: "Verify ownership and exit waterfall inputs", unblocks: ["deal_attractiveness"] },
  { itemKey: "tpl:corporate-documents", line: "legal", priority: "P0", titleZh: "公司章程、股东协议及历轮投资条款", titleEn: "Articles of association, shareholders' agreement and previous term sheets", purposeZh: "核实既有优先权、否决权和保护条款", purposeEn: "Check existing preferences, vetoes and protections", unblocks: ["deal_attractiveness"] },
  { itemKey: "tpl:ip-assignment", line: "legal", priority: "P0", titleZh: "知识产权清单及发明转让协议（含外包人员）", titleEn: "IP register and invention-assignment agreements (incl. contractors)", purposeZh: "确认核心技术归公司所有", purposeEn: "Confirm the company owns its core technology", unblocks: ["defensibility"] },
  { itemKey: "tpl:material-contracts", line: "legal", priority: "P1", titleZh: "主要客户和供应商合同（控制权变更、排他条款）", titleEn: "Key customer and supplier contracts (change of control, exclusivity)", purposeZh: "识别交易后可能失效的合同", purposeEn: "Find contracts that could fall away after the deal", unblocks: ["competitive_position"] },
  { itemKey: "tpl:litigation-compliance", line: "legal", priority: "P1", titleZh: "未决诉讼、业务牌照与合规认证（如 SOC 2 / ISO 27001）", titleEn: "Pending litigation, licences and compliance certifications (e.g. SOC 2 / ISO 27001)", purposeZh: "识别监管与合规障碍", purposeEn: "Find regulatory and compliance blockers", unblocks: [] },
  { itemKey: "tpl:key-employment", line: "hr", priority: "P0", titleZh: "创始人和核心员工的劳动合同（含竞业限制、通知期）", titleEn: "Employment contracts of founders and key staff (incl. non-compete, notice)", purposeZh: "评估关键人员风险", purposeEn: "Assess key-person risk", unblocks: ["founder_market_fit", "execution_capacity"] },
  { itemKey: "tpl:contractors", line: "hr", priority: "P0", titleZh: "外包 / 兼职核心人员名单及其知识产权转让情况", titleEn: "Outsourced or part-time core staff and their IP assignment status", purposeZh: "核心人员是外包身份时，知识产权和留任都有风险", purposeEn: "Contractor core staff put IP ownership and retention at risk", unblocks: ["execution_capacity", "defensibility"] },
  { itemKey: "tpl:option-pool", line: "hr", priority: "P1", titleZh: "期权池、已授予记录和归属安排", titleEn: "Option pool, grants made and vesting schedules", purposeZh: "核实激励是否足够留住团队", purposeEn: "Check incentives are enough to retain the team", unblocks: ["execution_capacity"] },
  { itemKey: "tpl:org-chart", line: "hr", priority: "P1", titleZh: "组织架构图、各职能人数和招聘计划", titleEn: "Organisation chart, headcount by function and hiring plan", purposeZh: "核对销售团队规模与收入计划", purposeEn: "Match sales headcount with the revenue plan", unblocks: ["execution_capacity", "go_to_market"] },
  { itemKey: "tpl:architecture", line: "technology", priority: "P1", titleZh: "技术架构、关键依赖和开源许可证清单", titleEn: "Technical architecture, key dependencies and open-source licences", purposeZh: "评估技术壁垒和许可证风险", purposeEn: "Assess technical moat and licence risk", unblocks: ["product_quality", "defensibility"] },
  { itemKey: "tpl:security", line: "technology", priority: "P1", titleZh: "安全事件记录、渗透测试报告和数据保护制度", titleEn: "Security incidents, pen-test reports and data-protection policies", purposeZh: "评估面向机构客户的安全合规", purposeEn: "Assess security readiness for institutional customers", unblocks: ["product_quality"] },
];

const CRITERION_LINE: Record<string, DdLine> = {
  founder_market_fit: "hr", execution_capacity: "hr",
  pain_severity: "commercial", urgency: "commercial", market_size: "commercial", market_timing: "commercial",
  product_quality: "technology", differentiation: "technology", defensibility: "legal",
  growth: "financial", retention: "commercial", business_model: "financial", go_to_market: "commercial",
  competitive_position: "commercial", capital_efficiency: "financial", deal_attractiveness: "legal",
};

/** Criterion keys are `dimension.criterion`; routing and DRL use the suffix so cloned rubric versions keep working. */
export function criterionSuffix(criterionKey: string): string {
  const parts = criterionKey.split(".");
  return parts[parts.length - 1] ?? criterionKey;
}

export function lineForCriterion(criterionKey: string): DdLine {
  return CRITERION_LINE[criterionSuffix(criterionKey)] ?? "commercial";
}

export interface DrlGapCriterion {
  criterionKey: string;
  label: string;
  rawScore: number | null;
  verified: boolean;
  missingInformation: string[];
}

export const EARLY_SAAS_ONLY_DRL_KEYS = new Set([
  "tpl:cohort-retention",
  "tpl:arr-bridge",
  "tpl:revenue-by-type",
  "tpl:pipeline",
  "tpl:contractors",
  "tpl:cap-table",
  "tpl:option-pool",
  "tpl:valuation-basis",
]);

const CRITERION_ZH: Record<string, string> = {
  founder_market_fit: "创始人与市场匹配度",
  execution_capacity: "团队执行力",
  problem_severity: "痛点严重性",
  customer_urgency: "客户付费紧迫度",
  addressable_market: "目标市场规模",
  market_timing: "市场时机",
  product_quality: "产品成熟度",
  differentiation: "产品差异化",
  defensibility: "技术与数据壁垒",
  growth: "增长速度与质量",
  retention: "客户留存与复购",
  business_model: "商业模式与毛利",
  go_to_market: "获客与销售效率",
  competitive_position: "竞争格局与站位",
  capital_efficiency: "资金效率与跑道",
  deal_attractiveness: "交易估值与条款",
};

const EVIDENCE_NEED_ZH: Record<string, string> = {
  founder_background: "核心创始人履历与行业背景",
  domain_experience: "行业深耕经验与过往业绩",
  prior_execution: "过往创业或核心项目交付记录",
  hiring_plan: "关键岗位招聘计划",
  customer_pain: "典型客户痛点访谈记录",
  customer_quotes: "标杆客户访谈纪要",
  workflow_evidence: "客户实际使用流程与替代成本",
  market_sizing: "自下而上市场测算依据",
  tam_sam_som: "TAM/SAM/SOM 口径与假设",
  timing_catalyst: "行业爆发催化剂与窗口期依据",
  product_demo: "产品演示或线上试用环境",
  architecture: "技术架构与研发路线图",
  benchmarks: "核心性能评测对比数据",
  ip_moat: "核心专利与知识产权清单",
  revenue_history: "历史分月收入明细",
  arr_mrr: "分月 ARR/MRR 变动表",
  cohort_retention: "分月客户留存（Cohort）明细",
  nrr_churn: "净留存率与流失客户原因",
  unit_economics: "单客经济模型（毛利/CAC/LTV）",
  gross_margin: "成本拆分与毛利率口径",
  sales_pipeline: "销售漏斗与在手订单明细",
  gtm_channels: "获客渠道与获客成本明细",
  competitor_map: "主要竞品对比矩阵",
  win_loss: "竞标赢单/丢单复盘记录",
  burn_runway: "月度现金消耗与跑道预测",
  cash_balance: "账面现金与银行对账单",
  valuation_comps: "本轮估值依据与可比公司",
  cap_table: "最新股权结构表（Cap Table）",
  term_sheet: "本轮投资条款清单（Term Sheet）",
};

/**
 * Request items for scoring gaps: an Unknown criterion, or a strong score resting only on founder material.
 * Low unverified scores are not chased: verifying them cannot change the decision much.
 */
export function gapRequests(criteria: DrlGapCriterion[]): DrlTemplateItem[] {
  return criteria
    .filter((c) => c.rawScore == null || (!c.verified && c.rawScore >= 3))
    .map((c) => {
      const suffix = criterionSuffix(c.criterionKey);
      const labelZh = CRITERION_ZH[suffix] ?? c.label;
      const rawNeeds = c.missingInformation.map((m) => m.trim()).filter(Boolean).slice(0, 2);
      const needZh = rawNeeds.map((m) => EVIDENCE_NEED_ZH[m.toLowerCase()] ?? (/^[a-z0-9_]+$/.test(m) ? "一手核验资料" : m)).join("；");
      const needEn = rawNeeds.map((m) => (/^[a-z0-9_]+$/.test(m) ? m.replace(/_/g, " ") : m)).join("; ");
      const unknown = c.rawScore == null;
      return {
        itemKey: `gap:${c.criterionKey}`,
        line: lineForCriterion(c.criterionKey),
        priority: "P0" as const,
        titleZh: needZh ? `${labelZh}：${needZh}` : `${labelZh}：可核实的一手资料`,
        titleEn: needEn ? `${c.label}: ${needEn}` : `${c.label}: primary evidence that can be verified`,
        purposeZh: unknown ? `补充“${labelZh}”评估依据（当前待补材料）` : `核实“${labelZh}”高分依据（目前仅有公司自述）`,
        purposeEn: unknown ? `Unlock the "${c.label}" score (currently Unknown)` : `Verify the high "${c.label}" score (founder material only)`,
        unblocks: [suffix],
      };
    });
}

const METRIC_LABEL_ZH: Record<string, string> = {
  arr: "ARR", mrr: "MRR", revenue: "营业收入", net_income: "净利润", net_income_adjusted: "扣非净利润", net_income_parent: "归母净利润", net_income_standalone: "母公司净利润", revenue_standalone: "母公司营业收入", gross_margin: "毛利率",
  net_revenue_retention: "净留存率 (NRR)", customer_count: "付费客户数", headcount: "员工人数",
  valuation: "估值", funding_raised: "融资金额",
};
const METRIC_LABEL_EN: Record<string, string> = {
  arr: "ARR", mrr: "MRR", revenue: "Revenue", net_income: "Net income", net_income_adjusted: "Adjusted net income", net_income_parent: "Net income attributable to parent shareholders", net_income_standalone: "Parent-only net income", revenue_standalone: "Parent-only revenue", gross_margin: "Gross margin",
  net_revenue_retention: "NRR", customer_count: "Paying customers", headcount: "Headcount",
  valuation: "Valuation", funding_raised: "Funding raised",
};

function formatHumanValue(raw: string, zh: boolean): string {
  const trimmed = raw.trim();
  const pct = /^([\d,]+(?:\.\d+)?)\s*(%|percent)$/i.exec(trimmed);
  if (pct) return `${pct[1]}%`;
  const m = /^([\d,]+(?:\.\d+)?)\s*(USD|CNY|RMB|GBP|EUR|SGD)(\/year|\/month)?$/i.exec(trimmed);
  if (!m) return raw;
  const num = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(num)) return raw;
  const cur = m[2]!.toUpperCase();
  const suffix = m[3] === "/year" ? (zh ? "/年" : "/yr") : m[3] === "/month" ? (zh ? "/月" : "/mo") : "";
  if (zh && (cur === "CNY" || cur === "RMB") && num >= 1e8) return `${cur} ${Number((num / 1e8).toFixed(2))}亿${suffix}`;
  if (zh && (cur === "CNY" || cur === "RMB") && num >= 1e4 && num < 1e6) return `${cur} ${Number((num / 1e4).toFixed(1))}万${suffix}`;
  if (num >= 1e9) return `${cur} ${Number((num / 1e9).toFixed(2))}B${suffix}`;
  if (num >= 1e6) return `${cur} ${Number((num / 1e6).toFixed(2))}M${suffix}`;
  if (num >= 1e3) return `${cur} ${Number((num / 1e3).toFixed(1))}K${suffix}`;
  return `${cur} ${num}${suffix}`;
}

function cleanDocLabel(title: string | null, zh: boolean): string {
  if (!title) return zh ? "材料" : "a document";
  const cleaned = title.replace(/\.(?:pdf|md|txt|xlsx?|csv|docx?|pptx?)$/i, "").replace(/[_-]+/g, " ").trim();
  return cleaned || (zh ? "材料" : "a document");
}

/** Words a source must use for a figure to count as that metric, so a founder is never asked about a number the system read into it. */
const METRIC_WORDS: Record<string, RegExp> = {
  arr: /\bARR\b|annual(?:i[sz]ed)? recurring revenue|年度经常性收入|年化经常性收入|年经常性收入/i,
  mrr: /\bMRR\b|monthly recurring revenue|月经常性收入/i,
  revenue: /revenue|sales|turnover|营收|营业收入|收入|销售额/i,
  net_income_adjusted: /扣非净利润|非经常性损益的?净利润/,
  net_income_parent: /归母净利润|归属于母公司(?:所有者|股东)的?净利润/,
  net_income_standalone: /净利润|净亏损/,
  revenue_standalone: /营业收入/,
  net_income: /net (?:income|profit|loss)|净利润|净亏损|归母/i,
  gross_margin: /gross margin|毛利/i,
  net_revenue_retention: /\bN[RD]R\b|net (?:revenue|dollar) retention|净收入留存|净留存/i,
  retention: /retention|留存|续费|续约/i,
  churn: /churn|流失/i,
  customer_count: /customers?|clients?|客户/i,
  headcount: /employees|headcount|staff|team of|员工|人数|团队/i,
  valuation: /valuation|valued|values|估值/i,
  funding_raised: /rais|funding|financing|round|series|融资|募资|轮/i,
};

/**
 * A conflict goes to the founder only when at least two materials state a figure and every quoted source names the metric itself.
 * Anything else may be the system's own misreading and stays with the analyst.
 */
export function conflictIsSendable(metricKey: string | null, sources: Array<{ value: string | null; materialTitle: string | null; quote?: string | null }>): boolean {
  const words = METRIC_WORDS[(metricKey ?? "").toLowerCase()];
  const withValue = sources.filter((s) => s.value);
  if (!words || withValue.length < 2) return false;
  if (new Set(withValue.map((s) => s.materialTitle ?? "")).size < 2) return false;
  return withValue.every((s) => words.test((s.quote ?? "").normalize("NFKC")));
}

// Construct outgoing text from the current, permitted passages only. The saved
// checklist title is a historical snapshot and can contain a withdrawn amount.
type SourceRef = {
  id: string; materialTitle: string; quotedText: string; sourceVersion: number;
  locationType: string; locationValue: string;
};
type RequestConflict = {
  id: string; metricKey: string | null; periodLabel: string; summary: string;
  members: {normalizedValueNumeric: number | null; normalizedUnit: string | null; evidence: SourceRef[]}[];
};
export function supportedRequests(conflicts: RequestConflict[], active: Map<string, SourceRef>) {
  const result = new Map<string,DrlTemplateItem>();
  for (const conflict of conflicts) {
    const sources = conflict.members.flatMap(member => {
      const ref = member.evidence.find(r => {
        const e = active.get(r.id);
        return e && e.materialTitle === r.materialTitle && e.quotedText === r.quotedText &&
          e.locationType === r.locationType && e.locationValue === r.locationValue && e.sourceVersion === r.sourceVersion;
      });
      return ref && member.normalizedValueNumeric != null ? [{materialTitle: ref.materialTitle,
        value: rawConflictValue(member).replace(/ count$/, ""), quote: ref.quotedText}] : [];
    });
    if (new Set(sources.map(s => s.value)).size < 2 || !conflictIsSendable(conflict.metricKey,sources)) continue;
    const item = conflictRequest({...conflict, sources});
    result.set(item.itemKey,item);
  }
  return result;
}

export function currentRequests<T extends { itemKey:string; source:string; titleEn:string; titleZh:string }>(
  requests: T[], supported: Map<string,DrlTemplateItem>): T[] {
  return requests.map(r => {
    if(r.source !== "conflict")return r;
    const item=supported.get(r.itemKey);
    return {...r, titleZh:item?.titleZh ?? "原冲突已关闭或缺少可用原文，请先复核历史补件。",
      titleEn:item?.titleEn ?? "The original discrepancy is closed or lacks current sources. Review the earlier request."};
  });
}

export function conflictRequest(conflict: { id: string; metricKey: string | null; summary: string; periodLabel?: string; sources?: Array<{ value: string | null; materialTitle: string | null }> }): DrlTemplateItem {
  // Written so it can be sent as is: both figures, where each comes from, and which records would settle it.
  const key = (conflict.metricKey ?? "").toLowerCase();
  const metricZh = `${METRIC_LABEL_ZH[key] ?? (conflict.metricKey ?? "").toUpperCase()}${conflict.periodLabel && conflict.periodLabel !== "unspecified" ? `（${conflict.periodLabel}）` : ""}`.trim();
  const metricZhJoin = metricZh.endsWith("）") ? metricZh : `${metricZh} `;
  const metricEn = `${METRIC_LABEL_EN[key] ?? (conflict.metricKey ?? "").toUpperCase()}${conflict.periodLabel && conflict.periodLabel !== "unspecified" ? ` (${conflict.periodLabel})` : ""}`.trim();
  // One release often reports the same figure in both narrative and table.
  const seen = new Set<string>();
  const said = (conflict.sources ?? []).filter(s => {
    const key = JSON.stringify([s.materialTitle, s.value]);
    if (!s.value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const needZh = key === "arr" || key === "mrr" ? "请提供有效订阅合同清单和按月 MRR 明细，一次性收入单独列示"
    : key === "customer_count" ? "请提供截至期末的付费客户名单"
    : key === "headcount" ? "请提供截至期末的在职员工人数说明及部门分布"
    : /^(?:revenue|net_income)(?:_parent|_adjusted|_standalone)?$/.test(key) ? "请提供经审计或管理层口径财务报表及统计口径说明"
    : "请说明统计口径并提供原始明细";
  const needEn = key === "arr" || key === "mrr" ? "Please reconcile these figures against the schedule of active contracts and monthly recurring revenue. Show one-off fees separately."
    : key === "customer_count" ? "Please share an anonymised list of paying customers at the end of the period."
    : key === "headcount" ? "Please confirm headcount by function at the end of the period."
    : /^(?:revenue|net_income)(?:_parent|_adjusted|_standalone)?$/.test(key) ? "Please share the relevant accounts and explain the reporting basis."
    : "Please explain the difference and share the supporting records.";
  return {
    itemKey: `conflict:${conflict.id}`,
    line: key === "headcount" ? "hr" : "financial",
    priority: "P0",
    titleZh: said.length ? `${metricZhJoin}在材料中存在差异：${said.map((s) => `${cleanDocLabel(s.materialTitle, true)} 为 ${formatHumanValue(s.value!, true)}`).join("，")}。${needZh}` : `请说明${metricZh}的统计口径，并提供原始数据`,
    titleEn: said.length ? `${metricEn} differs across the documents. ${said.map((s) => `${cleanDocLabel(s.materialTitle, false)} reports ${formatHumanValue(s.value!, false)}`).join(" and ")}. ${needEn}` : `Please explain how ${metricEn} is defined and send the source data`,
    purposeZh: "消除材料间的数据冲突",
    purposeEn: "Resolve a data conflict between materials",
    unblocks: conflict.metricKey ? [conflict.metricKey] : [],
  };
}

export interface FounderRequestLine { line: DdLine; title: string }

const LINE_LABEL_ZH: Record<DdLine, string> = { commercial: "商业", financial: "财务", legal: "法律", hr: "人力资源", technology: "技术" };
const LINE_LABEL_EN: Record<DdLine, string> = { commercial: "Commercial", financial: "Financial", legal: "Legal", hr: "People / HR", technology: "Technology" };

/** Founder-facing export: the requests only — no scores, risk judgements, purposes or internal notes. */
export function founderRequestText(items: FounderRequestLine[], locale: "zh" | "en"): string {
  const zh = locale === "zh";
  const out: string[] = [zh ? "尽调资料请求清单" : "Due diligence requests", ""];
  if (!zh) out.push("Please share the items below where available. If a document is unavailable, a short explanation would help.", "");
  let n = 0;
  for (const line of DD_LINES) {
    const group = items.filter((i) => i.line === line);
    if (group.length === 0) continue;
    out.push(zh ? `【${LINE_LABEL_ZH[line]}】` : `${LINE_LABEL_EN[line]}`);
    for (const item of group) out.push(`${++n}. ${item.title}`);
    out.push("");
  }
  if (n === 0) return zh ? "目前没有待发送的资料请求。" : "No outstanding information requests.";
  return out.join("\n").trimEnd();
}

// ---------------------------------------------------------------------------------------------
// Risk register
// ---------------------------------------------------------------------------------------------

export type RiskLevel = 1 | 2 | 3;
export type RiskRating = "critical" | "significant" | "important_controllable" | "controlled" | "negligible";
export type RiskCategory = "commercial" | "financial" | "legal" | "hr" | "technology" | "esg";
export type MitigationType = "dd_action" | "deal_term" | "post_investment";
export type TermAskStatus = "proposed" | "in_term_sheet" | "agreed" | "dropped";

export const RISK_CATEGORIES: RiskCategory[] = ["commercial", "financial", "legal", "hr", "technology", "esg"];
export const TERM_ASK_STATUSES: TermAskStatus[] = ["proposed", "in_term_sheet", "agreed", "dropped"];
/** Version of the rule that turns a register into a gate. Bump when the rule changes so old results stay reproducible. */
export const RISK_GATE_RULE_VERSION = "risk-gate-v1";

/** Likelihood × impact on a 3 × 3 grid, collapsed into five grades. */
export function rateRisk(likelihood: RiskLevel, impact: RiskLevel): RiskRating {
  const score = likelihood * impact;
  if (score >= 9) return "critical";
  if (score >= 6) return "significant";
  if (score >= 3) return "important_controllable";
  if (score === 2) return "controlled";
  return "negligible";
}

/** Impact anchored to money at stake relative to this round's cheque, so one scale fits seed and growth deals. */
export const IMPACT_THRESHOLDS = { highPctOfCheck: 0.2, mediumPctOfCheck: 0.05 };

export function impactFromExposure(exposure: number | null | undefined, checkSize: number | null | undefined): RiskLevel | null {
  if (exposure == null || !Number.isFinite(exposure) || exposure < 0) return null;
  if (checkSize == null || !Number.isFinite(checkSize) || checkSize <= 0) return null;
  const ratio = exposure / checkSize;
  if (ratio >= IMPACT_THRESHOLDS.highPctOfCheck) return 3;
  if (ratio >= IMPACT_THRESHOLDS.mediumPctOfCheck) return 2;
  return 1;
}

export interface Mitigation {
  id: string;
  type: MitigationType;
  description: string;
  drlItemId: string | null;
  termAskId: string | null;
}

export interface RiskEntry {
  id: string;
  likelihood: RiskLevel;
  impact: RiskLevel;
  residualLikelihood: RiskLevel | null;
  residualImpact: RiskLevel | null;
  mitigations: Mitigation[];
}

export interface MitigationAssessment {
  mitigationId: string;
  effective: boolean;
  reasonZh: string;
  reasonEn: string;
}

export interface RiskAssessment {
  inherentRating: RiskRating;
  mitigations: MitigationAssessment[];
  /** True only when at least one mitigation is backed by a verified document or a term in the term sheet. */
  mitigated: boolean;
  residualLikelihood: RiskLevel;
  residualImpact: RiskLevel;
  residualRating: RiskRating;
  /** Analyst entered a residual level, but nothing backs it yet, so it is ignored. */
  residualIgnored: boolean;
}

/**
 * Anti-whitewash rule: writing a mitigation does not lower a risk. A DD action counts only once its DRL item
 * is verified against a data-room document; a deal term counts only once it is in the term sheet (or agreed).
 * Post-investment actions never lower pre-investment risk — they belong in the value creation plan.
 */
export function assessRisk(
  risk: RiskEntry,
  drlStatusById: Map<string, DrlStatus>,
  termStatusById: Map<string, TermAskStatus>,
): RiskAssessment {
  const inherentRating = rateRisk(risk.likelihood, risk.impact);
  const mitigations = risk.mitigations.map((m): MitigationAssessment => {
    if (m.type === "post_investment") {
      return { mitigationId: m.id, effective: false, reasonZh: "投后行动不降低投资前风险，计入投后价值创造计划", reasonEn: "Post-investment actions do not lower pre-investment risk; tracked in the value creation plan" };
    }
    if (m.type === "dd_action") {
      const status = m.drlItemId ? drlStatusById.get(m.drlItemId) : undefined;
      if (status === "verified") return { mitigationId: m.id, effective: true, reasonZh: "关联资料已收到并核实", reasonEn: "Linked document received and verified" };
      if (status === "discrepancy") return { mitigationId: m.id, effective: false, reasonZh: "关联资料与说法有出入", reasonEn: "Linked document contradicts the claim" };
      return { mitigationId: m.id, effective: false, reasonZh: "关联资料尚未核实", reasonEn: "Linked document not yet verified" };
    }
    const status = m.termAskId ? termStatusById.get(m.termAskId) : undefined;
    if (status === "in_term_sheet" || status === "agreed") return { mitigationId: m.id, effective: true, reasonZh: status === "agreed" ? "条款已谈定" : "条款已写入待签 Term Sheet", reasonEn: status === "agreed" ? "Term agreed" : "Term included in the draft term sheet" };
    return { mitigationId: m.id, effective: false, reasonZh: "条款尚未写入待签 Term Sheet", reasonEn: "Term not yet in the draft term sheet" };
  });
  const mitigated = mitigations.some((m) => m.effective);
  const enteredResidual = risk.residualLikelihood != null || risk.residualImpact != null;
  // A residual can only be lower than inherent, never higher, and only applies once a mitigation is backed.
  const residualLikelihood = mitigated ? (Math.min(risk.residualLikelihood ?? risk.likelihood, risk.likelihood) as RiskLevel) : risk.likelihood;
  const residualImpact = mitigated ? (Math.min(risk.residualImpact ?? risk.impact, risk.impact) as RiskLevel) : risk.impact;
  return {
    inherentRating,
    mitigations,
    mitigated,
    residualLikelihood,
    residualImpact,
    residualRating: rateRisk(residualLikelihood, residualImpact),
    residualIgnored: enteredResidual && !mitigated,
  };
}

export type RiskGate = "clear" | "conditional" | "blocked";

export function riskGate(residualRatings: RiskRating[]): { gate: RiskGate; openCritical: number; openSignificant: number; ruleVersion: string } {
  const openCritical = residualRatings.filter((r) => r === "critical").length;
  const openSignificant = residualRatings.filter((r) => r === "significant").length;
  const gate: RiskGate = openCritical > 0 ? "blocked" : openSignificant > 0 ? "conditional" : "clear";
  return { gate, openCritical, openSignificant, ruleVersion: RISK_GATE_RULE_VERSION };
}

// ---------------------------------------------------------------------------------------------
// Investor-side minority protections
// ---------------------------------------------------------------------------------------------

export type ProtectionKey = "information_rights" | "pro_rata" | "protective_provisions" | "board_seat" | "drag_tag" | "redemption_registration";
export type TermKey = ProtectionKey | "earn_out" | "condition_precedent" | "escrow_indemnity" | "founder_vesting" | "key_person" | "other";

export const PROTECTIONS: Array<{ key: ProtectionKey; labelZh: string; labelEn: string; pattern: RegExp }> = [
  { key: "information_rights", labelZh: "信息权 / 知情权", labelEn: "Information rights", pattern: /information rights|management accounts|知情权|信息权/i },
  { key: "pro_rata", labelZh: "优先认购权（pro-rata）", labelEn: "Pro-rata / pre-emption rights", pattern: /pro[- ]?rata|pre-?emptive|pre-?emption|优先认购|优先购买权/i },
  { key: "protective_provisions", labelZh: "保护性条款 / 重大事项否决权", labelEn: "Protective provisions / reserved matters", pattern: /protective provisions?|reserved matters|veto|一票否决|否决权|保护性条款/i },
  { key: "board_seat", labelZh: "董事或观察员席位", labelEn: "Board seat or observer", pattern: /board seat|board observer|appoint (?:a|one) director|董事席位|观察员|委派.{0,4}董事/i },
  { key: "drag_tag", labelZh: "拖售权 / 跟售权", labelEn: "Drag-along / tag-along", pattern: /drag[- ]along|tag[- ]along|co-?sale|拖售|领售|随售|跟售|共同出售/i },
  { key: "redemption_registration", labelZh: "回购权 / 登记权", labelEn: "Redemption / registration rights", pattern: /redemption right|registration rights|回购权|赎回权|登记权/i },
];

export type ProtectionStatus = "secured" | "in_draft" | "mentioned_in_documents" | "missing";

export function protectionChecklist(
  termAsks: Array<{ termKey: string; status: TermAskStatus }>,
  documentTexts: Array<{ evidenceId: string; text: string }>,
): Array<{ key: ProtectionKey; labelZh: string; labelEn: string; status: ProtectionStatus; evidenceId: string | null }> {
  return PROTECTIONS.map((p) => {
    const agreed = termAsks.some(t => t.termKey === p.key && t.status === "agreed");
    const drafted = termAsks.some(t => t.termKey === p.key && t.status === "in_term_sheet");
    if (agreed || drafted) {
      return { key: p.key, labelZh: p.labelZh, labelEn: p.labelEn, status: agreed ? "secured" as const : "in_draft" as const, evidenceId: null };
    }
    const hit = documentTexts.find((d) => p.pattern.test(d.text));
    return { key: p.key, labelZh: p.labelZh, labelEn: p.labelEn, status: hit ? ("mentioned_in_documents" as const) : ("missing" as const), evidenceId: hit?.evidenceId ?? null };
  });
}

// ---------------------------------------------------------------------------------------------
// Revenue quality
// ---------------------------------------------------------------------------------------------

export type RevenueType = "subscription" | "maintenance" | "perpetual_license" | "implementation" | "services" | "other";
export const RECURRING_TYPES: RevenueType[] = ["subscription", "maintenance"];

export interface RevenueQualityInput {
  /** Unit of every figure entered below. */
  unit: "units" | "thousands" | "millions";
  /** Currency of the financial table. A legacy input without a currency is not compared against other materials. */
  currency?: "USD" | "GBP" | "EUR" | "CNY" | "SGD" | null;
  years: string[];
  revenueLines: Array<{ label: string; type: RevenueType; values: Record<string, number | null> }>;
  /** The line the company itself calls ARR in its financial table. */
  reportedArr: Record<string, number | null>;
  reportedEbitda: Record<string, number | null>;
  /** Items the company adds back to reach its EBITDA. */
  ebitdaAdjustments: Array<{ label: string; values: Record<string, number | null>; claimedOneOff: boolean }>;
  salesCapacity: {
    quotaCarryingReps: number | null;
    targetArr: number | null;
    targetYear: string | null;
    /** New ARR one rep can close per year at this stage, in the same unit; fund-supplied assumption. */
    newArrPerRepBenchmark: number | null;
  };
}

export interface SummaryArrClaim { claimId: string; value: number; periodLabel: string | null; currency?: string | null; text: string }

export interface RevenueQualityFinding {
  code: "low_recurring_share" | "arr_includes_maintenance" | "arr_includes_non_recurring" | "summary_table_arr_mismatch" | "recurring_one_off" | "capex_added_back" | "sales_capacity_gap";
  severity: "critical" | "warning" | "info";
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
}

export interface RevenueQualityYear {
  year: string;
  totalRevenue: number | null;
  recurringRevenue: number | null;
  subscriptionRevenue: number | null;
  recurringPct: number | null;
  subscriptionPct: number | null;
  growthPct: number | null;
  ebitda: number | null;
  ebitdaMarginPct: number | null;
  addBacks: number;
  ebitdaExAddBacks: number | null;
  marginExAddBacksPct: number | null;
  ruleOf40: number | null;
  ruleOf40ExAddBacks: number | null;
}

export interface RevenueQualityOutput {
  years: RevenueQualityYear[];
  findings: RevenueQualityFinding[];
  salesCapacity: null | { newArrNeeded: number; years: number; perRepPerYear: number; repsNeeded: number | null };
}

export function emptyRevenueQualityInput(): RevenueQualityInput {
  return { unit: "thousands", currency: null, years: [], revenueLines: [], reportedArr: {}, reportedEbitda: {}, ebitdaAdjustments: [], salesCapacity: { quotaCarryingReps: null, targetArr: null, targetYear: null, newArrPerRepBenchmark: null } };
}

const UNIT_FACTOR: Record<RevenueQualityInput["unit"], number> = { units: 1, thousands: 1_000, millions: 1_000_000 };
export const REVENUE_CURRENCIES = ["USD", "GBP", "EUR", "CNY", "SGD"] as const;
const annualYear = (label: string | null | undefined) => Number(/^(?:FY\s*)?(20\d{2})$/i.exec(label?.trim() ?? "")?.[1]) || null;
const exactArrPeriod = (label: string | null | undefined) => {
  const year = annualYear(label);
  if (year != null) return String(year);
  const period = label?.trim().toUpperCase() ?? "";
  return /^20\d{2}-(?:0[1-9]|1[0-2]|Q[1-4])$/.test(period) ? period : null;
};
const CAPEX_LABEL = /capex|capital expenditure|资本开支|资本性支出|资本支出/i;

const r1 = (n: number) => Math.round(n * 10) / 10;
const num = (v: number | null | undefined): number | null => (v == null || !Number.isFinite(v) ? null : v);
const fmt = (n: number) => (Math.abs(n) >= 100 ? Math.round(n).toLocaleString("en-US") : String(r1(n)));

export function analyzeRevenueQuality(input: RevenueQualityInput, summaryArrClaims: SummaryArrClaim[] = []): RevenueQualityOutput {
  const findings: RevenueQualityFinding[] = [];
  const years: RevenueQualityYear[] = [];
  const sumType = (year: string, types: RevenueType[] | null) => {
    let total = 0;
    let seen = false;
    for (const line of input.revenueLines) {
      if (types && !types.includes(line.type)) continue;
      const v = num(line.values[year]);
      if (v == null) continue;
      total += v;
      seen = true;
    }
    return seen ? total : null;
  };

  // Financial statements commonly put the latest year first. Use the actual
  // immediately preceding fiscal year, not the adjacent column or any older year.
  const periodYears = [...new Set(input.years)].sort((a, b) => (annualYear(a) ?? 0) - (annualYear(b) ?? 0));
  const periodNames = new Map(periodYears.flatMap(y => annualYear(y) == null ? [] : [[annualYear(y)!, y] as const]));
  periodYears.forEach((year) => {
    const totalRevenue = sumType(year, null);
    const recurringRevenue = sumType(year, RECURRING_TYPES);
    const subscriptionRevenue = sumType(year, ["subscription"]);
    const calendarYear = annualYear(year);
    const priorPeriod = calendarYear == null ? undefined : periodNames.get(calendarYear - 1);
    const prev = priorPeriod ? sumType(priorPeriod, null) : null;
    const growthPct = totalRevenue != null && prev != null && prev > 0 ? r1(((totalRevenue - prev) / prev) * 100) : null;
    const ebitda = num(input.reportedEbitda[year]);
    const addBacks = input.ebitdaAdjustments.reduce((acc, a) => acc + (num(a.values[year]) ?? 0), 0);
    const ebitdaExAddBacks = ebitda == null ? null : ebitda - addBacks;
    const margin = (v: number | null) => (v != null && totalRevenue != null && totalRevenue > 0 ? r1((v / totalRevenue) * 100) : null);
    const ebitdaMarginPct = margin(ebitda);
    const marginExAddBacksPct = margin(ebitdaExAddBacks);
    years.push({
      year,
      totalRevenue,
      recurringRevenue,
      subscriptionRevenue,
      recurringPct: totalRevenue && recurringRevenue != null ? r1((recurringRevenue / totalRevenue) * 100) : null,
      subscriptionPct: totalRevenue && subscriptionRevenue != null ? r1((subscriptionRevenue / totalRevenue) * 100) : null,
      growthPct,
      ebitda,
      ebitdaMarginPct,
      addBacks,
      ebitdaExAddBacks,
      marginExAddBacksPct,
      ruleOf40: growthPct != null && ebitdaMarginPct != null ? r1(growthPct + ebitdaMarginPct) : null,
      ruleOf40ExAddBacks: growthPct != null && marginExAddBacksPct != null ? r1(growthPct + marginExAddBacksPct) : null,
    });
  });

  const latest = [...years].reverse().find((y) => y.totalRevenue != null) ?? null;
  if (latest?.recurringPct != null && latest.recurringPct < 60) {
    findings.push({
      code: "low_recurring_share", severity: "warning",
      titleZh: `经常性收入占比偏低（${latest.year} 年 ${latest.recurringPct}%）`,
      titleEn: `Low recurring revenue share (${latest.recurringPct}% in ${latest.year})`,
      detailZh: "经常性收入低于 60% 的软件公司通常按更低倍数定价；估值时不宜直接套用 SaaS 的 ARR 倍数。",
      detailEn: "Software companies below ~60% recurring revenue tend to be priced at lower multiples; do not apply SaaS ARR multiples directly.",
    });
  }

  // A snapshot run rate and revenue recognised over a period are not the
  // same measure. A gap is a request for a bridge, not proof of a bad ARR.
  for (const y of years) {
    const arr = num(input.reportedArr[y.year]);
    if (arr == null || arr <= 0 || y.subscriptionRevenue == null) continue;
    const subscription = y.subscriptionRevenue;
    const recurring = y.recurringRevenue ?? subscription;
    if (arr > recurring * 1.05) {
      findings.push({
        code: "arr_includes_non_recurring", severity: "info",
        titleZh: `${y.year} 年末 ARR 与全年确认的经常性收入需对照`, titleEn: `Reconcile ${y.year} year-end ARR with recognised recurring revenue`,
        detailZh: `报表 ARR ${fmt(arr)}，本期确认的订阅加维护收入 ${fmt(recurring)}。期末运行速度和全年收入不直接可比，请核对期末有效订阅与 MRR 明细，不能据此认定混入一次性收入。`,
        detailEn: `Reported ARR ${fmt(arr)} vs recognised subscription and maintenance of ${fmt(recurring)}. A year-end run rate is not directly comparable to a full year of recognised revenue. Check the period-end contract and MRR bridge before concluding there are one-off fees.`,
      });
    } else if (arr > subscription * 1.05 && recurring > subscription) {
      findings.push({
        code: "arr_includes_maintenance", severity: "info",
        titleZh: `${y.year} 年 ARR 是否计入维护费，待核对`, titleEn: `Check whether ${y.year} ARR includes maintenance`,
        detailZh: `全年确认的订阅 ${fmt(subscription)}、订阅加维护 ${fmt(recurring)}，与期末 ARR ${fmt(arr)} 的差值不能证明维护费已计入。请看期末订阅与维护明细。`,
        detailEn: `Recognised subscription ${fmt(subscription)} and subscription plus maintenance ${fmt(recurring)} are not comparable to period-end ARR ${fmt(arr)} without a bridge. Check the actual ARR definition and contract list.`,
      });
    }
  }

  // Summary vs table: the ARR a deck headlines should match its own financial table for the same period.
  const factor = UNIT_FACTOR[input.unit];
  const tableArr = new Map(periodYears.flatMap(year => {
    const period = exactArrPeriod(year), value = num(input.reportedArr[year]);
    return period != null && value != null && value >= 0 ? [[period, { year, value }] as const] : [];
  }));
  const tableCurrency = input.currency;
  if (tableArr.size && tableCurrency && REVENUE_CURRENCIES.includes(tableCurrency)) {
    for (const claim of summaryArrClaims) {
      if (!Number.isFinite(claim.value) || claim.value < 0 || claim.currency !== tableCurrency) continue;
      const period = exactArrPeriod(claim.periodLabel);
      const table = period && tableArr.get(period);
      if (!table) continue;
      const tableValue = table.value * factor;
      if (Math.abs(tableValue - claim.value) <= tableValue * 0.1) continue;
      const shown = `${table.year}: ${fmt(table.value)} ${tableCurrency}`;
      const claimShown = `${fmt(claim.value / factor)} ${tableCurrency}`;
      findings.push({
        code: "summary_table_arr_mismatch", severity: "warning",
        titleZh: "摘要中的 ARR 与财务表对不上", titleEn: "Headline ARR does not match the financial table",
        detailZh: `材料中写“${claim.text.slice(0, 80)}”（约 ${claimShown}），财务表 ${shown}。请确认是不同口径、不同时点，还是数字错误。`,
        detailEn: `Material states "${claim.text.slice(0, 80)}" (~${claimShown}); the table shows ${shown}. Confirm whether this is a different definition, date or an error.`,
      });
    }
  }

  for (const adj of input.ebitdaAdjustments) {
    const activeYears = input.years.filter((year) => (num(adj.values[year]) ?? 0) !== 0);
    if (CAPEX_LABEL.test(adj.label) && activeYears.length > 0) {
      findings.push({
        code: "capex_added_back", severity: "critical",
        titleZh: `资本开支被加回 EBITDA：${adj.label}`, titleEn: `Capex added back to EBITDA: ${adj.label}`,
        detailZh: "资本开支本来就不计入 EBITDA，再加回会虚增利润。请按扣除这项后的利润率评估。",
        detailEn: "Capital expenditure is not in EBITDA to begin with; adding it back inflates profit. Assess on the margin without it.",
      });
    }
    if (adj.claimedOneOff && activeYears.length >= 3) {
      findings.push({
        code: "recurring_one_off", severity: "warning",
        titleZh: `“一次性”调整项连续 ${activeYears.length} 年出现：${adj.label}`, titleEn: `'One-off' item recurs in ${activeYears.length} years: ${adj.label}`,
        detailZh: `出现年份：${activeYears.join("、")}。年年发生的项目应视为经常性成本，不应加回。`,
        detailEn: `Years: ${activeYears.join(", ")}. An item that recurs every year is an operating cost, not a one-off add-back.`,
      });
    }
  }

  let salesCapacity: RevenueQualityOutput["salesCapacity"] = null;
  const sc = input.salesCapacity;
  const latestArrPeriod = [...periodYears].reverse().find(year => annualYear(year) != null && num(input.reportedArr[year]) != null);
  const currentArr = latestArrPeriod ? num(input.reportedArr[latestArrPeriod]) : null;
  const fromYear = annualYear(latestArrPeriod), toYear = annualYear(sc.targetYear);
  if (sc.quotaCarryingReps != null && sc.quotaCarryingReps > 0 && sc.targetArr != null && sc.targetArr >= 0
      && currentArr != null && currentArr >= 0 && fromYear != null && toYear != null && toYear > fromYear) {
    const span = toYear - fromYear;
    const newArrNeeded = Math.max(0, sc.targetArr - currentArr);
    const perRepPerYear = newArrNeeded / span / sc.quotaCarryingReps;
    const bench = num(sc.newArrPerRepBenchmark);
    const repsNeeded = bench && bench > 0 ? Math.ceil(newArrNeeded / span / bench) : null;
    salesCapacity = { newArrNeeded, years: span, perRepPerYear: r1(perRepPerYear), repsNeeded };
    if (bench && bench > 0 && perRepPerYear > bench * 1.5) {
      findings.push({
        code: "sales_capacity_gap", severity: "warning",
        titleZh: "收入计划超出现有销售团队产能", titleEn: "Revenue plan exceeds current sales capacity",
        detailZh: `需每位销售每年新增 ${fmt(perRepPerYear)}，基准为 ${fmt(bench)}；按基准约需 ${repsNeeded} 名销售。请核对招聘计划和资金用途是否覆盖。`,
        detailEn: `Each rep would need ${fmt(perRepPerYear)} new ARR per year against a benchmark of ${fmt(bench)}; the benchmark implies ~${repsNeeded} reps. Check the hiring plan and use of funds cover this.`,
      });
    }
  }

  return { years, findings, salesCapacity };
}

// ---------------------------------------------------------------------------------------------
// IC readiness
// ---------------------------------------------------------------------------------------------

export type IcComponentStatus = "complete" | "partial" | "missing";

export interface IcPlan {
  useOfFunds: string;
  milestones: Array<{ milestone: string; metric: string; targetDate: string }>;
  fundSupport: string[];
  exitOptions: Array<{ route: "strategic" | "financial" | "ipo" | "secondary"; name: string; rationale: string; verified: boolean }>;
}

export function emptyIcPlan(): IcPlan {
  return { useOfFunds: "", milestones: [], fundSupport: [], exitOptions: [] };
}

export interface IcReadinessInput {
  criteria: Array<{ criterionKey: string; rawScore: number | null; verified: boolean }>;
  compsPeerCount: number;
  valuationSaved: boolean;
  revenueLinesEntered: number;
  termsInSheet: number;
  waterfallSaved: boolean;
  plan: IcPlan;
  riskCount: number;
  riskGate: RiskGate;
}

export interface IcComponent { key: string; labelZh: string; labelEn: string; status: IcComponentStatus; hintZh: string; hintEn: string }

function criteriaStatus(criteria: IcReadinessInput["criteria"], suffixes: string[]): IcComponentStatus {
  const relevant = criteria.filter((c) => suffixes.includes(criterionSuffix(c.criterionKey)));
  if (relevant.length === 0 || relevant.every((c) => c.rawScore == null)) return "missing";
  return relevant.every((c) => c.rawScore != null && c.verified) ? "complete" : "partial";
}

/** Nine components of an investment case, checked for content and, where scores are involved, for verified evidence. */
export function icReadiness(input: IcReadinessInput): { components: IcComponent[]; completeCount: number } {
  const p = input.plan;
  const measurableMilestones = p.milestones.filter(m => m.milestone.trim() && m.metric.trim() && m.targetDate.trim()).length;
  const components: IcComponent[] = [
    { key: "market", labelZh: "宏观与行业", labelEn: "Macro & industry", status: criteriaStatus(input.criteria, ["market_size", "market_timing"]), hintZh: "市场规模和时机评分需有核实证据", hintEn: "Market size and timing scores need verified evidence" },
    { key: "comps", labelZh: "可比公司与先例交易", labelEn: "Comparables & precedents", status: input.compsPeerCount >= 3 ? "complete" : input.compsPeerCount > 0 ? "partial" : "missing", hintZh: "在估值体检里录入至少 3 家可比公司", hintEn: "Enter at least 3 peers in the valuation check" },
    { key: "model", labelZh: "商业与财务模型", labelEn: "Commercial & financial model", status: input.revenueLinesEntered > 0 ? (criteriaStatus(input.criteria, ["business_model", "growth"]) === "complete" ? "complete" : "partial") : "missing", hintZh: "录入收入拆分，并核实商业模式和增长", hintEn: "Enter the revenue split and verify business model and growth" },
    { key: "product", labelZh: "产品", labelEn: "Product", status: criteriaStatus(input.criteria, ["product_quality", "differentiation"]), hintZh: "产品质量和差异化评分需有核实证据", hintEn: "Product quality and differentiation need verified evidence" },
    { key: "management", labelZh: "管理团队", labelEn: "Management", status: criteriaStatus(input.criteria, ["founder_market_fit", "execution_capacity"]), hintZh: "团队评分需有背调或合同等核实证据", hintEn: "Team scores need reference checks or contracts" },
    { key: "growth", labelZh: "增长与投后价值创造", labelEn: "Growth & value creation", status: measurableMilestones >= 3 && p.useOfFunds.trim() ? "complete" : p.milestones.length > 0 || p.useOfFunds.trim() ? "partial" : "missing", hintZh: "写明资金用途和 3–5 个可验证里程碑", hintEn: "State use of funds and 3–5 verifiable milestones" },
    { key: "valuation", labelZh: "财务分析与估值", labelEn: "Financial analysis & valuation", status: input.valuationSaved ? "complete" : "missing", hintZh: "在估值体检中保存本项目的参数", hintEn: "Save this deal's inputs in the valuation check" },
    { key: "terms", labelZh: "交易条款与结构", labelEn: "Deal terms & structure", status: input.termsInSheet > 0 ? "complete" : input.waterfallSaved ? "partial" : "missing", hintZh: "至少一项条款写入待签 Term Sheet", hintEn: "Put at least one term into the draft term sheet" },
    { key: "exit", labelZh: "退出选项", labelEn: "Exit options", status: p.exitOptions.length >= 2 ? "complete" : p.exitOptions.length === 1 ? "partial" : "missing", hintZh: "列出至少两条退出路径（战略、财务、IPO、老股转让）", hintEn: "List at least two exit routes (strategic, financial, IPO, secondary)" },
  ];
  return { components, completeCount: components.filter((c) => c.status === "complete").length };
}
