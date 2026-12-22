import { filingRows } from "../filing-facts";
import { ArrowRight, ArrowUpRight, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { convictionTier, type CompanyWorkspace, type DdWorkflowDto, type DealDiagnosticsReportDto, type ValuationOutputDto } from "../api";
import { MiniScoreRing, SpotlightSurface } from "./MotionPrimitives";
import type { Locale } from "../i18n";
import { isOfflineScreen, rankBriefPriorities } from "../brief-priorities";
import { outsideEarlyTemplate } from "../stage-scope";
import { formatNativeMoney, isPublicFilingTitle, geoLabel, stageLabel } from "../text";
import { arrBasisLabel, chequeGrounded, transactionGrounded, trialReasons, valuationGrounding } from "../transaction-display";

function fmtMoneyM(val: number | null | undefined, currency: string): string {
  if (val == null || !Number.isFinite(val)) return "—";
  const sym = currency === "CNY" || currency === "RMB" ? "¥" : currency === "GBP" ? "£" : currency === "EUR" ? "€" : currency === "USD" ? "$" : `${currency} `;
  if (Math.abs(val) >= 1000) return sym + Number((val / 1000).toPrecision(4)).toLocaleString("en-US", { maximumSignificantDigits: 4 }) + "B";
  return Math.abs(val) < 0.01
    ? `${sym}${(val * 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    : `${sym}${Number(val.toPrecision(4))}M`;
}

function operatingMetric(data: CompanyWorkspace, key: string, zh: boolean) {
  const fact = data.operatingFacts?.find(f => f.metric === key);
  if (!fact) return null;
  const ev = data.evidence.find(e => e.id === fact.evidenceId);
  if (!ev || ev.disabledAt || ev.publicLead || ev.evidenceType === "analyst_note") return null;
  const period = fact.period && fact.period !== "unspecified" ? fact.period + " · " : "";
  const page = ev.locationType === "page" ? "p." : "";
  return {
    value: fact.unit === "percent" ? fact.amount + "%"
      : fact.unit === "count" ? fact.amount.toLocaleString("en-US") + (zh ? " 家" : "")
      : formatNativeMoney(fact.amount, fact.unit, zh),
    evidenceId: ev.id,
    verified: ev.evidenceType === "verified_fact",
    external: ev.evidenceType === "external_evidence",
    source: period + ev.materialTitle + " · " + page + ev.locationValue,
  };
}

type DotTone = "danger" | "warn" | "ok" | "neutral";

interface MetricRow {
  metricKey: "arr" | "retention" | "margin" | "customers" | "funding";
  label: string;
  evidenceId?: string;
  exact?: string;
  value: string;
  context: string;
  status: { text: string; tone: DotTone; verified?: boolean };
}

export function ProjectBriefSummary({
  data,
  workflow,
  valuation,
  diagnostics,
  locale,
  verdict,
  onOpenDd,
  onRequestCheck,
  onOpenValuation,
  onOpenMetric,
  onInspect,
}: {
  data: CompanyWorkspace;
  workflow: DdWorkflowDto | null;
  valuation?: ValuationOutputDto | null;
  diagnostics?: DealDiagnosticsReportDto | null;
  locale: Locale;
  verdict: string;
  onOpenDd: (requestKey?: string) => void;
  onOpenValuation?: () => void;
  onInspect?: (evidenceId: string) => void;
  onRequestCheck?: (check:NonNullable<DdWorkflowDto["decisionChecks"]>[number]) => Promise<string>;
  onOpenMetric?: (metricKey: string) => void;
}) {
  const zh = locale === "zh";
  const [draftPre, setSimPre] = useState<number | null>(null);
  const outOfEarlyScope = outsideEarlyTemplate(data.deal);
  const offline = isOfflineScreen(data.deal.model);
  const checkOnly = offline || outOfEarlyScope || data.deal.suggestedResult === "check_only";
  const excluded = !outOfEarlyScope && data.deal.fundFit === "fail";
  const displayVerdict = excluded ? (zh ? "不符合基金硬性条件" : "Mandate exclusion")
    : checkOnly ? (zh ? "材料核对" : "Evidence review") : verdict;
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState<string>();
  const [feedback, setFeedback] = useState("");
  useEffect(() => { setExpanded(false); setFeedback(""); }, [data.deal.id]);
  const { items, more } = rankBriefPriorities(workflow, zh, expanded ? Infinity : 3, outOfEarlyScope);
  const gate = workflow?.riskGate;
  const blocked = gate?.gate === "blocked";
  const pendingHistorical = (workflow?.risks ?? []).filter((r) => !r.excludedFromGate && r.residualRating === "critical" && r.falsePositiveEligible);
  const topItem = items[0];

  const gateTone: DotTone = excluded ? "danger" : blocked
    ? (pendingHistorical.length > 0 && pendingHistorical.length === (gate?.openCritical ?? 0) ? "warn" : "danger")
    : gate?.gate === "conditional"
      ? "warn"
      : topItem?.check ? "warn" : gate?.gate === "clear"
        ? "ok"
        : "neutral";

  const heroHeadline = excluded
    ? (zh ? "未通过当前基金筛选条件，待核对" : "Mandate exclusion triggered — hold")
    : blocked
      ? pendingHistorical.length > 0 && pendingHistorical.length === (gate?.openCritical ?? 0)
        ? (zh ? `暂缓上会：${topItem?.title.replace(/^【待复核】\s*/, "") || "历史数据疑点"}待复核` : `IC paused: ${topItem?.title || "historical data flag"} needs review`)
        : (zh ? `暂缓上会：${gate?.openCritical ?? 1} 项严重风险未解除` : `IC blocked: ${gate?.openCritical ?? 1} critical risk(s) open`)
      : !gate
        ? (zh ? "风险状态待确认" : "Risk status unavailable")
        : gate.gate === "conditional"
          ? (zh ? `${gate.openSignificant} 项重大风险待核实` : `${gate.openSignificant} significant risk(s) pending review`)
          : items.length
            ? topItem?.check ? topItem.title : (zh ? `${displayVerdict}，优先核实「${topItem?.title}」` : `Next step · ${topItem?.title}`)
            : (zh ? "当前风险登记中没有阻断项" : "No blockers in the current risk register");

  const heroSub = excluded
    ? (zh ? "请核对当前基金模板的轮次、目标赛道、地域和单笔投资额度。" : "Confirm whether the mandate exclusion applies.")
    : blocked
      ? (zh ? "逐项核实严重风险并更新风险登记。全部阻断项解除后，再复核上会条件。" : "Review each critical risk and update the register. Recheck IC readiness after all blockers are cleared.")
      : !gate
        ? (zh ? "请在尽调页核对风险登记和补件进度。" : "Review the risk register and document requests in diligence.")
        : topItem?.check ? topItem.why : items.length
          ? (zh ? "先核实最可能影响判断的问题，再决定是否推进上会。" : "Resolve the open questions before presenting to the investment committee.")
          : (zh ? "请核对证据来源、未决风险及上会材料的完整性。" : "Review evidence, outstanding risks and the completeness of the IC materials.");

  const ctaLabel = topItem?.check ? (zh ? "查看原文" : "Check source") : blocked
    ? (pendingHistorical.length > 0 && pendingHistorical.length === (gate?.openCritical ?? 0)
      ? (zh ? "去复核该疑点" : "Review data flag")
      : (zh ? "处理阻断风险" : "Resolve blockers"))
    : items.length
      ? (zh ? "开始核实第一项" : "Verify top issue")
      : (zh ? "进入尽调检查" : "Open diligence");

  const icProgress = workflow?.icReadiness?.components?.length
    ? `${workflow.icReadiness.completeCount}/${workflow.icReadiness.components.length}` : "—";
  const showScore = !checkOnly && data.deal.screeningScore != null;
  const tier = showScore ? convictionTier(data.deal.screeningScore).tier : null;

  const currency = valuation?.currency ?? "USD";
  // Iron rule: no valuation range without an ARR/revenue basis from the materials; no ask-based figures without a stated ask.
  const grounding = valuationGrounding(valuation, zh);
  const conflictMetrics = new Set(data.conflicts.map((c) => c.metricKey.toLowerCase()));
  const basis = valuation?.arrBasis;
  const incomeConflict = basis?.kind === "unverified_conflict" || basis?.settled === "unverified_conflict" ||
    (basis?.kind !== "verified" && basis?.kind !== "reconciled" &&
      (basis?.metric === "revenue" ? conflictMetrics.has("revenue")
        : conflictMetrics.has("arr") || conflictMetrics.has("mrr")));
  const hasConsensus = grounding.range && !incomeConflict && Boolean(valuation && valuation.consensus.high > valuation.consensus.low);
  const askPre = grounding.ask && valuation ? valuation.askingPreMoney : null;
  const sourcePre = !conflictMetrics.has("valuation") && askPre == null ? data.originalTransaction?.pre : undefined;
  // When valuation finishes loading the displayed amount may change currency.
  // Preserve the citation to the original terms, without overriding an analyst's input.
  const askSource = valuation?.transactionSources?.askingPreMoney;
  const askEvidence = sourcePre?.evidenceId ?? (!conflictMetrics.has("valuation") &&
    askSource?.kind === "company_stated" ? askSource.evidenceId : undefined);
  const sourceRound = !conflictMetrics.has("funding_raised") ? data.originalTransaction?.round : undefined;
  const reportedOnly = outOfEarlyScope && !!data.filingFacts?.length && !sourcePre && !sourceRound && askPre == null;
  const analystAsk = valuation?.transactionSources?.askingPreMoney?.kind === "analyst";
  const canSimulate = hasConsensus && askPre != null;
  useEffect(() => {
    setSimPre(null);
  }, [data.deal.id, askPre, currency, canSimulate]);
  const simPre = canSimulate ? draftPre : null;
  const changed = simPre != null && simPre !== askPre;
  const effectivePre = simPre ?? askPre;
  const invest = valuation && chequeGrounded(valuation) ? valuation.investmentAmount : null;
  const raise = transactionGrounded(valuation) ? valuation?.roundRaiseAmount : null;
  const ownershipPct = invest != null && effectivePre != null && raise != null
    ? Number((100 * invest / (effectivePre + raise)).toFixed(2))
    : null;
  const arrVal = grounding.arr && !incomeConflict ? valuation?.currentArr ?? null : null;
  const denominator = basis?.metric === "revenue" ? (zh ? "营业收入" : "revenue")
    : basis?.metric === "mrr" ? (zh ? "MRR 年化" : "annualized MRR") : "ARR";
  const impliedMult = effectivePre != null && arrVal != null && arrVal > 0
    ? ` · ${(effectivePre / arrVal).toFixed(1)}× ${denominator}`
    : "";
  const isTrialVal = valuation ? trialReasons(valuation, zh).length > 0 : false;

  const barMax = hasConsensus && valuation
    ? Math.max(valuation.consensus.high, effectivePre ?? 0) * 1.18
    : 1;
  const barLeftPct = hasConsensus && valuation ? Math.min(96, Math.max(0, (valuation.consensus.low / barMax) * 100)) : 0;
  const barWidthPct = hasConsensus && valuation ? Math.max(4, ((valuation.consensus.high - valuation.consensus.low) / barMax) * 100) : 0;
  const barMidPct = hasConsensus && valuation ? Math.min(98, Math.max(2, (valuation.consensus.mid / barMax) * 100)) : 0;
  const barAskPct = hasConsensus && valuation && effectivePre != null ? Math.min(98, Math.max(2, (effectivePre / barMax) * 100)) : 0;
  const sliderMin = hasConsensus && valuation && askPre != null ? Math.min(askPre, Math.max(0, valuation.consensus.low) || askPre) / 2 : 0;
  const sliderMax = hasConsensus && valuation && askPre != null ? Math.max(valuation.consensus.high, askPre) * 1.5 : 1;

  const hasPublicFiling = data.evidence.some(e => !e.disabledAt && !e.publicLead && isPublicFilingTitle(e.materialTitle));
  const revHit = operatingMetric(data, "revenue", zh);
  const nrrHit = operatingMetric(data, "net_revenue_retention", zh);
  const gmHit = operatingMetric(data, "gross_margin", zh);
  const custHit = operatingMetric(data, "customer_count", zh);
  const churnHit = operatingMetric(data, "churn", zh);
  const valley = diagnostics?.cashValley;

  const claimSourceStatus = (hit: { verified: boolean; external: boolean }): MetricRow["status"] =>
    hit.verified
      ? { text: zh ? "已核实" : "Verified", tone: "ok", verified: true }
      : hit.external
        ? { text: zh ? "外部资料待核实" : "External material (unverified)", tone: "neutral" }
        : { text: zh ? "材料披露待核实" : "Source claim (unverified)", tone: "neutral" };

  const useRevenueText = !basis || basis.kind === "assumption";
  const showRevenue = basis?.metric === "revenue" || (useRevenueText && (revHit != null || outOfEarlyScope || conflictMetrics.has("revenue")));
  const arrStatus = (): MetricRow["status"] => {
    const kind = basis?.kind;
    if (incomeConflict || (useRevenueText && conflictMetrics.has("revenue"))) return { text: zh ? "有冲突" : "Conflict", tone: "danger" };
    if (kind === "fx_missing") return { text: zh ? "待填汇率" : "FX missing", tone: "warn" };
    if (!useRevenueText && !grounding.arr) return { text: zh ? "待核对" : "Check inputs", tone: "warn" };
    if (kind === "verified") return { text: zh ? "已核实" : "Verified", tone: "ok", verified: true };
    if (kind === "reconciled") return { text: zh ? "对账暂用" : "Reconciled", tone: "warn" };
    if (kind === "analyst") return { text: zh ? "分析师录入" : "Analyst input", tone: "neutral" };
    if (kind === "company_stated") return claimSourceStatus({ verified: false, external: false });
    if (revHit) return claimSourceStatus(revHit);
    return { text: zh ? "待核对" : "To confirm", tone: "neutral" };
  };

  const cashEvidenceQuote = valley?.evidence?.[0]?.quote ?? "";
  const cashCurrency = valley?.cashCurrency ?? (/\b(?:RMB|CNY)\b|[¥￥]|人民币|亿元|万元/i.test(cashEvidenceQuote)
    ? "CNY"
    : /\bUSD\b|US\$|\$/i.test(cashEvidenceQuote)
      ? "USD"
      : (valuation?.arrBasis?.originalCurrency ?? currency));
  const hasCashOnly = valley?.runwayMonths == null && valley?.cashBalance != null && valley.cashBalance > 0;

  const metricRows: MetricRow[] = [
    {
      metricKey: "arr",
      evidenceId: !incomeConflict ? (useRevenueText ? revHit?.evidenceId : basis?.evidenceId) : undefined,
      label: showRevenue ? (zh ? "营业收入" : "Revenue") : basis?.metric === "mrr" ? (zh ? "MRR 年化（推算）" : "Annualized MRR (derived)") : (zh ? "年度经常性收入 (ARR)" : "Annual recurring revenue (ARR)"),
      value: incomeConflict || (useRevenueText && conflictMetrics.has("revenue")) ? "—"
        : valuation?.arrBasis?.kind === "fx_missing" && valuation.arrBasis.originalAmount
        ? formatNativeMoney(valuation.arrBasis.originalAmount, valuation.arrBasis.originalCurrency, zh)
        : useRevenueText
          ? (revHit?.value ?? "—")
          : fmtMoneyM(arrVal, currency),
      context: valuation?.arrBasis && valuation.arrBasis.kind !== "assumption"
        ? arrBasisLabel(valuation.arrBasis, zh, { publicFiling: hasPublicFiling })
        : (revHit ? revHit.source : (zh ? "待补充财务明细" : "Pending financials")),
      status: arrStatus(),
    },
    ...(!outOfEarlyScope || nrrHit ? [{
      metricKey: "retention" as const,
      label: zh ? "净留存率 (NRR)" : "Net Revenue Retention",
      evidenceId: nrrHit?.evidenceId,
      value: nrrHit?.value ?? "—",
      context: nrrHit ? nrrHit.source : (zh ? "需索取分月留存表" : "Request cohort retention"),
      status: conflictMetrics.has("net_revenue_retention") || conflictMetrics.has("nrr")
        ? { text: zh ? "有冲突" : "Conflict", tone: "danger" as DotTone }
        : nrrHit
          ? claimSourceStatus(nrrHit)
          : { text: zh ? "待核对" : "To confirm", tone: "neutral" as DotTone },
    }] : []),
    {
      metricKey: "margin",
      label: zh ? "毛利率" : "Gross Margin",
      evidenceId: gmHit?.evidenceId,
      value: gmHit?.value ?? "—",
      context: gmHit ? gmHit.source : (outOfEarlyScope ? (zh ? "待补充毛利率明细" : "Pending gross margin breakdown") : (zh ? "需区分软件毛利与人工成本" : "Separate SaaS vs services")),
      status: conflictMetrics.has("gross_margin")
        ? { text: zh ? "有冲突" : "Conflict", tone: "danger" }
        : gmHit
          ? claimSourceStatus(gmHit)
          : { text: zh ? "待核对" : "To confirm", tone: "neutral" },
    },
    {
      metricKey: "customers",
      label: zh ? "客户规模" : "Customers",
      evidenceId: custHit?.evidenceId,
      value: custHit?.value ?? "—",
      context: custHit ? custHit.source : (zh ? "需核对有效付费合同清单" : "Verify active contract list"),
      status: conflictMetrics.has("customer_count")
        ? { text: zh ? "有冲突" : "Conflict", tone: "danger" }
        : custHit
          ? claimSourceStatus(custHit)
          : { text: zh ? "待核对" : "To confirm", tone: "neutral" },
    },
    ...(churnHit ? [{
      metricKey: "retention" as const,
      label: zh ? "客户流失率" : "Churn",
      evidenceId: churnHit?.evidenceId,
      value: churnHit.value,
      context: churnHit.source,
      status: conflictMetrics.has("churn") || conflictMetrics.has("churn_rate")
        ? { text: zh ? "有冲突" : "Conflict", tone: "danger" as DotTone }
        : claimSourceStatus(churnHit),
    }] : []),
    {
      metricKey: "funding",
      ...(hasCashOnly && valley?.evidence[0] ? { evidenceId:valley.evidence[0].evidenceId } : {}),
      label: hasCashOnly ? (zh ? "账面现金" : "Cash & Equivalents") : (zh ? "现金跑道" : "Cash Runway"),
      value: valley?.runwayMonths != null
        ? (zh ? `${valley.runwayMonths} 个月` : `${valley.runwayMonths} mos`)
        : hasCashOnly
          ? formatNativeMoney(valley!.cashBalance!, cashCurrency, zh)
          : "—",
      context: valley?.postRoundRunwayMonths != null
        ? (zh ? `融资后预计 ${valley.postRoundRunwayMonths} 个月` : `~${valley.postRoundRunwayMonths} mos post-round`)
        : hasCashOnly
          ? (valley?.evidence?.[0] ? `${valley.evidence[0].materialTitle} · ${valley.evidence[0].locationValue}` : (zh ? "材料披露现金及等价物" : "Cash & equivalents per filing"))
          : (zh ? "需核对分月现金流预测" : "Request monthly cash flow"),
      status: valley?.status === "underfunded"
        ? { text: zh ? "跑道不足" : "Underfunded", tone: "danger" }
        : valley?.status === "tight"
          ? { text: zh ? "余量偏紧" : "Tight", tone: "warn" }
          : valley?.status === "covered"
            ? { text: zh ? "可覆盖谷底" : "Covered", tone: "ok" }
            : hasCashOnly
              ? (hasPublicFiling ? { text: zh ? "公开披露" : "Public filing", tone: "ok" } : { text: zh ? "材料披露" : "Stated", tone: "neutral" })
              : { text: zh ? "待核对" : "To confirm", tone: "neutral" },
    },
  ];

  if (outOfEarlyScope && data.filingFacts?.length) {
    const facts = filingRows(data,zh).filter(f => !conflictMetrics.has(f.metric));
    if (facts.length) {
      if (showRevenue && facts.some(f=>f.metric==="revenue") && !conflictMetrics.has("revenue")) metricRows.shift();
      if (facts.some(f=>f.metric==="gross_margin")) {
        const margin = metricRows.findIndex(row=>row.metricKey==="margin");
        if (margin>=0) metricRows.splice(margin,1);
      }
      metricRows.unshift(...facts.map((f):MetricRow=>({
        metricKey: f.metric==="gross_margin" ? "margin" : "arr", label:f.label,
        value:f.value, exact:f.exact, context:f.source, evidenceId:f.evidenceId,
        status:{ text:zh?"披露待核实":"Unverified", tone:"neutral" },
      })));
    }
  }
  for (const row of metricRows) {
    if (row.metricKey !== "funding" && row.status.tone === "danger") {
      row.evidenceId = undefined;
      row.value = "—";
      row.context = zh ? "原文口径不一致，待核对" : "Conflicting sources require review";
    }
  }
  const verifiedMetricCount = metricRows.filter((m) => m.status.verified).length;
  // An empty register says nothing about unverified figures. Take the
  // reviewer directly to a live source when there is no higher priority.
  const reviewPending = !excluded && gate?.gate === "clear" && !items.length && verifiedMetricCount < metricRows.length;
  const nextMetric = reviewPending && onInspect ? metricRows.find(row =>
    !row.status.verified && row.value !== "—" && row.evidenceId &&
    data.evidence.some(e => e.id === row.evidenceId && !e.disabledAt && !e.publicLead)
  ) : undefined;

  return (
    <div className="bento-grid panel-reveal" style={{ marginBottom: 20 }}>
      {outOfEarlyScope ? (
        <div className="brief-scope-strip bento-span-12" role="status">
          <span>
            {zh
              ? "早期 SaaS 评分模板不适用于当前项目。可核对原文、处理冲突并整理补件。"
              : "The early-stage SaaS rubric does not apply here. Check sources, resolve discrepancies and request missing documents."}
          </span>
        </div>
      ) : null}

      {/* Row 1 · Action & Blocker Spotlight Banner (Judgment & Next Step First; Score Secondary) */}
      <SpotlightSurface
        as="section"
        tone="light"
        tilt
        className="bento-card bento-span-12"
        ariaLabel={zh ? "当前进展与下一步" : "Current Call & Next Step"}
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) auto",
          gap: 24,
          alignItems: "center",
          padding: "20px 24px",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="status-inline">
              <span className={`status-dot is-${reviewPending ? "neutral" : gateTone}`} aria-hidden="true" />
              <span style={{ fontWeight: 600, color: "var(--ink-primary)", fontSize: 12.5 }}>
                {blocked
                  ? (pendingHistorical.length > 0 && pendingHistorical.length === (gate?.openCritical ?? 0)
                    ? (zh ? "数据疑点待复核 · 阻断上会" : "Data flag · IC paused")
                    : (zh ? `上会阻断 · ${gate?.openCritical ?? 1} 项严重风险` : `IC blocked · ${gate?.openCritical ?? 1} critical`))
                  : (zh ? `当前状态 · ${displayVerdict}` : `Status · ${displayVerdict}`)}
              </span>
            </span>
            <span className="bento-meta tabular">
              {zh
                ? `上会准备 ${icProgress} · 核心指标已核实 ${verifiedMetricCount}/${metricRows.length}`
                : `IC ${icProgress} · ${verifiedMetricCount}/${metricRows.length} metrics verified`}
            </span>
          </div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: "-0.025em", color: "var(--ink-primary)", lineHeight: 1.3 }}>
            {reviewPending
              ? (zh ? `还有 ${metricRows.length-verifiedMetricCount} 项核心指标待核实`
                  : `${metricRows.length-verifiedMetricCount} key metrics pending verification`)
              : heroHeadline}
          </h2>
          <p className="muted-copy" style={{ margin: 0, fontSize: 13, lineHeight: 1.55, maxWidth: "74ch" }}>
            {nextMetric
              ? (zh ? `先从${nextMetric.label}入手，核对原文中的期间、单位和统计口径。`
                  : `Start with ${nextMetric.label}. Check the period, units and definition in the source.`)
              : heroSub}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {(!checkOnly || data.deal.evidenceCoverage != null) && <div
            className="bento-subtile"
            style={{ padding: "10px 14px", minWidth: 168, flexDirection: "row", alignItems: "center", gap: 12 }}
            title={zh ? "引用覆盖率不代表已人工核实" : "Citation coverage is independent of manual verification"}
          >
            {showScore && <MiniScoreRing score={data.deal.screeningScore} size={46} stroke={4} />}
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span className="bento-subtile-label">{showScore ? (data.deal.model === "manual-rubric-engine" ? (zh ? "人工量表初筛" : "Manual review") : (zh ? "模型初筛参考" : "Model reference")) : (zh ? "材料核对" : "Evidence review")}</span>
              <strong style={{ fontSize: 13.5, fontWeight: 700, color: "var(--ink-primary)" }}>
                {showScore ? (zh ? `评级 ${tier}` : `Tier ${tier}`)
                  : offline ? (zh ? "规则提取" : "Rule-based extraction")
                  : checkOnly ? (zh ? "仅抽取与核对" : "Extract and check only")
                  : data.deal.scoredCoverage != null ? (zh ? "暂缓评级，待复核" : "Rating on hold")
                  : (zh ? "待初筛" : "Pending")}
              </strong>
              <span className="bento-subtile-sub tabular">
                {zh
                  ? `引用覆盖 ${data.deal.evidenceCoverage != null ? `${Math.round(data.deal.evidenceCoverage)}%` : "—"}`
                  : `${data.deal.evidenceCoverage != null ? `${Math.round(data.deal.evidenceCoverage)}%` : "—"} cited`}
                {!checkOnly && data.deal.scoredCoverage != null &&
                  (zh ? ` · 可评分权重 ${Math.round(data.deal.scoredCoverage)}%` : ` · ${Math.round(data.deal.scoredCoverage)}% scored`)}
              </span>
            </div>
          </div>}

          <button
            type="button"
            className="btn-primary"
            style={{ padding: "10px 18px" }}
            onClick={() => topItem?.check ? onInspect?.(topItem.check.evidenceId)
              : nextMetric?.evidenceId ? onInspect?.(nextMetric.evidenceId) : onOpenDd(blocked ? undefined : items[0]?.requestKey)}
          >
            {nextMetric ? (zh ? "核对原文" : "Check source") : ctaLabel}
            <ArrowRight size={14} />
          </button>
        </div>
      </SpotlightSurface>

      {/* Row 2 · Left (7 cols): Key Decision-Changing Issues */}
      <section className="bento-card bento-span-7" style={{ alignSelf: "start" }} aria-label={zh ? "待解决的关键问题" : "Open questions"}>
        <div className="bento-head">
          <div>
            <h2 className="bento-title">{zh ? "待解决的关键问题" : "Open questions"}</h2>
            <span className="bento-meta">{zh ? "按对投委结论的影响优先级排序" : "Ranked by potential impact on the investment call"}</span>
          </div>
          {more > 0 || expanded ? (
            <button type="button" className="brief-row-action" aria-expanded={expanded} onClick={() => setExpanded(v=>!v)}>
              {expanded ? (zh ? "收起" : "Show less") : zh ? `查看全部 ${items.length + more} 项` : `View all ${items.length + more}`}
            </button>
          ) : null}
        </div>

        {feedback && <p className="muted-copy" role="status">{feedback}</p>}
        {!workflow ? (
          <p className="muted-copy">{zh ? "正在汇总尽调信号…" : "Loading diligence signals…"}</p>
        ) : items.length ? (
          <div className="bento-priority-stack stagger-list">
            {items.map((item) => (
              <article key={item.id} className="bento-priority-tile">
                <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                  <div className="brief-priority-title">
                    <span className={`status-dot ${item.blocking ? "is-danger" : "is-warn"}`} aria-hidden="true" />
                    {item.blocking ? <span className="brief-priority-tag">P0</span> : null}
                    <span>{item.title}</span>
                  </div>
                  {item.check ? (
                    <button type="button" className="check-source" onClick={()=>onInspect?.(item.check!.evidenceId)}>
                      <span>{item.check.materialTitle} · {item.check.locationType==="page" ? "p." : item.check.locationType==="paragraph" ? "¶" : ""}{item.check.locationValue} ↗</span>
                      <q>{item.check.quote}</q>
                    </button>
                  ) : null}
                  {(!item.check || item!==topItem || excluded) && <div className="muted-copy" style={{ fontSize: 12.5, lineHeight: 1.5, paddingLeft: 14 }}>{item.why}</div>}
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)", paddingLeft: 14 }}>
                    {item.check && !item.requestKey ? (zh ? "建议追问 · " : "Ask · ") : (zh ? "下一步 · " : "Next step · ")}{item.missing}
                  </div>
                  {item.check && (onRequestCheck || item.requestKey) && (
                    <button type="button" className="brief-row-action check-request" disabled={!!adding}
                      onClick={async () => {
                        if (item.requestKey) return onOpenDd(item.requestKey);
                        if (!item.check || adding || !onRequestCheck) return;
                        setAdding(item.id); setFeedback("");
                        try {
                          await onRequestCheck(item.check);
                          setFeedback(zh ? "已加入补件清单，尚未向公司发送。" : "Added to document requests. Nothing was sent.");
                        } catch {
                          setFeedback(zh ? "无法确认补件状态，请刷新后核对原文与清单。" : "Refresh to verify the source and request list.");
                        } finally { setAdding(undefined); }
                      }}>
                      {item.requestKey ? (zh ? "查看补件进度" : "View request") : adding===item.id ? "…" : (zh ? "加入补件清单" : "Add to requests")}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="bento-circle-btn"
                  onClick={() => item.check ? onInspect?.(item.check.evidenceId) : onOpenDd(item.requestKey)}
                  title={item.where}
                  aria-label={item.where}
                >
                  <ArrowRight size={15} />
                </button>
              </article>
            ))}
          </div>
        ) : (
          <div className="bento-priority-tile">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{verifiedMetricCount < metricRows.length
                ? (zh ? `仍有 ${metricRows.length - verifiedMetricCount} 项核心指标待补充或核实` : `${metricRows.length - verifiedMetricCount} key metrics need evidence or verification`)
                : zh ? "暂无优先核实事项" : "No priority issues listed"}</div>
              <div className="muted-copy" style={{ fontSize: 12.5, marginTop: 4 }}>{zh ? "可前往尽调页检查风险登记和补件清单。" : "Review the risk register and document requests in diligence."}</div>
            </div>
          </div>
        )}
      </section>

      {/* Row 2 · Right (5 cols): Deal & Valuation + Core Operating Metrics */}
      <div className="bento-span-5" style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
        {/* Deal & Valuation */}
        <SpotlightSurface as="section" tone="light" tilt className="bento-card" ariaLabel={zh ? "交易与估值快照" : "Deal & Valuation"}>
          <div className="bento-head">
            <h2 className="bento-title">{zh ? "交易与估值" : "Deal & Valuation"}</h2>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {canSimulate ? (
                <button
                  type="button"
                  className="btn-secondary"
                  style={{
                    fontSize: 11.5,
                    padding: "4px 10px",
                    ...(simPre != null ? { background: "var(--navy-700, #14306B)", color: "#ffffff", borderColor: "var(--navy-700, #14306B)" } : {}),
                  }}
                  aria-pressed={simPre != null}
                  onClick={() => setSimPre(simPre == null ? askPre : null)}
                >
                  <SlidersHorizontal size={12} />
                  {zh ? "报价试算" : "What-If"}
                </button>
              ) : null}
              {onOpenValuation ? (
                <button
                  type="button"
                  className="bento-circle-btn"
                  onClick={onOpenValuation}
                  title={zh ? "打开估值模型" : "Open valuation model"}
                  aria-label={zh ? "打开估值模型" : "Open valuation model"}
                >
                  <ArrowUpRight size={15} />
                </button>
              ) : null}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <strong className="bento-hero-num tabular" style={{ fontSize: 28, color: changed ? "var(--navy-700, #14306B)" : undefined }}>
              {simPre != null
                ? fmtMoneyM(simPre, currency)
                : sourcePre ? formatNativeMoney(sourcePre.amount, sourcePre.currency, zh)
                : reportedOnly ? (zh ? "财务披露核对" : "Disclosure review")
                : askPre == null ? (zh ? "暂无可用报价" : "Ask unavailable") : fmtMoneyM(askPre, currency)}
            </strong>
            <span className="bento-meta tabular" style={{ fontSize: 12.5 }}>
              {changed
                ? (zh ? `试算投前（原报价 ${fmtMoneyM(askPre, currency)}）` : `Simulated pre-money (ask ${fmtMoneyM(askPre, currency)})`)
                : askPre == null
                  ? sourcePre ? (zh ? "材料披露投前 · 原币，待核实" : "Reported pre-money · unverified")
                  : reportedOnly ? (zh ? "未见本轮报价" : "No round terms")
                  : (zh ? "请核对本轮投前报价和币种" : "Check the pre-money ask and currency")
                  : analystAsk ? (zh ? "分析师录入投前" : "Analyst-entered pre-money") : (zh ? "材料披露投前" : "Pre-money ask")}
              {impliedMult}
            </span>
          </div>

          {askEvidence || sourceRound ? <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:10}}>
            {askEvidence ? <button type="button" className="btn-secondary" onClick={()=>onInspect?.(askEvidence)}>{zh?"核对投前原文":"Verify ask"}</button> : null}
            {sourceRound ? <button type="button" className="btn-secondary" onClick={()=>onInspect?.(sourceRound.evidenceId)}>{zh?"整轮披露 ":"Reported round "}{formatNativeMoney(sourceRound.amount,sourceRound.currency,zh)}</button> : null}
          </div> : null}
          {simPre != null && effectivePre != null ? (
            <div className="whatif-box">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5, marginBottom: 6 }}>
                <span style={{ fontWeight: 600, color: "var(--navy-900, #0F2554)" }}>
                  {zh ? "拖动调整谈判投前估值" : "Drag to simulate negotiated pre-money"}
                </span>
                {changed ? (
                  <button
                    type="button"
                    className="brief-row-action"
                    style={{ fontSize: 11.5, color: "var(--navy-700, #14306B)" }}
                    onClick={() => setSimPre(askPre)}
                  >
                    {zh ? "恢复原报价" : "Reset"}
                  </button>
                ) : null}
              </div>
              <input
                type="range"
                className="whatif-slider"
                min={sliderMin}
                max={sliderMax}
                step="any"
                value={effectivePre}
                onChange={(e) => setSimPre(Number(e.target.value))}
                aria-label={zh ? "试算投前估值" : "Simulated pre-money valuation"}
              />
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--ink-muted)", marginTop: 4 }} className="tabular">
                <span>{fmtMoneyM(sliderMin, currency)}</span>
                <span>{ownershipPct != null
                  ? (zh ? `入场股比 ${ownershipPct}%` : `Entry ${ownershipPct}%`)
                  : (zh ? "交易条款待核对" : "Check transaction terms")}{impliedMult}</span>
                <span>{fmtMoneyM(sliderMax, currency)}</span>
              </div>
            </div>
          ) : null}

          {hasConsensus && valuation ? (
            <div style={{ marginTop: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                <span style={{ color: "var(--ink-secondary)", fontWeight: 500 }}>
                  {isTrialVal ? (zh ? "估值试算区间（输入待核实）" : "Trial range · inputs pending verification") : (zh ? "模型估值区间" : "Model valuation range")}
                </span>
                <span className="tabular" style={{ color: "var(--ink-primary)", fontWeight: 600 }}>
                  {fmtMoneyM(valuation.consensus.low, currency)} – {fmtMoneyM(valuation.consensus.high, currency)}
                </span>
              </div>
              <div className="brief-val-bar" style={{ height: 7, margin: "8px 0 5px" }}>
                <div className="brief-val-range" style={{ left: `${barLeftPct}%`, width: `${barWidthPct}%` }} />
                <div className="brief-val-mid" style={{ left: `${barMidPct}%`, width: 7, height: 7 }} />
                {effectivePre != null ? <div className="brief-val-ask" style={{ left: `${barAskPct}%` }} /> : null}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--ink-muted)" }}>
                <span>{zh ? `中位 ${fmtMoneyM(valuation.consensus.mid, currency)}` : `Mid ${fmtMoneyM(valuation.consensus.mid, currency)}`}</span>
                <span style={{ color: "var(--reject-fg)", fontWeight: 500 }}>
                  {changed
                    ? (zh ? `红线为试算投前 ${fmtMoneyM(simPre, currency)}` : `Red = Sim ${fmtMoneyM(simPre, currency)}`)
                    : askPre == null
                      ? (zh ? "无材料报价，未画报价线" : "No stated ask")
                      : (zh ? `红线为投前报价 ${fmtMoneyM(valuation.askingPreMoney, currency)}` : `Red = Ask ${fmtMoneyM(valuation.askingPreMoney, currency)}`)}
                </span>
              </div>
            </div>
          ) : null}

          {!hasConsensus ? (
            <div className="brief-no-valuation" style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, background: "var(--bg-subtle)", fontSize: 12.5, lineHeight: 1.55 }}>
              <strong style={{ color: "var(--ink-primary)" }}>{zh ? "缺依据，不出估值" : "Valuation range withheld"}</strong>
              <div style={{ color: "var(--ink-secondary)", marginTop: 2 }}>{incomeConflict || conflictMetrics.has("revenue") ? (zh ? "收入数据存在口径差异，待核对" : "Resolve the conflicting revenue figures")
                : reportedOnly ? (zh?"仅展示披露数据，不将季度或累计收入年化为 ARR。":"Quarterly and year-to-date figures are not ARR.")
                : sourcePre && sourcePre.currency!==currency ? (zh?"报价与基金币种不同，未计入模型。":"The foreign-currency ask is not used in the model.")
                : sourceRound && valuation?.transactionSources?.roundRaiseAmount?.kind==="assumption"
                  ? (zh ? "材料披露的整轮金额仅供核对，未计入估值模型。" : "The reported round is for reference only and is excluded from the model.")
                : grounding.missing.filter((m) => !/报价|ask/.test(m)).join(zh ? "、" : ", ") || (zh ? "模型区间不可用" : "Model range unavailable")}</div>
            </div>
          ) : null}

          <div className="bento-subtiles" style={{ paddingTop: 14 }}>
            <div className="bento-subtile">
              <span className="bento-subtile-label">{zh ? "本基金拟投" : "Cheque"}</span>
              <strong className="bento-subtile-val tabular">{invest != null ? fmtMoneyM(invest, currency) : (zh ? "未填写" : "Not entered")}</strong>
              <span className="bento-subtile-sub tabular">{ownershipPct != null ? (zh ? `入场约 ${ownershipPct}%` : `~${ownershipPct}% entry`) : "—"}</span>
            </div>
            <div className="bento-subtile">
              <span className="bento-subtile-label">{zh ? "轮次" : "Round"}</span>
              <strong className="bento-subtile-val">{stageLabel(data.deal.roundName || data.deal.stage, zh)}</strong>
              <span className="bento-subtile-sub">{geoLabel(data.deal.geography, zh)}</span>
            </div>
            <div className="bento-subtile">
              <span className="bento-subtile-label">{zh ? "赛道" : "Sector"}</span>
              <strong className="bento-subtile-val">{data.deal.sector || "—"}</strong>
              <span className="bento-subtile-sub">{outOfEarlyScope ? (zh ? "不套早期模板" : "Outside template")
                : excluded ? (zh ? "不符合基金条件" : "Mandate exclusion")
                : data.deal.fundFit === "pass" ? (zh ? "符合策略" : "Meets mandate rules") : (zh ? "待确认" : "Check mandate")}</span>
            </div>
          </div>
        </SpotlightSurface>

        {/* Core Operating Metrics (Single Source of Truth — No Duplicate Health Bars) */}
        <section className="bento-card" aria-label={zh ? "核心经营指标" : "Core Operating Metrics"}>
          <div className="bento-head" style={{ marginBottom: 8 }}>
            <h2 className="bento-title">{zh ? "核心经营指标" : "Core Operating Metrics"}</h2>
            <span className="bento-meta">{zh ? "点击指标核对来源" : "Select a metric to review sources"}</span>
          </div>

          <div style={{ display: "flex", flexDirection: "column" }}>
            {metricRows.map((row, idx) => (
              <button
                key={row.label}
                type="button"
                className="brief-metric-btn"
                onClick={() => row.evidenceId && onInspect ? onInspect(row.evidenceId) : onOpenMetric?.(row.metricKey)}
                disabled={!onOpenMetric}
                style={{
                  borderTop: idx === 0 ? "none" : "1px solid var(--border-rule)",
                  cursor: onOpenMetric ? "pointer" : "default",
                }}
                title={row.exact ? `${row.label} · ${row.exact} · ${row.context}` : onOpenMetric ? (zh ? `在「证据 · 按指标核实」中查看 ${row.label} 原文` : `Inspect ${row.label} evidence`) : undefined}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>{row.label}</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {row.context}
                  </div>
                </div>
                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <div className="tabular" style={{ fontSize: 14, fontWeight: 600, color: row.value === "—" ? "var(--ink-muted)" : "var(--ink-primary)" }}>
                    {row.value}
                  </div>
                  <span className="status-inline" style={{ fontSize: 11, justifyContent: "flex-end" }}>
                    <span className={`status-dot is-${row.status.tone}`} aria-hidden="true" />
                    <span>{row.status.text}</span>
                  </span>
                </div>
                {onOpenMetric ? <ArrowRight size={13} className="brief-metric-arrow" aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
