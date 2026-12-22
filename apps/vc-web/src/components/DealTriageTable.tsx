import { ArrowUpDown } from "lucide-react";

import { isOfflineScreen } from "../brief-priorities";
import { computeRankingScore, convictionTier, type DashboardDeal } from "../api";
import { t, type Locale } from "../i18n";
import { outsideEarlyTemplate } from "../stage-scope";
import { criterionLabel, geoLabel, stageLabel } from "../text";

function avatarInitial(name: string): string {
  const t = (name || "?").trim();
  const ch = Array.from(t)[0] ?? "?";
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
}

function avatarTone(name: string): number {
  let h = 0;
  for (const c of name || "") h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 4;
}


export type SortField = "rank" | "raw" | "coverage" | "risks";

interface DealTriageTableProps {
  locale: Locale;
  deals: DashboardDeal[];
  sortField: SortField;
  allowCompare?: boolean;
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSort: (field: SortField) => void;
  onSelectDeal: (deal: DashboardDeal) => void;
  onOpenDealTab?: (deal: DashboardDeal, tab: "brief" | "dd" | "valuation") => void;
}

function verdictPill(locale: Locale, verdict: DashboardDeal["suggestedResult"]) {
  if (verdict === "proceed") return <span className="pill pill-proceed">{t(locale, "verdictProceed")}</span>;
  if (verdict === "watch_requires_review") return <span className="pill pill-watch">{t(locale, "verdictReview")}</span>;
  if (verdict === "watch") return <span className="pill pill-watch">{t(locale, "verdictWatch")}</span>;
  if (verdict === "reject") return <span className="pill pill-reject">{t(locale, "verdictReject")}</span>;
  if (verdict === "check_only") return <span className="pill pill-neutral">{t(locale, "verdictCheckOnly")}</span>;
  return <span className="pill pill-neutral">{t(locale, "verdictNone")}</span>;
}

function fitPill(locale: Locale, fit: DashboardDeal["fundFit"]) {
  if (fit === "pass") return <span className="pill pill-proceed">{t(locale, "fitPass")}</span>;
  if (fit === "fail") return <span className="pill pill-reject">{t(locale, "fitFail")}</span>;
  if (fit === "out_of_scope") return <span className="pill pill-neutral" title={locale === "zh" ? "硬件或 B 轮以后：只做抽取与核对，不套早期 SaaS 评分红线" : "Hardware or Series B+: extraction and checks only"}>{t(locale, "fitOutOfScope")}</span>;
  return <span className="pill pill-neutral">{t(locale, "fitUnknown")}</span>;
}

export function DealTriageTable({ locale, allowCompare = true, deals, sortField, selectedIds, onToggleSelect, onSort, onSelectDeal, onOpenDealTab }: DealTriageTableProps) {
  const hasScores = deals.some((deal) => deal.screeningScore != null);
  if (deals.length === 0) {
    return (
      <div className="table-wrap">
        <div className="empty-state">
          <h3>{t(locale, "emptyFilter")}</h3>
        </div>
      </div>
    );
  }

  return (
    <div className="table-wrap">
      <table className="triage-table">
        <thead>
          <tr>
            {allowCompare && <th style={{ width: 34 }} aria-label={locale === "zh" ? "选择项目" : "Select deals"} />}
            <th>{t(locale, "colCompany")}</th>
            <th>{t(locale, "colStageSector")}</th>
            {hasScores && <>
              <th>
                <button
                  type="button"
                  className={`th-sort ${sortField === "rank" ? "is-active" : ""}`}
                  onClick={() => onSort("rank")}
                >
                  {t(locale, "colRankScore")}
                  <ArrowUpDown size={12} />
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort ${sortField === "raw" ? "is-active" : ""}`}
                  onClick={() => onSort("raw")}
                >
                  {t(locale, "colRawScore")}
                  <ArrowUpDown size={12} />
                </button>
              </th>
            </>}
            <th>
              <button
                type="button"
                className={`th-sort ${sortField === "coverage" ? "is-active" : ""}`}
                onClick={() => onSort("coverage")}
              >
                {t(locale, "colCoverage")}
                <ArrowUpDown size={12} />
              </button>
            </th>
            <th>{t(locale, "colFit")}</th>
            <th>
              <button
                type="button"
                className={`th-sort ${sortField === "risks" ? "is-active" : ""}`}
                onClick={() => onSort("risks")}
              >
                {t(locale, "colRisks")}
                <ArrowUpDown size={12} />
              </button>
            </th>
            <th>{t(locale, "colVerdict")}</th>
          </tr>
        </thead>
        <tbody className="stagger-list">
          {deals.map((deal) => {
            const rank = computeRankingScore(deal);
            const reason = isOfflineScreen(deal.model)
              ? deal.fundFit === "fail"
                ? (locale === "zh" ? "本地规则 · 请复核基金筛选条件" : "Local rules · mandate exclusion")
                : (locale === "zh" ? "本地规则 · 仅提取和核对材料" : "Local rules · evidence review only")
              : deal.suggestionReason;
            const barWidth = deal.screeningScore === null || deal.fundFit === "fail" ? 0 : Math.max(4, Math.min(100, rank));
            const barClass =
              deal.suggestedResult === "reject"
                ? "is-reject"
                : deal.suggestedResult === "watch" || deal.suggestedResult === "watch_requires_review"
                  ? "is-watch"
                  : "";
            const totalRisks = deal.redFlags.length + deal.openConflicts;
            const checked = selectedIds.includes(deal.id);
            const tier = convictionTier(deal.screeningScore);
            const spikeCount = deal.spikes?.length ?? 0;
            return (
              <tr
                key={deal.id}
                tabIndex={0}
                className={`triage-row ${checked ? "is-checked" : ""}`}
                onClick={() => onSelectDeal(deal)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectDeal(deal);
                  }
                }}
              >
                {allowCompare && <td onClick={(e) => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selectedIds.length >= 4}
                    aria-label={locale === "zh" ? `选择 ${deal.companyName} 进行对比或初筛` : `Select ${deal.companyName} to compare or screen`}
                    onChange={() => onToggleSelect(deal.id)}
                  />
                </td>}
                <td>
                  <div className="company-cell">
                  <span className={`company-avatar tone-${avatarTone(deal.companyName)}`} aria-hidden="true">{avatarInitial(deal.companyName)}</span>
                  <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="company-name">{deal.companyName}</span>
                    {deal.companyName.includes("核验样本") || deal.model?.includes("回测导入") ? (
                      <span className="pill pill-neutral" style={{ fontSize: 10.5 }}>{locale === "zh" ? "样例" : "Demo"}</span>
                    ) : null}
                    {spikeCount > 0 ? (
                      <span
                        className="pill pill-spike"
                        title={deal.spikes?.map((s) => criterionLabel(s.label, locale === "zh")).join(" · ")}
                      >
                        {locale === "zh" ? `${spikeCount} 项优势` : `${spikeCount} Strength${spikeCount > 1 ? "s" : ""}`}
                      </span>
                    ) : null}
                    {deal.owner ? <span className="mem-scope">{deal.owner}</span> : null}
                    {onOpenDealTab ? (
                      <span className="row-quick-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="row-quick-btn"
                          onClick={() => onOpenDealTab(deal, "brief")}
                        >
                          {locale === "zh" ? "简报" : "Brief"}
                        </button>
                        <button
                          type="button"
                          className="row-quick-btn"
                          onClick={() => onOpenDealTab(deal, "dd")}
                        >
                          {locale === "zh" ? "尽调" : "DD"}
                        </button>
                        <button
                          type="button"
                          className="row-quick-btn"
                          onClick={() => onOpenDealTab(deal, "valuation")}
                        >
                          {locale === "zh" ? "估值" : "Valuation"}
                        </button>
                      </span>
                    ) : null}
                  </div>
                  {reason ? <div className="company-sub">{reason}</div> : null}
                  </div>
                  </div>
                </td>
                <td>
                  <div>{stageLabel(deal.roundName || deal.stage, locale === "zh")}</div>
                  <div className="company-sub">
                    {[deal.sector, deal.geography ? geoLabel(deal.geography, locale === "zh") : null].filter(Boolean).join(" / ") || "—"}
                  </div>
                </td>
                {hasScores && <>
                  <td className="tabular">
                    {deal.screeningScore == null ? "—" : (
                      <div className="rank-cell">
                        <span className={`rank-num ${rank < 0 ? "is-neg" : ""}`}>{Math.round(rank)}</span>
                        <div className="rank-bar-track" aria-hidden="true">
                          <div className={`rank-bar-fill ${barClass}`} style={{ width: `${barWidth}%` }} />
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="tabular">
                    {deal.screeningScore == null ? "—" : (
                      <span className={`pill ${tier.cls}`} style={{ minWidth: 32, justifyContent: "center" }}>
                        {tier.tier}
                      </span>
                    )}
                  </td>
                </>}
                <td className="tabular">
                  {deal.evidenceCoverage === null ? "—" : `${Math.round(deal.evidenceCoverage)}%`}
                </td>
                <td>{fitPill(locale, outsideEarlyTemplate(deal) && deal.fundFit === "unknown" ? "out_of_scope" : deal.fundFit)}</td>
                <td>
                  {deal.openConflicts > 0 ? (
                    <span className="status-inline">
                      <span className="status-dot is-danger" aria-hidden="true" />
                      <span style={{ color: "var(--reject-fg)", fontWeight: 500 }}>
                        {locale === "zh" ? `${deal.openConflicts} 项冲突待核实` : `${deal.openConflicts} conflict${deal.openConflicts > 1 ? "s" : ""}`}
                      </span>
                    </span>
                  ) : deal.redFlags.length > 0 ? (
                    <span className="status-inline">
                      <span className="status-dot is-warn" aria-hidden="true" />
                      <span style={{ color: "var(--ink-primary)" }}>
                        {locale === "zh" ? `${deal.redFlags.length} 项红旗待复核` : `${deal.redFlags.length} flag${deal.redFlags.length > 1 ? "s" : ""}`}
                      </span>
                    </span>
                  ) : deal.screeningScore === null ? (
                    <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{deal.fundFit === "fail" ? (locale === "zh" ? "复核基金限制" : "Check fund rules") : deal.suggestedResult === "check_only" ? (locale === "zh" ? "核对数字与原文" : "Check figures") : locale === "zh" ? "待运行初筛" : "Pending screen"}</span>
                  ) : (
                    <span className="status-inline">
                      <span className="status-dot is-ok" aria-hidden="true" />
                      <span>{locale === "zh" ? "无明显阻断" : "No blockers"}</span>
                    </span>
                  )}
                </td>
                <td>{isOfflineScreen(deal.model) && deal.fundFit === "fail"
                ? <span className="pill pill-neutral">{locale === "zh" ? "复核基金条件" : "Review mandate"}</span>
                : verdictPill(locale, deal.suggestedResult)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
