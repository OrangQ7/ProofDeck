/**
 * ProofDeck Institutional Deal Diagnostics Service
 *
 * Scans primary deal evidence, claims, conflicts, and latest screening run to produce
 * evidence-cited institutional diagnostics covering:
 * 1. Term Sheet "Headline Valuation Illusion" & Toxic Clause Scanner
 * 2. 3-Tier Narrative Sanity Check (Impossible / Implausible / Improbable)
 * 3. Hockey Stick Cash Valley Check (P&L Break-even vs Cash Flow Positive + Runway Gap)
 * 4. Private Company Financial Clean-up & Key-Person / Concentration Risks
 *
 * Also manages per-deal persisted Valuation & Waterfall assumptions in SQLite.
 */

import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { conflictValues, rawConflictValue } from "../../../../shared/conflict-values.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";
import { CLAIM_STANDS, extractAllClaimFields, reportedStep } from "./claim-service.js";
import { citationsStand, independentEvidence } from "./evidence-service.js";
import type { VcClaimItem, VcEvidenceItem } from "./types.js";
import { customerExposure, conditionalRunway } from "./decision-checks.js";
import { includesSecondary, mixedActiveRounds, currentRunRates, extractQuotedTransaction, primaryRoundAmounts, quotedAmounts, quotedFields, transactionClauses, type ArrBasis, type TransactionSources } from "./transaction-terms.js";
import {
  buildDefaultValuationInput,
  evaluateValuationModel,
  validValuationAssumptions,
  type ScorecardDimensionInput,
  type ValuationModelInput,
  type ValuationModelOutput,
} from "./valuation-engine.js";
import {
  buildDefaultWaterfallInput,
  baselineDilutionRounds,
  termEvidenceFields,
  waterfallDilutionPct,
  evaluateWaterfallModel,
  type WaterfallModelInput,
} from "./waterfall-engine.js";

type ValuationSnapshot = { input: ValuationModelInput; output: ValuationModelOutput; persisted: boolean; version: string };

// A valuation and a waterfall share a timestamp, but have different dependencies.
// Compare the effective inputs and their source revisions, not elapsed time.
const pricingVersion = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export type DiagnosticSeverity = "critical" | "warning" | "info";
export type SanityTier = "impossible" | "implausible" | "improbable" | "reconcile";

export interface DiagnosticEvidenceRef {
  evidenceId: string;
  materialTitle: string;
  locationValue: string;
  quote: string;
}

export interface TermSheetFlag {
  id: string;
  code: string;
  severity: DiagnosticSeverity;
  titleZh: string;
  titleEn: string;
  explanationZh: string;
  explanationEn: string;
  evidence: DiagnosticEvidenceRef;
}

export interface SanityCheckFinding {
  id: string;
  tier: SanityTier;
  category: string;
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
  evidence?: DiagnosticEvidenceRef | undefined;
}

export interface CashValleyAssessment {
  status: "covered" | "tight" | "underfunded" | "insufficient_data";
  monthlyBurn: number | null;
  cashBalance: number | null;
  cashCurrency?: string;
  runwayMonths: number | null;
  postRoundRunwayMonths: number | null;
  conflatesProfitWithCash: boolean;
  summaryZh: string;
  summaryEn: string;
  evidence: DiagnosticEvidenceRef[];
}

export interface PrivateCleanupFlag {
  id: string;
  code: string;
  severity: DiagnosticSeverity;
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
  evidence?: DiagnosticEvidenceRef | undefined;
}

export interface DealDiagnosticsReport {
  dealId: string;
  generatedAt: string;
  summaryCounts: {
    termSheetCritical: number;
    termSheetWarning: number;
    reconcileCount: number;
    impossibleCount: number;
    implausibleCount: number;
    improbableCount: number;
    cleanupCount: number;
  };
  termSheetFlags: TermSheetFlag[];
  sanityChecks: SanityCheckFinding[];
  cashValley: CashValleyAssessment;
  privateCleanupFlags: PrivateCleanupFlag[];
}

interface TermSheetRule {
  code: string;
  severity: DiagnosticSeverity;
  pattern: RegExp;
  titleZh: string;
  titleEn: string;
  explanationZh: string;
  explanationEn: string;
}

const TERM_SHEET_RULES: TermSheetRule[] = [
  {
    code: "liq_pref_gt_1x",
    severity: "critical",
    pattern: /(?<![\d.])(?:1\.0*[1-9]\d*|(?:[2-9]|\d{2,})(?:\.\d+)?)\s*(?:x|×|倍)\s*(?:liquidation\s+pref|liq\.?\s*pref|优先清算|清算优先)|(?:双倍|两倍|多倍)\s*(?:优先清算|清算优先)/i,
    titleZh: "高于 1x 优先清算权（Liquidation Preference > 1x）",
    titleEn: ">1x Liquidation Preference Overhang",
    explanationZh: "高于 1x 的优先清算权会制造“名义估值幻觉”：在中等退出估值下，投资人先拿走多倍本金，创始人与员工普通股实际收益大幅缩水。",
    explanationEn: "Liquidation preference above 1x creates a headline valuation illusion: in moderate exits, preferred holders absorb proceeds before common equity sees $1.",
  },
  {
    code: "participating_preferred",
    severity: "critical",
    pattern: /(?:participating\s+preferred|double\s*dip|参与分配优先股|双重参与|参与优先清算)/i,
    titleZh: "参与分配优先股 / 双重参与（Participating Preferred）",
    titleEn: "Participating Preferred ('Double Dip')",
    explanationZh: "投资人先拿回优先清算本金，再按持股比例参与剩余分配；若无明确收益上限（Cap），会严重侵蚀普通股与后续轮次激励。",
    explanationEn: "Investor takes liquidation preference off the top AND participates pro-rata in residual proceeds. Without a cap, this heavily taxes common holders.",
  },
  {
    code: "full_or_ipo_ratchet",
    severity: "critical",
    pattern: /(?:full\s+ratchet|ipo\s+ratchet|完全棘轮|全棘轮|上市棘轮|IPO\s*对赌|估值补差)/i,
    titleZh: "完全棘轮 / IPO 棘轮条款（Full / IPO Ratchet）",
    titleEn: "Full Ratchet / IPO Ratchet Anti-Dilution",
    explanationZh: "棘轮条款在降价融资或低价 IPO 时把早期投资人保护转嫁为创始人极度稀释，往往掩盖了不合理的账面高估值。",
    explanationEn: "Full or IPO ratchets shift downside valuation risk entirely onto founders and earlier holders, often masking an inflated headline valuation.",
  },
  {
    code: "seniority_stack",
    severity: "warning",
    pattern: /(?:senior\s+liquidation|seniority\s+stack|优先于前轮|清算顺位优先|stacked\s+preference)/i,
    titleZh: "清算顺位堆叠（Liquidation Seniority Stack）",
    titleEn: "Liquidation Seniority Stack",
    explanationZh: "分层清算顺位（Seniority）而非同顺位（Pari Passu）会在后续融资中不断垒高清算门槛，导致早期股东和创始人退出激励失衡。",
    explanationEn: "Stacked seniority (rather than pari passu) compounds liquidation overhang across rounds and misaligns exit incentives between early and late investors.",
  },
  {
    code: "pre_money_esop_shuffle",
    severity: "warning",
    pattern: /(?:pre-?money\s+(?:option\s+pool|esop)|option\s+pool\s+shuffle|投前期权池|投前\s*ESOP)/i,
    titleZh: "投前期权池稀释归属（Pre-Money Option Pool Shuffle）",
    titleEn: "Pre-Money Option Pool Shuffle",
    explanationZh: "要求在投前预留大比例期权池，实质上由创始人单方面承担全部稀释，真实投前估值低于纸面报价。",
    explanationEn: "Carving an unallocated ESOP pool out of pre-money shifts dilution entirely to founders, lowering the effective pre-money valuation.",
  },
  {
    code: "uncapped_safe",
    severity: "warning",
    pattern: /(?:uncapped\s+safe|no\s+valuation\s+cap|无估值上限|无上限\s*SAFE)/i,
    titleZh: "无估值上限 SAFE / 可转债（Uncapped SAFE）",
    titleEn: "Uncapped SAFE / Convertible Note",
    explanationZh: "无估值上限（Uncapped）会让早期投资人在下一轮暴涨时无法锁定合理入场价，承担早期风险却拿不到早期定价。",
    explanationEn: "Uncapped SAFEs expose early investors to paying a near-next-round price despite taking seed-stage risk.",
  },
  {
    code: "founder_vesting_or_control",
    severity: "warning",
    pattern: /(?:no\s+founder\s+vesting|无创始人成熟期|无\s*vesting|pay-?to-?play|drag-?along|强卖权)/i,
    titleZh: "创始人成熟期 / 控制权条款关注点（Vesting / Drag-Along / Pay-to-Play）",
    titleEn: "Founder Vesting / Control Clause Flag",
    explanationZh: "检测到关于创始人股权成熟期缺失、强卖权（Drag-Along）或 Pay-to-Play 条款的提及，需在 Term Sheet 谈判阶段核查具体触发条件。",
    explanationEn: "Detected reference to missing founder vesting, drag-along, or pay-to-play provisions. Review exact trigger thresholds before signing.",
  },
];

function toRef(ev: VcEvidenceItem): DiagnosticEvidenceRef {
  return {
    evidenceId: ev.id,
    materialTitle: ev.materialTitle,
    locationValue: ev.locationValue,
    quote: ev.quotedText.slice(0, 220),
  };
}

/** Pure diagnostic scanner — unit-testable without SQLite */
export function runDealDiagnostics(params: {
  dealId: string;
  requestedCheckSize: number | null;
  evidence: VcEvidenceItem[];
  claims: Array<Pick<VcClaimItem,"id" | "metricKey" | "normalizedValueNumeric" | "evidence">>;
  openConflicts: Array<{ id: string; metricKey: string; periodLabel?: string; summary: string; conflictKind: string; values?: string[]; verified?: { stated: string; independent: boolean } | null }>;
  latestRunCriteria: Array<{ criterionKey: string; label: string; rawScore: number | null; verified: boolean }>;
  /** Explicit foreign-currency units per USD. The legacy scalar supports only CNY. */
  fxRates?: Partial<Record<string, number | null>>;
  fxRate?: number | null;
}): DealDiagnosticsReport {
  // Scan only active, non-public-lead primary materials + analyst notes
  const primaryEvidence = params.evidence.filter((e) => !e.disabledAt && !e.publicLead);

  // 1. Term Sheet Toxic Clause Scanner
  const termSheetFlags: TermSheetFlag[] = [];
  const seenTermCodes = new Set<string>();
  for (const ev of primaryEvidence) {
    for (const rule of TERM_SHEET_RULES) {
      if (seenTermCodes.has(rule.code)) continue;
      // Do not turn explicit exclusions (e.g. "1x non-participating preferred") into risks.
      const hits = ev.quotedText.matchAll(new RegExp(rule.pattern.source, "gi"));
      const hit = Array.from(hits).find((match) => {
        const before = ev.quotedText.slice(Math.max(0, match.index - 40), match.index);
        return !/(?:\b(?:no|not|without|non|exclude[ds]?)\b[\s‐‑–—-]*(?:(?:a|any|the)\s+)?|非|不|无|没有|取消|不设|不含|不适用|不采用|不包括|不享有)\s*$/i.test(before);
      });
      if (hit) {
        seenTermCodes.add(rule.code);
        termSheetFlags.push({
          id: `ts-${rule.code}`,
          code: rule.code,
          severity: rule.severity,
          titleZh: rule.titleZh,
          titleEn: rule.titleEn,
          explanationZh: rule.explanationZh,
          explanationEn: rule.explanationEn,
          evidence: { ...toRef(ev), quote: ev.quotedText.slice(Math.max(0, hit.index - 80), hit.index + hit[0].length + 120) },
        });
      }
    }
  }

  // 2. 3-Tier Narrative Sanity Check (Impossible / Implausible / Improbable)
  const sanityChecks: SanityCheckFinding[] = [];

  // 2a. Retain legacy finding IDs for existing risk links. Different definitions can both be valid.
  const DIAG_METRIC_ZH: Record<string, string> = {
    arr: "ARR", mrr: "MRR", revenue: "营业收入", net_income: "净利润", net_income_adjusted: "扣非净利润", net_income_parent: "归母净利润", net_income_standalone: "母公司净利润", revenue_standalone: "母公司营业收入", gross_margin: "毛利率",
    net_revenue_retention: "净留存率 (NRR)", customer_count: "付费客户数", headcount: "员工人数",
    valuation: "估值", funding_raised: "融资金额",
  };
  const fmtDiagValueZh = (raw: string): string => {
    const s = raw.trim().replace(/ count$/, "");
    const pct = /^(-?[\d,]+(?:\.\d+)?)\s*(%|percent)$/i.exec(s);
    if (pct) return `${pct[1]}%`;
    const m = /^(-?[\d,]+(?:\.\d+)?)\s*(CNY|RMB|USD|GBP|EUR|SGD)(\/year|\/month)?$/i.exec(s);
    if (!m) return s;
    const n = Number(m[1]!.replace(/,/g, ""));
    if (!Number.isFinite(n)) return s;
    const cur = m[2]!.toUpperCase();
    const suf = m[3] === "/year" ? "/年" : m[3] === "/month" ? "/月" : "";
    if (cur === "CNY" || cur === "RMB") {
      if (Math.abs(n) >= 1e8) return `${Number((n / 1e8).toFixed(2))} 亿元${suf}`;
      if (Math.abs(n) >= 1e4) return `${Number((n / 1e4).toFixed(1))} 万元${suf}`;
    }
    if (Math.abs(n) >= 1e9) return `${cur} ${Number((n / 1e9).toFixed(2))}B${suf}`;
    if (Math.abs(n) >= 1e6) return `${cur} ${Number((n / 1e6).toFixed(2))}M${suf}`;
    return `${cur} ${n.toLocaleString("en-US")}${suf}`;
  };
  for (const conflict of params.openConflicts) {
    if (conflict.conflictKind === "value_mismatch") {
      const mZh = DIAG_METRIC_ZH[conflict.metricKey.toLowerCase()] ?? conflict.metricKey.toUpperCase();
      const periodSuffix = conflict.periodLabel && conflict.periodLabel !== "unspecified" ? `（${conflict.periodLabel}）` : "";
      const metricEn = /^(arr|mrr|nrr)$/i.test(conflict.metricKey)
        ? conflict.metricKey.toUpperCase() : conflict.metricKey.replace(/_/g, " ");
      const reconcileEn = conflict.verified
        ? (conflict.verified.independent ? "An analyst has verified the figure. Review the remaining risks separately."
          : "Reconciled against company documents. Independent verification is outstanding.")
        : /^(arr|mrr)$/i.test(conflict.metricKey)
          ? "Check active contracts against recurring invoices and exclude one-off fees."
          : "Check the definitions and reporting dates against the underlying records.";
      const valuesZh = conflict.values?.length ? conflictValues(conflict.values, fmtDiagValueZh) : conflict.summary;
      sanityChecks.push({
        id: `sanity-impossible-conflict-${conflict.id}`,
        tier: "reconcile",
        category: "financial_consistency",
        titleZh: `数据冲突：${mZh}${periodSuffix}`,
        titleEn: `Figures to reconcile: ${metricEn}${conflict.periodLabel && conflict.periodLabel !== "unspecified" ? ` (${conflict.periodLabel})` : ""}`,
        detailZh: `材料列示的数值不同：${valuesZh}。${conflict.verified ? `${conflict.verified.independent ? `人工已核实为 ${conflict.verified.stated}` : `对账后暂用 ${conflict.verified.stated}，依据是公司自己的材料，合同和流水待独立核实`}。风险状态以尽调登记为准。` : conflict.metricKey.toLowerCase() === "arr" ? "核对合同与订阅明细，区分经常性订阅和一次性实施服务。一次性费用不计入 ARR。" : "先核对统计口径、期间与原始凭证。"}`,
        detailEn: reconcileEn,
      });
    }
  }

  // 2b. Impossible / Implausible numeric bounds in extracted claims
  for (const c of params.claims) {
    const val = c.normalizedValueNumeric;
    const mk = (c.metricKey ?? "").toLowerCase();
    const refEv = c.evidence[0]
      ? {
          evidenceId: c.evidence[0].id,
          materialTitle: c.evidence[0].materialTitle,
          locationValue: c.evidence[0].locationValue,
          quote: c.evidence[0].quotedText.slice(0, 220),
        }
      : undefined;

    if (val != null && mk.includes("gross_margin") && (val > 100 || val < -100)) {
      sanityChecks.push({
        id: `sanity-impossible-gm-${c.id}`,
        tier: "implausible",
        category: "unit_economics",
        titleZh: `毛利率异常（${val}%）`,
        titleEn: `Unusual Gross Margin (${val}%)`,
        detailZh: `毛利率低于 -100% 可能源于销售成本超过收入的两倍。高于 100% 时请核查成本冲回及收入、成本的符号和口径。`,
        detailEn: `Verify revenue, cost reversals and signs. Gross margin can fall below -100% when cost of sales exceeds twice positive revenue.`,
        evidence: refEv,
      });
    }
    if (val != null && (mk.includes("nrr") || mk.includes("ndr") || mk === "net_revenue_retention") && val > 300) {
      sanityChecks.push({
        id: `sanity-implausible-nrr-${c.id}`,
        tier: "implausible",
        category: "retention",
        titleZh: `异常高净留存率 NRR（${val}%）`,
        titleEn: `Extreme Outlier NRR (${val}%)`,
        detailZh: `NRR 高于 300% 极不常见，往往源于极小基数（如 1–2 家种子客户扩容）或把新客收入混入了留存计算。`,
        detailEn: `NRR above 300% is highly implausible at scale and usually stems from a tiny cohort base or mixing new-logo revenue into retention.`,
        evidence: refEv,
      });
    }
    if (val != null && mk.includes("ltv_cac") && val > 25) {
      sanityChecks.push({
        id: `sanity-implausible-ltvcac-${c.id}`,
        tier: "implausible",
        category: "unit_economics",
        titleZh: `异常高 LTV/CAC（${val}x）`,
        titleEn: `Implausibly High LTV/CAC (${val}x)`,
        detailZh: `LTV/CAC > 25x 通常意味着漏算了销售团队人力成本（只算了广告投放费）或高估了客户生命周期。`,
        detailEn: `LTV/CAC > 25x typically omits fully-loaded sales/CS payroll in CAC or assumes unrealistically low churn.`,
        evidence: refEv,
      });
    }
  }

  // 2c. Scan text for classic top-down TAM-only sizing ("just 1% of a $100B market") -> Improbable
  const tamShortcutEv = primaryEvidence.find((e) =>
    /(?:只要拿到|仅需占据|just\s+[0-9.]+%\s+of\s+(?:a|the)\s+\$?\d+|capture\s+1%\s+of)/i.test(e.quotedText),
  );
  if (tamShortcutEv) {
    sanityChecks.push({
      id: "sanity-improbable-tam-shortcut",
      tier: "improbable",
      category: "market_sizing",
      titleZh: "自上而下“占 1% 市场”估算（Top-Down TAM Fallacy）",
      titleEn: "Top-Down '1% of Market' Sizing Shortcut",
      detailZh: "仅用大市场乘以小比例推算收入，缺乏自下而上的目标客户数 × 客单价（Bottom-Up）验证，商业落地概率需重点核实。",
      detailEn: "Relying on a top-down percentage of a massive TAM without bottom-up customer count × ACV math is a classic fundraising red flag.",
      evidence: toRef(tamShortcutEv),
    });
  }

  // 2d. Improbable / Unverified high scores (4/4 resting solely on founder_claim)
  const unverifiedFours = params.latestRunCriteria.filter((c) => c.rawScore === 4 && !c.verified);
  if (unverifiedFours.length > 0) {
    sanityChecks.push({
      id: "sanity-improbable-unverified-4s",
      tier: "improbable",
      category: "verification_gap",
      titleZh: `${unverifiedFours.length} 项满分（4/4）目前仅凭创始人自述`,
      titleEn: `${unverifiedFours.length} Top Score(s) (4/4) Rest Solely on Founder Claims`,
      detailZh: `涉及：${unverifiedFours.map((u) => u.label).slice(0, 4).join("、")}。商业叙事虽强，但在看到银行流水/审计报表/客户访谈前属于待核实高假设。`,
      detailEn: `Includes: ${unverifiedFours.map((u) => u.label).slice(0, 4).join(", ")}. Strong narrative, but requires third-party verification before IC sign-off.`,
    });
  }

  // 3. Cash runway. A fund's own check is not the full round. Amounts here are
  // always in base units. Never infer a currency or a scale from their size.
  type Figure = { value: number; currency: string; ev: VcEvidenceItem };
  const cashFigures = new Map<string, Figure>();
  const burnFigures = new Map<string, Figure>();
  const roundFigures = new Map<string, Figure>();
  const reportedMonths = new Set<number>();
  const cashEvidence: DiagnosticEvidenceRef[] = [];
  const cite = (ev: VcEvidenceItem) => {
    if (!cashEvidence.some((ref) => ref.evidenceId === ev.id)) cashEvidence.push(toRef(ev));
  };
  const add = (figures: Map<string, Figure>, figure: Figure) => {
    const key = figure.currency + ":" + figure.value;
    if (Number.isFinite(figure.value) && !figures.has(key)) figures.set(key, figure);
  };
  const unique = (figures: Map<string, Figure>) => figures.size === 1 ? figures.values().next().value : undefined;
  let conflatesProfitWithCash = false;
  const pageId = (ev: VcEvidenceItem) => [ev.sourceVersionId,ev.materialTitle,ev.locationValue].join(":");
  const materialScale = new Map<string, number>();
  const materialCurrency = new Map<string, string>();
  for (const ev of primaryEvidence) {
    if (ev.evidenceType === "analyst_note") continue;
    const mScale = /\(\s*(?:unaudited;\s*)?(?:all\s+)?(?:amounts?\s+)?(?:(?:in|expressed\s+in)\s+)?(?:(?:RMB|CNY|USD|GBP|EUR|SGD|US\$|S\$|[$£€¥￥])\s*)?(?:in\s+)?(thousands|millions|billions)\b|单位\s*[:：]\s*(千元|万元|百万元|亿元)/i.exec(ev.quotedText);
    if (mScale) {
      const tok = (mScale[1] ?? mScale[2] ?? "").toLowerCase();
      const factor = tok === "billions" ? 1e9 : tok === "millions" || tok === "百万元" ? 1e6 : tok === "亿元" ? 1e8 : tok === "万元" ? 1e4 : 1e3;
      materialScale.set(pageId(ev), factor);
      const token = mScale[0];
      const stated = /\b(USD|GBP|EUR|SGD)\b/i.exec(token)?.[1]?.toUpperCase()
        ?? (/\b(?:RMB|CNY)\b|人民币|元|[¥￥]/i.test(token) ? "CNY"
          : /£/.test(token) ? "GBP" : /€/.test(token) ? "EUR" : /S\$/i.test(token) ? "SGD" : /\$/.test(token) ? "USD" : null);
      if (stated) materialCurrency.set(pageId(ev), stated);
    }
  }
  for (const ev of primaryEvidence) {
    if (ev.evidenceType === "analyst_note") continue;
    for (const m of ev.quotedText.matchAll(/(?:runway|现金跑道|账上现金可支撑)\s*[:：约]?\s*(\d+(?:\.\d+)?)\s*(?:months|个月|月)/gi)) {
      const before = ev.quotedText.slice(0,m.index).split(/[;；。!?]|\.(?=\s)/).at(-1) ?? "";
      const after = ev.quotedText.slice(m.index!+m[0].length).split(/[;；。!?]|\.(?=\s)/)[0] ?? "";
      if (conditionalRunway(before + m[0] + after) || /(?:预计|预测|目标|计划|\b(?:target|forecast|projected|pro forma)\b)/i.test(before)) continue;
      if (Number.isFinite(Number(m[1]))) reportedMonths.add(Number(m[1]));
      cite(ev);
    }
    // Limit each match to the immediately following value or labelled table cell.
    // A missing cash value must never pick up the next field's burn or currency.
    const collect = (label: RegExp, figures: Map<string, Figure>) => {
      for (const match of ev.quotedText.matchAll(label)) {
        const tail = ev.quotedText.slice(match.index + match[0].length, match.index + match[0].length + 100)
          .replace(/^\s*(?:\|\s*(?:[^|\n:：]{1,20}[:：])?)?\s*/, "")
          .replace(/(\d)\s*(千万|百万|万|亿)?元(?:人民币)?/g, "$1$2人民币")
          .replace(/,(?!\d)/g, "，");
        const [quote] = quotedAmounts(match[0] + tail, new RegExp("^" + match[0], "i"));
        if (quote) add(figures, { value: quote.amount, currency: quote.currency, ev });
      }
    };
    const row = /^(?:cash\s+and\s+cash\s+equivalents|现金及现金等价物)\s+([$£€￥¥]?)\s*([\d,]+(?:\.\d+)?)(?:\s+[$£€￥¥]?\s*[\d,]+(?:\.\d+)?)+\s*$/i.exec(ev.quotedText.trim());
    if (row) {
      const factor = materialScale.get(pageId(ev));
      const explicitCurrency = row[1] === "£" ? "GBP" : row[1] === "€" ? "EUR" : /[¥￥]/.test(row[1]!) ? "CNY" : null;
      const statedCurrency = explicitCurrency ?? materialCurrency.get(pageId(ev)) ?? (row[1] === "$" ? "USD" : null);
      if (factor && statedCurrency) add(cashFigures, {
        value: Number(row[2]!.replace(/,/g,"")) * factor,
        currency: statedCurrency, ev,
      });
    } else if (!/cash and cash equivalents,\s*(?:beginning|ending)|restricted cash/i.test(ev.quotedText)) {
      collect(/现金余额|账面现金|cash balance|cash position|cash and cash equivalents/gi, cashFigures);
    }
    collect(/月均净现金消耗|月净现金消耗|月均净消耗|月烧钱|monthly (?:net )?burn/gi, burnFigures);
    if (quotedFields.roundRaiseAmount.test(ev.quotedText) || /\b(?:seed|series\s+[a-l])\b/i.test(ev.quotedText)) {
      for (const {clause, scope} of transactionClauses(ev.quotedText)) {
        if (scope !== "current") continue;
        for (const quote of primaryRoundAmounts(clause)) {
          add(roundFigures, { value: quote.amount, currency: quote.currency, ev });
        }
      }
    }
    if (/(?:盈亏平衡|break-?even|ebitda\s*positive|净利转正)/i.test(ev.quotedText) && !/(?:operating\s+cash\s+flow|自由现金流|经营现金流|working\s+capital|应收账款)/i.test(ev.quotedText)) {
      conflatesProfitWithCash = true;
      if (cashEvidence.length < 3) cite(ev);
    }
  }
  const cash = unique(cashFigures);
  const burn = unique(burnFigures);
  const raise = params.openConflicts.some((c) => c.metricKey === "funding_raised") ||
    (roundFigures.size && (includesSecondary(primaryEvidence) || mixedActiveRounds(primaryEvidence))) ? undefined : unique(roundFigures);
  const reportYear = (figure: Figure | undefined) => {
    const text = figure?.ev.quotedText ?? "";
    const dated = [...text.matchAll(/(?:\b(?:as\s+(?:of|at)|in|for|FY|ended|ending|at|on)\s+|截至\s*)(20\d{2})(?!\d|\.\d)|\b(20\d{2})(?=\s*年)/gi)];
    const years = new Set(dated.map(match => match[1] ?? match[2]));
    return years.size === 1 ? [...years][0] : null;
  };
  const cashYear = reportYear(cash), burnYear = reportYear(burn);
  const incompatiblePeriods = cashYear != null && burnYear != null && cashYear !== burnYear;
  const roundMonths = (n: number) => Math.round(n * 10) / 10;
  let monthlyBurn: number | null = null;
  let cashBalance: number | null = cash?.value ?? null;
  if (cash) {
    cite(cash.ev);
    cashEvidence.sort((a,b)=>Number(b.evidenceId===cash.ev.id)-Number(a.evidenceId===cash.ev.id));
  }
  let runwayMonths = reportedMonths.size === 1 ? [...reportedMonths][0]! : null;
  let postRoundRunwayMonths: number | null = null;
  let cashStatus: CashValleyAssessment["status"] = "insufficient_data";
  let cashSummaryZh = "请补充同一币种的现金余额、月均净现金消耗和整轮融资金额，并核对分月现金流预测。";
  let cashSummaryEn = "Confirm the cash balance, monthly net burn and round size in one currency. Obtain a monthly cash flow forecast.";
  if (incompatiblePeriods && cash && burn) {
    cite(burn.ev);
    cashSummaryZh = `现金余额与月净消耗来自不同年份（${cashYear}、${burnYear}），不能据此估算当前或融资后跑道。请确认同一基准期的现金余额和月净消耗。`;
    cashSummaryEn = `Cash balance and monthly net burn refer to different years (${cashYear} and ${burnYear}). Use a matching reporting period before estimating current or post-round runway.`;
  } else if (cash && burn && cash.currency === burn.currency && burn.value > 0) {
    cashBalance = cash.value;
    monthlyBurn = burn.value;
    runwayMonths = roundMonths(cash.value / burn.value);
    cite(cash.ev);
    cite(burn.ev);
    const pair = raise?.currency === "USD" ? cash.currency : cash.currency === "USD" ? raise?.currency : undefined;
    const rate = pair && pair !== "USD" ? (params.fxRates?.[pair] ?? (pair === "CNY" ? params.fxRate : null)) : null;
    const convert = rate && Number.isFinite(rate) && rate > 0
      ? (raise?.currency === "USD" ? rate : cash.currency === "USD" ? 1 / rate : null)
      : null;
    const scale = raise?.currency === cash.currency ? 1 : convert;
    const post = raise && scale ? (cash.value + raise.value * scale) / burn.value : null;
    if (raise && post != null && Number.isFinite(post)) {
      cite(raise.ev);
      postRoundRunwayMonths = roundMonths(post);
      cashStatus = post >= 18 ? "covered" : post >= 12 ? "tight" : "underfunded";
    }
    const amount = (n: number) => n.toLocaleString("en-US");
    const fx = convert ? " (1 USD = " + rate + " " + pair + ")" : "";
    const afterZh = postRoundRunwayMonths != null && raise
      ? "若整轮 " + amount(raise.value) + " " + raise.currency + fx + " 全部到账且月消耗不变，融资后约 " + postRoundRunwayMonths + " 个月。"
      : "整轮融资额或对应币种的汇率尚待明确，暂不判断融资后跑道。";
    const afterEn = postRoundRunwayMonths != null && raise
      ? " After the full " + amount(raise.value) + " " + raise.currency + fx + " raise at unchanged burn, ~" + postRoundRunwayMonths + " months."
      : " Confirm the full round amount or applicable exchange rate to estimate post-round runway.";
    cashSummaryZh = "按材料计算，融资前现金跑道约 " + runwayMonths + " 个月（现金 " + amount(cash.value) + " ÷ 月净消耗 " + amount(burn.value) + "，单位 " + cash.currency + "）。" + afterZh + "数据未核实，请核对分月现金流。";
    cashSummaryEn = "Pre-round runway ~" + runwayMonths + " months from cash " + amount(cash.value) + " ÷ monthly burn " + amount(burn.value) + " in " + cash.currency + "." + afterEn + " Unverified.";
  } else if (runwayMonths != null) {
    cashSummaryZh = "材料披露现金跑道约 " + runwayMonths + " 个月，未核实。仅凭披露时长无法判断整轮融资是否足够。";
    cashSummaryEn = "Reported runway ~" + runwayMonths + " months, unverified. This alone cannot establish post-round funding adequacy.";
  }

  // 4. Private Company Financial Clean-up & Key-Person Risk
  const privateCleanupFlags: PrivateCleanupFlag[] = [];
  const checkCleanup = (code: string, severity: DiagnosticSeverity, regex: RegExp, titleZh: string, titleEn: string, detailZh: string, detailEn: string) => {
    const match = primaryEvidence.find((e) => regex.test(e.quotedText));
    if (match) {
      privateCleanupFlags.push({ id: `clean-${code}`, code, severity, titleZh, titleEn, detailZh, detailEn, evidence: toRef(match) });
    }
  };

  checkCleanup(
    "key_person_risk",
    "warning",
    /(?:solo\s+founder|单一创始人|核心大客户由创始人亲自|founder-?led\s+sales|个人关系绑定)/i,
    "核心人依赖风险（Key-Person Risk）",
    "Key-Person Dependency Risk",
    "材料显示业务或核心销售高度依赖创始人个人，未上市公司估值需考虑核心人折价及关键人保险/竞业条款。",
    "Business or key sales rely heavily on a single founder. Factor key-person discount and retention/non-compete covenants into valuation.",
  );
  const customer = primaryEvidence.find(e => e.evidenceType !== "analyst_note" && e.aiProcessingAllowed !== false
    && e.storageAllowed !== false && e.quotedText.normalize("NFKC").split(/[;；。!?]|\.(?=\s)/).some(s=>customerExposure(s)));
  if (customer) privateCleanupFlags.push({
    id:"clean-customer_concentration", code:"customer_concentration", severity:"warning",
    titleZh:"核对客户收入集中度", titleEn:"Review customer revenue concentration",
    detailZh:"按披露期间核对主要客户的收入贡献、合同到期日和续约安排。收入占比不能直接当作损失。",
    detailEn:"Review customer revenue shares, contract expiry and renewal terms for the reported period. The share is not a realised loss.",
    evidence:toRef(customer),
  });
  checkCleanup(
    "adjusted_ebitda_addbacks",
    "info",
    /(?:adjusted\s+ebitda|non-?gaap|经调整利润|研发费用资本化|capitalized\s+r&d)/i,
    "非经常性调整 / 研发资本化洗数提示",
    "Adjusted EBITDA / R&D Capitalization Clean-up",
    "材料使用经调整口径或研发资本化，建议还原真实经营现金流，并核查创始人薪酬是否按市场公允价计入成本。",
    "Materials cite Adjusted EBITDA or capitalized R&D. Normalize to true operating cash flow and verify market-rate founder compensation.",
  );
  checkCleanup(
    "ltm_forward_mixing",
    "warning",
    /(?:forward\s+arr|projected\s+revenue|预计\s*202[6-9]\s*(?:营收|ARR)).*(?:估值|multiple|倍数|valuation)/i,
    "估值口径核查：警惕 LTM 与 Forward 错配",
    "Valuation Basis Check: LTM vs Forward Consistency",
    "材料按未来预测收入对标估值倍数，需确保可比公司倍数同样是 Forward 口径，切忌用 LTM 高倍数乘以 Forward 预测收入。",
    "Valuation references forward projected revenue. Ensure peer multiples are on a matching Forward basis rather than LTM multiples.",
  );

  return {
    dealId: params.dealId,
    generatedAt: new Date().toISOString(),
    summaryCounts: {
      termSheetCritical: termSheetFlags.filter((f) => f.severity === "critical").length,
      termSheetWarning: termSheetFlags.filter((f) => f.severity === "warning").length,
      reconcileCount: sanityChecks.filter((s) => s.tier === "reconcile").length,
      impossibleCount: sanityChecks.filter((s) => s.tier === "impossible").length,
      implausibleCount: sanityChecks.filter((s) => s.tier === "implausible").length,
      improbableCount: sanityChecks.filter((s) => s.tier === "improbable").length,
      cleanupCount: privateCleanupFlags.length,
    },
    termSheetFlags,
    sanityChecks,
    cashValley: {
      status: cashStatus,
      monthlyBurn,
      cashBalance,
      ...(cash ? {cashCurrency: cash.currency} : {}),
      runwayMonths,
      postRoundRunwayMonths,
      conflatesProfitWithCash,
      summaryZh: cashSummaryZh,
      summaryEn: cashSummaryEn,
      evidence: cashEvidence,
    },
    privateCleanupFlags,
  };
}

export class VcDealAnalyticsService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly workspace: VcCompanyWorkspaceService,
  ) {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS vc_deal_financial_models (
        deal_id TEXT PRIMARY KEY,
        valuation_input_json TEXT,
        waterfall_input_json TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  /**
   * The ARR the calculators start from, in millions of the model currency, with its basis. A verified judgment wins;
   * while sources disagree no single figure enters the default model.
   */
  private dealArr(dealId: string, currency: string): { millions: number | null; basis: ArrBasis } {
    type Row = { id: string; quote: string; source: string | null; metric_key: "arr" | "mrr" | "revenue"; value: number; unit: string | null; period: string | null };
    const live = this.sqlite.prepare(
      `SELECT id,metric_key,normalized_value_numeric value,normalized_unit unit,period_label period,claim_text quote,
        normalized_value_text marker,
        (SELECT ei.source_version_id FROM claim_evidence_links cel JOIN evidence_items ei ON ei.id=cel.evidence_item_id
           WHERE cel.claim_id=c.id AND cel.deleted_at IS NULL AND ei.disabled_at IS NULL ORDER BY cel.created_at LIMIT 1) source
       FROM claims c
       WHERE deal_id=? AND ((metric_key IN ('arr','mrr','revenue') AND normalized_value_numeric IS NOT NULL)
         OR (metric_key IS NULL AND verification_state='unknown' AND normalized_value_text LIKE '待核实 [%'))
         AND ${CLAIM_STANDS} AND claim_type<>'inference' ORDER BY created_at DESC`,
    ).all(dealId) as Array<Omit<Row, "metric_key" | "value"> & { metric_key: Row["metric_key"] | null; value: number | null; marker: string | null }>;
    const rows = live.filter((r): r is Row & { marker: string | null } => r.metric_key !== null && r.value !== null);
    const code = (unit: string | null) => /^(USD|CNY|SGD|GBP|EUR)\b/.exec(unit ?? "")?.[1];
    const year = (period: string | null) => Number(/20\d{2}/.exec(period ?? "")?.[0] ?? 0);
    const none = { millions: null, basis: { kind: "assumption" as const } };
    const pending = (metric: Row["metric_key"], issue: ArrBasis["issue"], conflict = false) =>
      ({ millions: null, basis: { kind: conflict ? "unverified_conflict" : "assumption", metric, issue } as ArrBasis });
    const build = (amount: number, original: string | undefined, basis: ArrBasis) => {
      const model = currency.toUpperCase() === "RMB" ? "CNY" : currency.toUpperCase();
      const fxCurrency = original === "USD" ? model : original;
      const fx = fxCurrency && (model === "USD" || original === "USD") ? this.fxRate(dealId, fxCurrency) : null;
      const rate = !original ? undefined : original === model ? 1 : !fx ? undefined : original === "USD" ? 1 / fx : fx;
      // No rate is ever guessed: without one the figure is reported but not used.
      if (!rate) return original ? { millions: null, basis: { ...basis, kind: "fx_missing" as const, settled: basis.kind, originalAmount: amount, originalCurrency: original } } : none;
      return { millions: amount / rate / 1_000_000, basis: { ...basis, originalAmount: amount, originalCurrency: original!, ...(original === model ? {} : { fxRate: rate, fxCurrency: fxCurrency! }) } };
    };
    for (const metric of ["arr", "mrr", "revenue"] as const) {
      // Select the observation date before filtering currencies. Otherwise a
      // newer, unreadable amount silently resurrects an older priced snapshot.
      const all = rows.filter(r => r.metric_key === metric);
      const unclear = live.filter(r => !r.metric_key && r.marker?.startsWith(`待核实 [${metric}]`));
      if (!all.length) {
        if (unclear.length) return pending(metric, "unclear");
        continue;
      }
      const latest = Math.max(...all.map((r) => year(r.period)));
      const pendingCurrent = metric === "revenue" ? unclear.some(r => !year(r.period) || year(r.period) >= latest)
        : unclear.length > 0 && currentRunRates([...all, ...unclear]).some(r => !r.metric_key);
      if (pendingCurrent) return pending(metric, "unclear");
      const dated = all.filter((r) => year(r.period) === latest);
      // A partial period must not silently stand in for annual revenue.
      const group = metric === "revenue" ? dated.filter(r => /^(?:FY)?20\d{2}(?:-FY)?$/i.test(r.period ?? "")) : currentRunRates(all);
      if (!group.length) return pending(metric, "period");
      if (group.some(r => !Number.isFinite(r.value) || r.value <= 0)) return pending(metric, "unclear");
      if (!group.some(r => code(r.unit))) return pending(metric, "currency");
      const times = metric === "mrr" ? 12 : 1;
      const verified = metric === "arr" ? this.verifiedArr(dealId, group) : null;
      const currencies = new Set(group.map((r) => code(r.unit)));
      if (verified && (verified.currency || currencies.size === 1)) return build(verified.amount, verified.currency ?? code(group[0]!.unit), { kind: verified.independent ? "verified" : "reconciled", metric, author: verified.author });
      if (metric !== "revenue" && group.some(r => !code(r.unit))) return pending(metric, "currency", true);
      if (new Set(group.map(r => r.period)).size > 1 && new Set(group.map(r => r.value)).size > 1)
        return pending(metric, "period", true);
      let conflicted = new Set(group.map((r) => `${r.unit}:${r.value}`)).size > 1;
      // The same filing may restate exact annual revenue in a rounded headline
      // without a currency. Never use that headline as the price-model input.
      const first = group[0]!;
      let exactRevenue: Row | undefined;
      if (metric === "revenue" && conflicted && first.source && group.every(r =>
        r.source === first.source && r.period === first.period)) {
        const readings = group.map(row => ({ row, step: reportedStep(row.quote, row.value) }));
        const exact = readings.filter(r => r.step > 0 && code(r.row.unit)).sort((a, b) => a.step - b.step)[0];
        if (exact && readings.every(({ row, step }) =>
          (row.unit === exact.row.unit || row.unit === "currency_unspecified") &&
          (row.value === exact.row.value || (step > exact.step && Math.abs(row.value - exact.row.value) <= step / 2)))) {
          exactRevenue = exact.row;
          conflicted = false;
        }
      }
      // An FX gap must not hide an unresolved dispute or elevate its low number into a headline.
      // Both values remain available in the evidence comparison; the calculation has no default winner.
      if (conflicted) return { millions: null, basis: { kind: "unverified_conflict", metric } };
      const selected = exactRevenue ?? [...group].sort((x, y) => x.value - y.value)[0]!;
      // ARR and annualised MRR are distinct quantities. Only test a common
      // monthly snapshot, in its own currency, allowing for display rounding.
      if (metric === "arr" && selected.period && /^20\d{2}-(?:0[1-9]|1[0-2])$/.test(selected.period)) {
        const monthly = rows.filter(r => r.metric_key === "mrr" && r.period === selected.period);
        const mismatch = monthly.some(r => {
          const tolerance = (reportedStep(selected.quote, selected.value) + 12 * reportedStep(r.quote, r.value)) / 2;
          return code(r.unit) !== code(selected.unit) || Math.abs(selected.value - r.value * 12) > tolerance;
        });
        if (mismatch) return pending(metric, "run_rate", true);
      }
      const source = this.sqlite.prepare("SELECT dm.title,ei.id evidenceId,ei.location_value loc FROM claim_evidence_links cel JOIN evidence_items ei ON ei.id=cel.evidence_item_id JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE cel.claim_id=? AND cel.deleted_at IS NULL AND cel.relationship='supports' AND dm.deleted_at IS NULL AND ei.disabled_at IS NULL ORDER BY ei.block_index LIMIT 1").get(selected.id) as { title: string; loc: string; evidenceId: string } | undefined;
      return build(selected.value * times, code(selected.unit), { kind: "company_stated", metric, ...(source ? { evidenceId: source.evidenceId, citation: `${source.title} · ${source.loc}` } : {}) });
    }
    return none;
  }

  /** A rate is usable only for its explicit foreign-currency/USD pair. */
  private fxRate(dealId: string, currency = "CNY"): number | null {
    if (!this.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vc_valuation_drafts'").get()) return null;
    const row = this.sqlite.prepare("SELECT json_extract(state_json,'$.assumed.fxRate.amount') rate FROM vc_valuation_drafts WHERE deal_id=? AND json_extract(state_json,'$.assumed.fxRate.currency')=?").get(dealId, currency) as { rate: number | null } | undefined;
    return row?.rate && Number.isFinite(row.rate) && row.rate > 0 ? row.rate : null;
  }

  /** The analyst's verified figure for the conflict these claims belong to, if the latest record verifies one. */
  private verifiedArr(dealId: string, rows: Array<{ id: string; value: number; unit: string | null }>): { amount: number; currency: string | undefined; author: string; stated: string; independent: boolean } | null {
    if (!this.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vc_judgment_notes'").get()) return null;
    const note = this.sqlite.prepare(
      `SELECT status,verified_value value,author,sources_json sources,evidence_json evidence FROM vc_judgment_notes WHERE deal_id=? AND subject_key IN
       (SELECT 'conflict:'||conflict_id FROM claim_conflict_members WHERE claim_id IN (${rows.map(() => "?").join(",")})) ORDER BY seq DESC LIMIT 1`,
    ).get(dealId, ...rows.map((r) => r.id)) as { status: string; value: string | null; author: string; sources: string; evidence: string } | undefined;
    if (note?.status !== "verified" || !note.value) return null;
    if (!citationsStand(this.sqlite, JSON.parse(note.evidence) as string[])) return null;
    // A verification does not cover figures from documents that arrived after it.
    const seen = new Set((JSON.parse(note.sources) as Array<{ value: string | null }>).map((s) => s.value));
    if (rows.some((r) => !seen.has(rawConflictValue({ normalizedValueNumeric: r.value, normalizedUnit: r.unit })))) return null;
    const known = independentEvidence(this.sqlite, dealId);
    const independent = (JSON.parse(note.evidence) as string[]).some((id) => known.has(id));
    const parsed = extractAllClaimFields(`ARR ${note.value}`).find((f) => f.metricKey === "arr");
    if (!parsed?.normalizedValueNumeric) return null;
    return { amount: parsed.normalizedValueNumeric, currency: /^(USD|CNY|SGD|GBP|EUR)\b/.exec(parsed.normalizedUnit ?? "")?.[1], author: note.author, stated: note.value, independent };
  }

  private buildScorecardDimensions(comp: ReturnType<VcCompanyWorkspaceService["company"]>): ScorecardDimensionInput[] | undefined {
    const latestRun = comp.runs[0];
    if (!latestRun || latestRun.criteria.length === 0) return undefined;

    const dimMap = new Map<string, { sumWeighted: number; weightSum: number }>();
    for (const c of latestRun.criteria) {
      if (c.rawScore == null) continue;
      const w = c.weightBps ?? 100;
      const entry = dimMap.get(c.dimensionKey) ?? { sumWeighted: 0, weightSum: 0 };
      entry.sumWeighted += (c.rawScore / 4) * 100 * w;
      entry.weightSum += w;
      dimMap.set(c.dimensionKey, entry);
    }
    if (dimMap.size === 0) return undefined;

    const labels: Record<string, string> = {
      team: "Team",
      market: "Market",
      product_moat: "Product & Moat",
      traction: "Traction",
      financing_deal: "Financing & Terms",
    };

    const totalWeight = [...dimMap.values()].reduce((acc, v) => acc + v.weightSum, 0) || 1;
    return [...dimMap.entries()].map(([dimensionKey, v]) => ({
      dimensionKey,
      label: labels[dimensionKey] ?? dimensionKey,
      score: v.weightSum > 0 ? Math.round((v.sumWeighted / v.weightSum) * 10) / 10 : 50,
      weight: v.weightSum / totalWeight,
    }));
  }

  getDiagnostics(dealId: string, comp = this.workspace.company(dealId)): DealDiagnosticsReport {
    // The sanity rules only inspect measured values. Don't hydrate text-only
    // claims or run a support lookup for each paragraph of a long filing.
    const rows = this.sqlite.prepare(`SELECT id, metric_key AS metricKey,
        normalized_value_numeric AS normalizedValueNumeric
      FROM claims c WHERE deal_id=? AND normalized_value_numeric IS NOT NULL
        AND metric_key IS NOT NULL AND ${CLAIM_STANDS}`).all(dealId) as
        Array<Pick<VcClaimItem,"id" | "metricKey" | "normalizedValueNumeric">>;
    const claims = rows.map(row => ({ ...row, evidence: [] }));

    const latestRun = comp.runs[0];
    return runDealDiagnostics({
      dealId,
      requestedCheckSize: comp.deal.requestedCheckSize,
      evidence: comp.evidence,
      claims,
      openConflicts: comp.conflicts.map((c) => ({
        id: c.id,
        metricKey: c.metricKey,
        periodLabel: c.periodLabel,
        summary: c.summary,
        conflictKind: c.conflictKind,
        values: c.members.map(rawConflictValue),
        verified: c.metricKey === "arr" ? this.verifiedArr(dealId, c.members.map((m) => ({ id: m.id, value: m.normalizedValueNumeric ?? 0, unit: m.normalizedUnit }))) : null,
      })),
      fxRates: Object.fromEntries(["CNY", "GBP", "EUR", "SGD"].map(code => [code, this.fxRate(dealId, code)])),
      latestRunCriteria: (latestRun?.criteria ?? []).map((c) => ({
        criterionKey: c.criterionKey,
        label: c.label,
        rawScore: c.rawScore,
        verified: c.verified,
      })),
    });
  }

  private projectChequeAudit(dealId: string): { id: string; occurredAt: number } | null {
    return this.sqlite.prepare("SELECT id,occurred_at occurredAt FROM audit_events WHERE deal_id=? AND action='deal.check_size_updated' ORDER BY occurred_at DESC,rowid DESC LIMIT 1").get(dealId) as { id: string; occurredAt: number } | undefined ?? null;
  }

  getValuation(dealId: string, comp = this.workspace.company(dealId)): ValuationSnapshot {
    const fundRow = this.sqlite.prepare("SELECT f.base_currency,f.fund_size FROM funds f JOIN deals d ON d.fund_id=f.id WHERE d.id=? AND f.deleted_at IS NULL").get(dealId) as { base_currency?: string; fund_size?: number | null } | undefined;
    // Fund Settings stores full currency units; the valuation card works in millions.
    const fundSize = fundRow?.fund_size != null && fundRow.fund_size > 0 ? fundRow.fund_size / 1_000_000 : null;
    const saved = this.sqlite
      .prepare("SELECT valuation_input_json,updated_at FROM vc_deal_financial_models WHERE deal_id=?")
      .get(dealId) as { valuation_input_json: string | null; updated_at: number } | undefined;

    const scorecardDimensions = this.buildScorecardDimensions(comp);
    const currency = fundRow?.base_currency?.toUpperCase().trim() || "UNKNOWN";
    const arr = this.dealArr(dealId, currency);

    const defaults = buildDefaultValuationInput({
      stage: comp.deal.stage,
      currency,
      requestedCheckSize: comp.deal.requestedCheckSize,
      screeningScore: comp.deal.screeningScore,
      currentArr: arr.millions,
      scorecardDimensions,
    });

    const quoted = extractQuotedTransaction(comp.evidence, defaults.currency, comp.deal.stage);
    const assumption = { kind: "assumption" } as const;
    const requested = comp.deal.requestedCheckSize != null && comp.deal.requestedCheckSize > 0;
    // An assumed cheque must never displace a smaller round disclosed by the company.
    if (!requested && quoted.roundRaiseAmount) defaults.investmentAmount = Math.min(defaults.investmentAmount, quoted.roundRaiseAmount.amount);
    const chequeConflict = requested && quoted.roundRaiseAmount != null
      && defaults.investmentAmount > quoted.roundRaiseAmount.amount;
    // Preserve the quoted primary amount. An oversized cheque cannot buy more
    // than this round. Use a marked placeholder until an analyst revises it.
    if (chequeConflict) defaults.investmentAmount = quoted.roundRaiseAmount!.amount;
    const roundQuote = quoted.roundRaiseAmount && quoted.roundRaiseAmount.amount >= defaults.investmentAmount
      ? quoted.roundRaiseAmount : undefined;
    const shared = {
      askingPreMoney: quoted.askingPreMoney?.amount ?? defaults.askingPreMoney,
      roundRaiseAmount: roundQuote?.amount ?? defaults.investmentAmount,
      transactionSources: {
        askingPreMoney: quoted.askingPreMoney?.source ?? assumption,
        roundRaiseAmount: roundQuote?.source ?? assumption,
        investmentAmount: requested && !chequeConflict ? { kind: "deal_check" as const } : assumption,
      },
    };
    defaults.arrBasis = arr.basis;
    // Stage estimates seed illustrative exit scenarios only. They are never a
    // reported current metric, including in downstream API consumers.
    defaults.currentArr = arr.millions;
    defaults.comps.metricValue = arr.millions;
    if (arr.basis.metric === "revenue") defaults.comps.metricLabel = "Revenue";
    let input: ValuationModelInput = { ...defaults, ...shared, fundSize };
    let persisted = false;
    const latestCheque = this.projectChequeAudit(dealId);
    const snapshot = (): ValuationSnapshot => ({
      input, output:evaluateValuationModel(input), persisted,
      version:pricingVersion(dealId, input, saved?.valuation_input_json, latestCheque?.id, arr,
        comp.deal.stage, comp.deal.requestedCheckSize,
        comp.evidence.map(e => [e.id, e.sourceVersionId, e.sourceVersion, e.contentHash, e.disabledAt,
          e.publicLead, e.evidenceType, e.rightsClass, e.aiProcessingAllowed, e.storageAllowed])),
    });
    if (saved?.valuation_input_json) {
      try {
        const { projectChequeAtSave, projectChequeAuditId, ...parsed } = JSON.parse(saved.valuation_input_json) as Partial<ValuationModelInput> & { projectChequeAtSave?: number | null; projectChequeAuditId?: string | null };
        // Preserve a deliberate valuation adjustment until the deal card itself changes.
        // Compare the edit identity as well as the amount: an edit back to the original
        // value must not resurrect an override made before that decision.
        const chequeChanged = (projectChequeAtSave !== undefined && projectChequeAtSave !== comp.deal.requestedCheckSize) ||
          (projectChequeAuditId !== undefined ? (latestCheque?.id ?? null) !== projectChequeAuditId : Boolean(latestCheque && latestCheque.occurredAt > saved.updated_at));
        if (parsed.currency !== defaults.currency) {
          // Never carry over nominal amounts, projected exits or an analyst’s cheque after a currency change.
          input.modelWarning = "currency_changed";
          input.transactionSources = { ...shared.transactionSources, investmentAmount: assumption };
          return snapshot();
        }
        const sources: TransactionSources = { ...shared.transactionSources };
        input = {
          ...defaults,
          ...parsed,
          ...shared,
          // Old snapshots used one cheque for both amounts. Prefer explicit BP terms over a legacy anchor.
          askingPreMoney: parsed.currency === defaults.currency && sources.askingPreMoney.kind === "assumption"
            && parsed.transactionSources?.askingPreMoney?.kind !== "company_stated"
            && typeof parsed.askingPreMoney === "number" && parsed.askingPreMoney > 0 ? parsed.askingPreMoney : shared.askingPreMoney,
          investmentAmount: defaults.investmentAmount,
          transactionSources: sources,
          currency: defaults.currency,
          vcm: { ...defaults.vcm, ...(parsed.vcm ?? {}) },
          comps: { ...defaults.comps, ...(parsed.comps ?? {}) },
          scenarios: Array.isArray(parsed.scenarios) && parsed.scenarios.length > 0 ? parsed.scenarios : defaults.scenarios,
          // Always keep live screening score, scorecard dimensions and fund size synced
          screeningScore: comp.deal.screeningScore,
          scorecardDimensions,
          fundSize,
        };
        // An explicitly cleared metric stays empty, including its LTM and forecast
        // inputs. A live conflict or missing FX still blocks any new amount.
        const blocked = arr.basis.kind === "fx_missing" || arr.basis.kind === "unverified_conflict";
        if (parsed.arrBasis?.kind === "analyst_cleared" && parsed.currentArr === null) {
          input.currentArr = null;
          input.arrBasis = blocked ? arr.basis : parsed.arrBasis;
          input.comps = { ...input.comps, metricValue:null, forecastEntered:false };
        } else if (parsed.arrBasis?.kind !== "analyst" || blocked) {
          input.currentArr = defaults.currentArr;
          input.arrBasis = arr.basis;
          if (input.comps.metricBasis === "forward") {
            // A saved forecast belongs to its own metric. A change from ARR
            // to revenue or withdrawal of the source requires a new forecast.
            if (!arr.millions || input.comps.metricLabel !== defaults.comps.metricLabel || !input.comps.forecastEntered)
              input.comps = { ...input.comps, metricValue: null, metricLabel: defaults.comps.metricLabel, forecastEntered: false };
          } else if (parsed.comps?.metricValue === parsed.currentArr || !arr.millions || parsed.currentArr == null) {
            input.comps = { ...input.comps, metricValue: defaults.comps.metricValue, metricLabel: defaults.comps.metricLabel };
          }
        }
        if (parsed.currency === defaults.currency) {
          if (!chequeChanged && !chequeConflict && sources.investmentAmount.kind === "assumption" && typeof parsed.investmentAmount === "number" && parsed.investmentAmount > 0) {
            input.investmentAmount = parsed.investmentAmount;
          }
          for (const field of ["askingPreMoney", "roundRaiseAmount", "investmentAmount"] as const) {
            if (field === "investmentAmount" && chequeChanged) continue;
            const value = parsed[field];
            if (parsed.transactionSources?.[field]?.kind === "analyst" && typeof value === "number" && Number.isFinite(value) && value > 0) {
              input[field] = value;
              sources[field] = { kind: "analyst" };
            }
          }
        }
        if (input.roundRaiseAmount! < input.investmentAmount) {
          if (sources.roundRaiseAmount.kind !== "assumption") {
            input.investmentAmount = input.roundRaiseAmount!;
            sources.investmentAmount = assumption;
            input.modelWarning = "oversized_cheque";
          } else {
            input.roundRaiseAmount = input.investmentAmount;
            sources.roundRaiseAmount = assumption;
          }
        }
        if (!validValuationAssumptions(input)) throw new Error("vc_valuation_inputs_invalid");
        persisted = true;
      } catch {
        input = { ...defaults, ...shared, fundSize, modelWarning: "invalid_snapshot" };
      }
    }

    if (chequeConflict && input.transactionSources?.investmentAmount.kind !== "analyst" && !input.modelWarning)
      input.modelWarning = "oversized_cheque";
    return snapshot();
  }

  saveValuation(dealId: string, request: Partial<ValuationModelInput> & { expectedVersion?: string }): ValuationSnapshot {
    return this.sqlite.transaction(() => this.writeValuation(dealId, request)).immediate();
  }

  private writeValuation(dealId: string, {expectedVersion, ...patch}: Partial<ValuationModelInput> & { expectedVersion?: string }): ValuationSnapshot {
    const { input:current, version } = this.getValuation(dealId);
    if (expectedVersion !== undefined && expectedVersion !== version) throw new Error("vc_valuation_stale");
    if ((patch.currency !== undefined && patch.currency !== current.currency)
      || !["CNY", "RMB", "USD", "SGD", "EUR", "GBP"].includes(current.currency)) throw new Error("vc_valuation_currency_invalid");
    if (patch.scenarios !== undefined && !Array.isArray(patch.scenarios)) throw new Error("vc_valuation_inputs_invalid");
    const merged: ValuationModelInput = {
      ...current,
      ...patch,
      vcm: { ...current.vcm, ...(patch.vcm ?? {}) },
      comps: { ...current.comps, ...(patch.comps ?? {}) },
      scenarios: patch.scenarios ?? current.scenarios,
      scorecardDimensions: current.scorecardDimensions,
      screeningScore: current.screeningScore,
      fundSize: current.fundSize,
    };

    if (current.modelWarning === "oversized_cheque" && merged.investmentAmount === current.investmentAmount)
      throw new Error("vc_transaction_amounts_invalid");
    delete merged.modelWarning;
    merged.currency = current.currency;
    const round = merged.roundRaiseAmount ?? merged.investmentAmount;
    if (!Number.isFinite(merged.askingPreMoney) || merged.askingPreMoney <= 0
      || !Number.isFinite(merged.investmentAmount) || merged.investmentAmount <= 0
      || (patch.roundRaiseAmount !== undefined && !Number.isFinite(patch.roundRaiseAmount))
      || !Number.isFinite(round) || round <= 0 || round < merged.investmentAmount) {
      throw new Error("vc_transaction_amounts_invalid");
    }
    const sources = current.transactionSources!;
    merged.transactionSources = { ...sources };
    for (const field of ["askingPreMoney", "roundRaiseAmount", "investmentAmount"] as const) {
      if (patch[field] !== undefined && merged[field] !== current[field]) merged.transactionSources[field] = { kind: "analyst" };
    }

    if (patch.currentArr !== undefined && patch.currentArr !== current.currentArr) {
      if (current.arrBasis?.kind === "unverified_conflict" || current.arrBasis?.kind === "fx_missing") {
        throw new Error("vc_valuation_reconcile_required");
      }
      merged.arrBasis = merged.currentArr == null ? { kind: "analyst_cleared", metric:current.arrBasis?.metric ?? "arr" }
        : { kind: "analyst", metric: current.arrBasis?.metric === "revenue" ? "revenue" : "arr" };
      // One ARR per model: comps follow unless they were given a different metric.
      if (merged.comps.metricBasis !== "forward" && (current.currentArr == null || current.comps.metricValue === current.currentArr) &&
        merged.comps.metricValue === current.comps.metricValue && merged.currentArr) merged.comps.metricValue = merged.currentArr;
    } else if (current.arrBasis) merged.arrBasis = current.arrBasis;
    if (merged.currentArr == null) merged.comps = { ...merged.comps, metricValue: null, forecastEntered: false };
    if (!validValuationAssumptions(merged)) throw new Error("vc_valuation_inputs_invalid");

    // An unrelated edit during a temporary FX or conflict hold must not
    // erase the instruction to keep the model empty once the hold is lifted.
    if (merged.currentArr === null && (merged.arrBasis?.kind === "fx_missing" || merged.arrBasis?.kind === "unverified_conflict")) {
      const prior = this.sqlite.prepare("SELECT valuation_input_json FROM vc_deal_financial_models WHERE deal_id=?")
        .get(dealId) as {valuation_input_json:string|null}|undefined;
      if (prior?.valuation_input_json && current.modelWarning !== "invalid_snapshot" && current.modelWarning !== "currency_changed") {
        const saved = JSON.parse(prior.valuation_input_json);
        if (saved.arrBasis?.kind === "analyst_cleared") merged.arrBasis = saved.arrBasis;
      }
    }
    const now = Date.now();
    this.sqlite
      .prepare(
        `INSERT INTO vc_deal_financial_models (deal_id, valuation_input_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(deal_id) DO UPDATE SET valuation_input_json = excluded.valuation_input_json, updated_at = excluded.updated_at`,
      )
      .run(dealId, JSON.stringify({ ...merged, projectChequeAtSave: this.workspace.company(dealId).deal.requestedCheckSize, projectChequeAuditId: this.projectChequeAudit(dealId)?.id ?? null }), now);

    return this.getValuation(dealId);
  }

  getWaterfall(dealId: string, val = this.getValuation(dealId), evidence?: VcEvidenceItem[]) {
    const saved = this.sqlite
      .prepare("SELECT waterfall_input_json FROM vc_deal_financial_models WHERE deal_id=?")
      .get(dealId) as { waterfall_input_json: string | null } | undefined;

    const defaults = buildDefaultWaterfallInput({
      currency: val.input.currency,
      preMoneyValuation: val.input.askingPreMoney,
      investmentAmount: val.input.investmentAmount,
    });

    const transaction = {
      currency: val.input.currency,
      preMoneyValuation: val.input.askingPreMoney,
      investmentAmount: val.input.investmentAmount,
      roundRaiseAmount: val.output.roundRaiseAmount,
    };
    const baseline = val.input.vcm.expectedFutureDilution;
    const baselineRounds = baselineDilutionRounds(baseline);
    const assumedFields = (["askingPreMoney", "roundRaiseAmount", "investmentAmount"] as const)
      .filter(field => !val.input.transactionSources?.[field] || val.input.transactionSources[field].kind === "assumption");
    const initialInput: WaterfallModelInput = {
      ...defaults, ...transaction, dilutionMode: "baseline", termsStatus: "hypothetical",
      // When the new round already takes >90%, a template 10% pool may
      // over-allocate the cap table before anyone has entered a pool size.
      esopPoolPct: transaction.preMoneyValuation / (transaction.preMoneyValuation + transaction.roundRaiseAmount) > defaults.esopPoolPct
        ? defaults.esopPoolPct : 0,
      futureRounds: baselineRounds, localFutureRounds: defaults.futureRounds,
    };
    let input = initialInput;
    let persisted = false;
    let recoveryReason: "currency_changed" | "invalid_terms" | undefined;
    if (saved?.waterfall_input_json) {
      try {
        const parsed = JSON.parse(saved.waterfall_input_json) as Partial<WaterfallModelInput>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_snapshot");
        if (parsed.currency !== undefined && parsed.currency !== transaction.currency) {
          recoveryReason = "currency_changed";
          throw new Error("stale_snapshot");
        }
        if ((parsed.futureRounds !== undefined && !Array.isArray(parsed.futureRounds)) ||
            (parsed.localFutureRounds !== undefined && !Array.isArray(parsed.localFutureRounds))) {
          throw new Error("invalid_snapshot");
        }
        input = {
          ...initialInput,
          ...parsed,
          ...transaction,
          // Legacy saved schedules are retained as local assumptions. Saving a simulation
          // in an older client did not attest that its term values came from documents.
          dilutionMode: parsed.dilutionMode === "baseline" ? "baseline" : "local",
          termsStatus: parsed.termsStatus === "verified" || parsed.termsStatus === "entered" ? parsed.termsStatus : "hypothetical",
          futureRounds: parsed.dilutionMode === "baseline" ? baselineRounds
            : Array.isArray(parsed.futureRounds) ? parsed.futureRounds : defaults.futureRounds,
          localFutureRounds: Array.isArray(parsed.localFutureRounds) ? parsed.localFutureRounds
            : parsed.dilutionMode !== "baseline" && Array.isArray(parsed.futureRounds) ? parsed.futureRounds : defaults.futureRounds,
        };
        evaluateWaterfallModel(input);
        persisted = true;
      } catch {
        // Never relabel SAFE principal, caps or prior claims into a new currency.
        // Preserve the original snapshot in storage until the user elects to save.
        input = initialInput;
        recoveryReason ??= "invalid_terms";
      }
    }

    if (input.termsStatus === "verified" && !this.hasTermEvidence(dealId, input, evidence)) {
      input = { ...input, termsStatus: "entered" };
    }
    return {
      input,
      version: pricingVersion(val.version, input, saved?.waterfall_input_json),
      output: evaluateWaterfallModel(input),
      persisted,
      scenario: {
        assumedFields,
        ...(recoveryReason ? { recoveryReason } : {}),
        baselineVersion: [val.input.currency, val.input.askingPreMoney, val.output.roundRaiseAmount, val.input.investmentAmount, baseline * 100].join("/"),
        baselineRounds,
        baselineDilutionPct: waterfallDilutionPct(baselineRounds),
        baselineExitOwnershipPct: val.output.reverseAsk.dilutedOwnershipAtExitPct,
        activeDilutionPct: waterfallDilutionPct(input.futureRounds),
      },
    };
  }

  private hasTermEvidence(dealId: string, input: WaterfallModelInput, items = this.workspace.company(dealId).evidence): boolean {
    const evidence = new Set(items
      .filter((item) => !item.disabledAt && !item.publicLead && item.evidenceType !== "analyst_note")
      .map((item) => item.id));
    const citations = input.termEvidence;
    return Boolean(citations && termEvidenceFields.every((field) => {
      const id = citations[field];
      return typeof id === "string" && evidence.has(id);
    }));
  }

  saveWaterfall(dealId: string, request: Partial<WaterfallModelInput> & { expectedVersion?: string }) {
    if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("vc_invalid_waterfall_terms");
    return this.sqlite.transaction(() => this.writeWaterfall(dealId, request)).immediate();
  }

  private writeWaterfall(dealId: string, {expectedVersion, ...patch}: Partial<WaterfallModelInput> & { expectedVersion?: string }) {
    const { input:current, version } = this.getWaterfall(dealId);
    if (expectedVersion !== undefined && expectedVersion !== version) throw new Error("vc_waterfall_stale");
    if (patch.currency !== undefined && patch.currency !== current.currency) throw new Error("vc_waterfall_currency_changed");
    if (patch.futureRounds !== undefined && !Array.isArray(patch.futureRounds)) throw new Error("vc_invalid_waterfall_schedule");
    const merged: WaterfallModelInput = {
      ...current,
      ...patch,
      currency: current.currency,
      preMoneyValuation: current.preMoneyValuation,
      investmentAmount: current.investmentAmount,
      ...(current.roundRaiseAmount !== undefined ? { roundRaiseAmount: current.roundRaiseAmount } : {}),
      dilutionMode: patch.dilutionMode ?? (patch.futureRounds ? "local" : current.dilutionMode ?? "baseline"),
      futureRounds: Array.isArray(patch.futureRounds) ? patch.futureRounds
        : patch.dilutionMode === "local" && current.dilutionMode !== "local"
          ? current.localFutureRounds ?? current.futureRounds : current.futureRounds,
    };
    if (patch.termsStatus !== undefined && !["hypothetical", "entered", "verified"].includes(patch.termsStatus)) {
      throw new Error("vc_invalid_waterfall_terms_status");
    }
    if (patch.dilutionMode !== undefined && !["baseline", "local"].includes(patch.dilutionMode)) {
      throw new Error("vc_invalid_waterfall_dilution_mode");
    }
    if (merged.dilutionMode === "local") merged.localFutureRounds = merged.futureRounds;
    const termsChanged = JSON.stringify([
      current.seniority, current.liquidationMultiple, current.participating, current.participationCapMultiple, current.safeNote,
        current.priorLiquidationStack, current.annualDividendPct, current.esopPoolPct, current.esopTiming, current.holdingYears, current.existingInvestorPct,
    ]) !== JSON.stringify([
      merged.seniority, merged.liquidationMultiple, merged.participating, merged.participationCapMultiple, merged.safeNote,
        merged.priorLiquidationStack, merged.annualDividendPct, merged.esopPoolPct, merged.esopTiming, merged.holdingYears, merged.existingInvestorPct,
    ]);
    if (merged.termsStatus === "verified") {
      if (patch.termsStatus !== "verified" && termsChanged) {
        merged.termsStatus = "entered";
        merged.termEvidence = {};
      } else if (!this.hasTermEvidence(dealId, merged) || (termsChanged && !patch.termEvidence)) {
        throw new Error("vc_waterfall_term_evidence_required");
      }
    }

    // Invalid input must not replace the previous, usable snapshot.
    evaluateWaterfallModel(merged);
    const now = Date.now();
    this.sqlite
      .prepare(
        `INSERT INTO vc_deal_financial_models (deal_id, waterfall_input_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(deal_id) DO UPDATE SET waterfall_input_json = excluded.waterfall_input_json, updated_at = excluded.updated_at`,
      )
      .run(dealId, JSON.stringify(merged), now);

    return this.getWaterfall(dealId);
  }
}
