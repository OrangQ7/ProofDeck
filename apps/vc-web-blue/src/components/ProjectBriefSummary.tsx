import { ArrowRight, ArrowUpRight } from "lucide-react";
import { convictionTier, type CompanyWorkspace, type DdWorkflowDto, type DealDiagnosticsReportDto, type EvidenceItem, type ValuationOutputDto } from "../api";
import type { Locale } from "../i18n";
import { rankBriefPriorities } from "../brief-priorities";
import { formatFigure, formatNativeMoney, isPublicFilingTitle } from "../text";
import { arrBasisLabel, chequeGrounded, fmtMoneyM, sourceLabel, trialReasons, valuationGrounding } from "../transaction-display";

function findPrimaryMetric(evidence: EvidenceItem[], pattern: RegExp): { value: string; verified: boolean; publicFiling: boolean; source: string } | null {
  for (const ev of evidence) {
    if (ev.disabledAt || ev.publicLead) continue;
    const normalized = ev.quotedText.replace(/[\u2E80-\u2FDF]/g, (ch) => ch.normalize("NFKC"));
    const m = pattern.exec(normalized);
    if (m?.[1]) {
      return {
        value: m[1],
        verified: ev.evidenceType === "verified_fact" || ev.evidenceType === "external_evidence",
        publicFiling: isPublicFilingTitle(ev.materialTitle),
        source: `${ev.materialTitle} · ${ev.locationValue}`,
      };
    }
  }
  return null;
}

type DotTone = "danger" | "warn" | "ok" | "neutral";

interface MetricRow {
  metricKey: "arr" | "retention" | "margin" | "customers" | "funding";
  label: string;
  value: string;
  context: string;
  conflicted?: boolean;
  conflictKey?: string;
  comparison?: string[];
  status: { text: string; tone: DotTone };
}

export function ProjectBriefSummary({
  data,
  workflow,
  valuation,
  diagnostics,
  locale,
  workflowUnavailable,
  hasMaterials,
  isOffline,
  onOpenSources,
  onOpenDd,
  onOpenValuation,
  onOpenMetric,
}: {
  data: CompanyWorkspace;
  workflow: DdWorkflowDto | null;
  valuation?: ValuationOutputDto | null;
  diagnostics?: DealDiagnosticsReportDto | null;
  locale: Locale;
  workflowUnavailable: boolean;
  hasMaterials: boolean;
  isOffline: boolean;
  onOpenSources: () => void;
  onOpenDd: (requestKey?: string) => void;
  onOpenValuation?: () => void;
  onOpenMetric?: (metricKey: string) => void;
}) {
  const zh = locale === "zh";
  const outOfEarlyScope = data.deal.suggestedResult === "check_only";
  const { items, more } = rankBriefPriorities(workflow, zh, 3, outOfEarlyScope);
  const gate = workflow?.riskGate;
  const readiness = workflow?.icReadiness;
  const current = !workflowUnavailable && workflow != null;
  const currency = valuation?.currency ?? "USD";
  const grounding = valuationGrounding(valuation, zh);
  const arrVal = valuation?.currentArr ?? null;
  const hasRange = grounding.range && valuation && !valuation.consensus.suppressed && valuation.consensus.high > valuation.consensus.low;
  const hasCheque = chequeGrounded(valuation);
  const roundSource = valuation?.transactionSources?.roundRaiseAmount;
  const hasRound = roundSource && roundSource.kind !== "assumption" && valuation?.roundRaiseAmount != null;
  // Use the same saved, same-price round as Valuation. Never infer the round from the cheque.
  const entryPct = grounding.ask && hasRound && hasCheque ? valuation?.reverseAsk.ownershipAtAskPct : null;

  const conflictMetrics = new Set(data.conflicts.filter((c) => c.status === "open").map((c) => c.metricKey.toLowerCase()));
  const revHit = findPrimaryMetric(data.evidence, /(?:营业总?收入|年营收|总营收|营收)[^\d\n]{0,24}(?:[\d.]+\s*亿元[、,，]\s*)*(\d+(?:\.\d+)?\s*(?:亿元|万元|亿|万))/i);
  const nrrHit = findPrimaryMetric(data.evidence, /(?:NRR|净收入留存|净留存|net revenue retention)[^\d\n]{0,20}(\d{2,3}(?:\.\d+)?%)/i);
  const gmHit = findPrimaryMetric(data.evidence, /(?:主营业务)?(?:毛利率?|gross margin)[^\d\n]{0,24}(\d{1,3}(?:\.\d+)?%)/i);
  const custHit = findPrimaryMetric(data.evidence, /(\d[\d,]*(?:\.\d+)?\s*(?:家|万|k|million)?\s*(?:付费|企业|年度|活跃)?(?:客户|customers?|clients?))/i);
  const churnHit = findPrimaryMetric(data.evidence, /(?:月?流失率?|monthly churn|churn)[^\d\n]{0,20}(\d{1,2}(?:\.\d+)?%)/i);
  const valley = diagnostics?.cashValley;

  const hasPublicFiling = data.evidence.some((e) => !e.disabledAt && !e.publicLead && isPublicFilingTitle(e.materialTitle));
  const claimSourceStatus = (hit: { verified: boolean; publicFiling: boolean }): { text: string; tone: DotTone } =>
    hit.verified
      ? { text: zh ? "已核实" : "Verified", tone: "ok" }
      : hit.publicFiling
        ? { text: zh ? "公开披露" : "Public filing", tone: "ok" }
        : { text: zh ? "创始人自述" : "Founder stated", tone: "neutral" };

  const arrStatus = (): { text: string; tone: DotTone } => {
    const kind = valuation?.arrBasis?.kind;
    if (kind === "analyst") return { text: zh ? "手动录入" : "Analyst input", tone: "neutral" };
    if (kind === "verified") return { text: zh ? "已核实" : "Verified", tone: "ok" };
    if (kind === "reconciled") return { text: zh ? "对账暂用" : "Reconciled", tone: "warn" };
    if (kind === "company_stated") return hasPublicFiling ? { text: zh ? "公开披露" : "Public filing", tone: "ok" } : { text: zh ? "创始人自述" : "Founder stated", tone: "neutral" };
    if (kind === "fx_missing") return { text: zh ? "待填汇率" : "FX missing", tone: "warn" };
    if (revHit) return claimSourceStatus(revHit);
    return { text: zh ? "未披露" : "Not disclosed", tone: "neutral" };
  };

  const formatCustomerVal = (raw: string | undefined): string => {
    if (!raw) return "—";
    if (!zh) return raw.replace(/\s*家?\s*(?:付费|企业|年度|活跃)?客户$/, "");
    return raw.replace(/\s*(?:paying|active|enterprise|annual)?\s*(?:customers?|clients?)\b/gi, " 家").replace(/\s+/g, " ").trim();
  };
  const cashEvidenceQuote = valley?.evidence?.[0]?.quote ?? "";
  const cashCurrency = /\b(?:RMB|CNY)\b|[¥￥]|人民币|亿元|万元/i.test(cashEvidenceQuote)
    ? "CNY"
    : /\bUSD\b|US\$|\$/i.test(cashEvidenceQuote)
      ? "USD"
      : (valuation?.arrBasis?.originalCurrency ?? currency);
  const hasCashOnly = valley?.runwayMonths == null && valley?.cashBalance != null && valley.cashBalance > 0;

  const isRevenue = valuation?.arrBasis?.metric === "revenue"
    || (revHit && valuation?.arrBasis?.kind === "assumption")
    || (outOfEarlyScope && !valuation?.arrBasis?.metric);
  const metricRows: MetricRow[] = [
    {
      metricKey: "arr",
      label: isRevenue ? (zh ? "营业收入" : "Revenue") : "ARR",
      value: valuation?.arrBasis?.kind === "fx_missing" && valuation.arrBasis.originalAmount
        ? formatNativeMoney(valuation.arrBasis.originalAmount, valuation.arrBasis.originalCurrency, zh)
        : grounding.arr ? fmtMoneyM(arrVal, currency)
          : valuation?.arrBasis?.kind === "assumption" && revHit ? revHit.value : "—",
      context: valuation?.arrBasis && valuation.arrBasis.kind !== "assumption"
        ? arrBasisLabel(valuation.arrBasis, zh, { publicFiling: hasPublicFiling })
        : (revHit ? revHit.source : (zh ? "待补充财务明细" : "Pending financials")),
      conflicted: conflictMetrics.has(isRevenue ? "revenue" : "arr") || valuation?.arrBasis?.kind === "unverified_conflict",
      status: arrStatus(),
    },
    ...(!outOfEarlyScope || nrrHit ? [{
      metricKey: "retention" as const,
      label: zh ? "净留存率 (NRR)" : "Net Revenue Retention",
      value: nrrHit?.value ?? "—",
      context: nrrHit ? nrrHit.source : (zh ? "需索取分月留存表" : "Request cohort retention"),
      conflicted: conflictMetrics.has("net_revenue_retention") || conflictMetrics.has("nrr"),
      status: nrrHit
        ? claimSourceStatus(nrrHit)
        : { text: zh ? "未披露" : "Not disclosed", tone: "neutral" as DotTone },
    }] : []),
    {
      metricKey: "margin",
      label: zh ? "毛利率" : "Gross Margin",
      value: gmHit?.value ?? "—",
      context: gmHit ? gmHit.source : (outOfEarlyScope ? (zh ? "待补充毛利率明细" : "Pending gross margin breakdown") : (zh ? "需区分软件毛利与人工成本" : "Separate SaaS vs services")),
      conflicted: conflictMetrics.has("gross_margin"),
      status: gmHit
        ? claimSourceStatus(gmHit)
        : { text: zh ? "未披露" : "Not disclosed", tone: "neutral" },
    },
    {
      metricKey: "customers",
      label: zh ? "客户规模" : "Customers",
      value: formatCustomerVal(custHit?.value),
      context: custHit ? custHit.source : (zh ? "需核对有效付费合同清单" : "Verify active contract list"),
      conflicted: conflictMetrics.has("customer_count"),
      status: custHit
        ? claimSourceStatus(custHit)
        : { text: zh ? "未披露" : "Not disclosed", tone: "neutral" },
    },
    ...(churnHit ? [{
      metricKey: "retention" as const,
      label: zh ? "客户流失率" : "Churn",
      value: churnHit.value,
      context: churnHit.source,
      conflictKey:"churn",
      conflicted: conflictMetrics.has("churn"),
      status: claimSourceStatus(churnHit),
    }] : []),
    {
      metricKey: "funding",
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
              : { text: zh ? "未披露" : "Not disclosed", tone: "neutral" },
    },
  ];

  // Keep both figures in the conflict evidence instead of privileging whichever quote appeared first.
  for (const row of metricRows) {
    if (row.conflicted) {
      row.status = { text: zh ? "有冲突" : "Conflict", tone: "danger" };
      row.value = "—";
      row.context = zh ? "材料口径不一致，请核对原文" : "Sources disagree. Review the original figures.";
      const keys=row.conflictKey?[row.conflictKey]:{
        arr:[isRevenue?"revenue":"arr"], retention:["nrr","net_revenue_retention"],
        margin:["gross_margin"], customers:["customer_count"], funding:[]
      }[row.metricKey];
      const subjects=(workflow?.judgment??[]).filter(j=>j.open && keys.includes(j.metricKey?.toLowerCase()??""));
      // Only pair a single open issue from one period. The figures stay unadopted.
      if(!workflowUnavailable && subjects.length===1){
        const issue=subjects[0];
        const comparison=[...new Set(issue.sources.map(v=>formatFigure(v.value,zh)))];
        if(comparison.length===2 && comparison.every(s=>s!=="—" && s.length<=22)){
          row.comparison=comparison;
          row.context=[issue.periodLabel,zh?"两组数字待核实":"Verify both figures"].filter(Boolean).join(" · ");
        }
      }
    }
  }

  const hasSources = data.evidence.some((e) => !e.disabledAt && !e.publicLead);
  const blocked = gate?.gate === "blocked";
  const critical = gate?.openCritical ?? 0;
  const conditional = gate?.gate === "conditional";
  const excluded = data.deal.fundFit === "fail";
  const status = () => {
    if (workflowUnavailable) return zh ? "尽调状态更新失败，暂无法确认上会条件" : "Diligence unavailable. IC status is unconfirmed.";
    if (!workflow) return zh ? "正在核对尽调进度…" : "Checking diligence status…";
    if (blocked) return zh ? `暂缓上会，${critical} 项严重风险待处理` : `IC paused · ${critical} critical risk(s) open`;
    if (excluded) return zh ? "触发基金排除条件，需复核投资范围" : "Review the fund mandate exclusion";
    if (conditional) return zh ? `${gate.openSignificant} 项重大风险待复核` : `${gate.openSignificant} significant risk(s) to review`;
    if (items.length) return zh ? `${items.length+more} 项待核查` : `${items.length+more} open item${items.length+more===1?"":"s"} to review`;
    if (!hasMaterials) return zh ? "请先上传项目材料" : "Upload the first document";
    if (!hasSources) return zh ? "暂无可核对的原文，请检查材料" : "Check the documents for usable source text";
    if (outOfEarlyScope) return zh ? "仅核对原文与补件，不使用早期软件评分模板" : "Check sources and requests only. Early-stage software scoring is off.";
    if (isOffline) return zh?"离线核对完成，请复核证据和补件":"Local checks complete. Review evidence and requests.";
    if (data.deal.suggestedResult === "reject") return zh ? "初筛建议放弃，复核依据后再决策" : "Review the screening rationale before passing";
    if (data.deal.suggestedResult === "watch_requires_review") return zh ? "初筛结果待人工复核" : "Screening requires analyst review";
    if (data.deal.suggestedResult === "watch") return zh ? "核对现有材料，确认补件需求" : "Check the evidence and identify missing documents";
    if (!data.deal.suggestedResult) return zh ? "待初筛，请先核对材料" : "Check the documents before screening";
    return zh ? "当前未发现阻断风险" : "No blocking risks recorded";
  };
  const reviewSources = !blocked && !items.length && (!hasSources || (!isOffline && !data.deal.suggestedResult));
  return (
    <div className="bento-grid brief-summary">
      <section className="brief-next bento-span-12" aria-label={zh ? "当前进展与下一步" : "Current status and next step"}>
        <div className="brief-first">
          <i className="brief-number" aria-hidden="true">01</i>
          <h2>
            <span className={`status-dot is-${excluded || blocked ? "danger" : conditional || items.length || workflowUnavailable ? "warn" : "neutral"}`} aria-hidden="true" />
            {status()}
          </h2>
          <div className="brief-meta tabular">
            {current && hasMaterials && readiness && readiness.components.length > 0 ? (
              <span>{zh ? "上会准备" : "IC checklist"} {readiness.completeCount}/{readiness.components.length}</span>
            ) : null}
            {isOffline && <span>{zh?"本地规则核对 · 未作投资评级":"Local checks · No investment rating"}</span>}
            {data.deal.screeningScore != null && (
              <span>{zh ? "初筛" : "Screening"} {data.deal.screeningScore.toFixed(1)} · {convictionTier(data.deal.screeningScore).tier}</span>
            )}
            {data.deal.evidenceCoverage != null && (
              <span>{zh ? "引用覆盖" : "Citation coverage"} {Math.round(data.deal.evidenceCoverage)}%</span>
            )}
          </div>
        </div>
        {current && (
          <button
            type="button"
            className="btn-primary"
            onClick={reviewSources ? onOpenSources : () => onOpenDd(blocked ? undefined : items[0]?.requestKey)}
          >
            {blocked ? (zh ? "处理阻断风险" : "Review blockers")
              : items.length ? (zh ? "核实第一项" : "Review first issue")
              : reviewSources ? (zh ? "查看材料" : "Open documents")
              : (zh ? "检查冲突与补件" : "Review diligence")}
            <ArrowRight size={14} />
          </button>
        )}
      </section>

      {hasMaterials && <section className="bento-card bento-span-7 brief-metrics" aria-label={zh ? "核心经营指标" : "Core Operating Metrics"}>
        <div className="bento-head" style={{ marginBottom: 8 }}>
          <h2 className="bento-title">{zh ? "核心经营指标" : "Core Operating Metrics"}</h2>
          <span className="bento-meta">{zh ? "按指标查看原文" : "View sources by metric"}</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          {metricRows.map((row, idx) => (
            <button
              key={row.label}
              type="button"
              className="brief-metric-btn" data-compare={row.comparison?true:undefined}
              onClick={() => onOpenMetric?.(row.metricKey)}
              disabled={!onOpenMetric}
              style={{
                borderTop: idx === 0 ? "none" : "1px solid var(--border-rule)",
                cursor: onOpenMetric ? "pointer" : "default",
              }}
              title={onOpenMetric ? (zh ? `在「证据 · 按指标核实」中查看 ${row.label} 原文` : `Inspect ${row.label} evidence`) : undefined}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>{row.label}</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {row.context}
                </div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                <div className="tabular" style={{ fontSize: 14, fontWeight: 600, color: row.value === "—" ? "var(--ink-muted)" : "var(--ink-primary)" }}>
                  {row.comparison ? <span className="brief-figures">{row.comparison[0]}<small>{zh?"与":"vs"}</small>{row.comparison[1]}</span>:row.value}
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
      </section>}

      <div className={hasMaterials ? "bento-span-5 brief-col" : "bento-span-12 brief-col"}>
        {items.length > 0 && (
          <section className="bento-card" aria-label={zh ? "待解决的关键问题" : "Key open issues"}>
            <div className="bento-head">
              <h2 className="bento-title">{zh ? "优先核实" : "Review first"}</h2>
              {more > 0 && (
                <button type="button" className="brief-row-action" onClick={() => onOpenDd()}>
                  {zh ? `查看全部 ${items.length + more} 项` : `View all ${items.length + more}`}
                </button>
              )}
            </div>
            <div className="bento-priority-stack">
              {items.map((item) => (
                <article key={item.id} className="bento-priority-tile">
                  <div>
                    <div className="brief-priority-title">
                      {item.blocking && <span className="brief-priority-tag">P0</span>}
                      {item.title}
                    </div>
                    {item.why !== item.title && <div className="muted-copy">{item.why}</div>}
                    <div className="bento-meta">{item.missing}</div>
                  </div>
                  <button type="button" className="bento-circle-btn" onClick={() => onOpenDd(item.requestKey)} title={item.where} aria-label={item.where}>
                    <ArrowRight size={15} />
                  </button>
                </article>
              ))}
            </div>
          </section>
        )}

        {hasMaterials && <section className="bento-card" aria-label={zh ? "交易与估值" : "Deal & valuation"}>
          <div className="bento-head">
            <h2 className="bento-title">{zh ? "交易与估值" : "Deal & valuation"}</h2>
            {onOpenValuation && (
              <button type="button" className="brief-row-action" onClick={onOpenValuation}>
                {zh ? "打开估值模型" : "Open valuation"} <ArrowUpRight size={14} />
              </button>
            )}
          </div>
          {valuation ? (
            <>
              <dl className="deal-terms tabular">
                <dt>{zh ? "投前估值" : "Pre-money"}</dt>
                <dd>{grounding.ask ? fmtMoneyM(valuation.askingPreMoney, currency) : (zh ? "未披露" : "Not disclosed")}</dd>
                {hasRound && <>
                  <dt>{zh ? "整轮募资" : "Round size"}</dt>
                  <dd>{fmtMoneyM(valuation.roundRaiseAmount, currency)}</dd>
                </>}
                <dt>{zh ? "本基金拟投" : "Fund cheque"}</dt>
                <dd>{hasCheque ? fmtMoneyM(valuation.investmentAmount, currency) : (zh ? "未填写" : "Not entered")}</dd>
                {entryPct != null && <>
                  <dt>{zh ? "入场股比 · 同价同轮" : "Entry stake · same-price round"}</dt>
                  <dd>{entryPct}%</dd>
                </>}
                {hasRange && <>
                  <dt>{trialReasons(valuation, zh).length ? (zh ? "估值试算区间" : "Trial range") : (zh ? "估值区间" : "Valuation range")}</dt>
                  <dd>{fmtMoneyM(valuation.consensus.low, currency)} – {fmtMoneyM(valuation.consensus.high, currency)}</dd>
                </>}
              </dl>
              {grounding.ask && <div className="bento-meta">{zh ? "投前依据 · " : "Pre-money · "}{sourceLabel(valuation.transactionSources?.askingPreMoney, zh)}</div>}
              {!hasRange && (
                <div className="bento-meta">
                  {zh ? "暂不展示估值区间 · " : "Range withheld · "}
                  {grounding.missing.filter((m) => !/报价|ask/.test(m)).join(" · ") || (zh ? "缺少可用依据" : "Insufficient evidence")}
                </div>
              )}
            </>
          ) : <span className="muted-copy">{zh ? "暂无估值数据" : "No valuation data available"}</span>}
        </section>}
      </div>
    </div>
  );
}
