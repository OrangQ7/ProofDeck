import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

import { computeRankingScore, convictionTier, type DashboardDeal } from "../api";
import { fitText, t, verdictText, type Locale } from "../i18n";
import { geoLabel, stageLabel } from "../text";
import {isSample,isLocalResult,type SortField} from "../pipeline";
import { publicSite } from "../sample";
import "../styles/blue-table.css";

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


export type {SortField} from "../pipeline";

interface DealTriageTableProps {
  locale: Locale;
  deals: DashboardDeal[];
  sortField: SortField;
  ascending: boolean;
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSort: (field: SortField) => void;
  onSelectDeal: (deal: DashboardDeal) => void;
  onOpenDd: (deal: DashboardDeal) => void;
}

function verdictPill(locale: Locale, verdict: DashboardDeal["suggestedResult"]) {
  const tone = verdict === "proceed" || verdict === "watch_requires_review" ? "priority" : verdict === "reject" ? "reject"
    : verdict === "watch" ? "watch" : "neutral";
  return <span className={`pill pill-${tone}`}>{verdictText(locale, verdict)}</span>;
}

function fitPill(locale: Locale, fit: DashboardDeal["fundFit"]) {
  const tone = fit === "pass" ? "proceed" : fit === "fail" ? "reject" : "neutral";
  return <span className={`pill pill-${tone}`}>{fitText(locale, fit)}</span>;
}

export function DealTriageTable({ locale, deals, sortField, ascending, selectedIds, onToggleSelect, onSort, onSelectDeal, onOpenDd }: DealTriageTableProps) {
  const OrderIcon=ascending ? ArrowUp : ArrowDown;
  const order=ascending?"ascending":"descending";
  const explainRank=locale==="zh"
    ? "引用覆盖率越低，排序分越接近 50。未通过基金硬性门槛的项目再扣 100 分。"
    : "Lower citation coverage shifts the score toward 50. A failed mandate check subtracts 100 points.";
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
      <table className="triage-table pipeline-table blue-table" lang={locale}>
        <thead>
          <tr>
            <th scope="col" hidden={publicSite} aria-label={locale === "zh" ? "对比" : "Compare"} />
            <th scope="col">{t(locale, "colCompany")}</th>
            <th scope="col" aria-sort={sortField === "rank" ? order : undefined}>
              <button
                type="button"
                className={`th-sort ${sortField === "rank" ? "is-active" : ""}`}
                title={explainRank} onClick={() => onSort("rank")}
              >
                {t(locale, "colRankScore")}
                {sortField === "rank" ? <OrderIcon size={14} /> : <ArrowUpDown size={14} />}
              </button>
            </th>
            <th scope="col" aria-sort={sortField === "raw" ? order : undefined}>
              <button
                type="button"
                className={`th-sort ${sortField === "raw" ? "is-active" : ""}`}
                onClick={() => onSort("raw")}
              >
                {t(locale, "colRawScore")}
                {sortField === "raw" ? <OrderIcon size={14} /> : <ArrowUpDown size={14} />}
              </button>
            </th>
            <th scope="col" aria-sort={sortField === "coverage" ? order : undefined}>
              <button
                type="button"
                className={`th-sort ${sortField === "coverage" ? "is-active" : ""}`}
                onClick={() => onSort("coverage")}
              >
                {t(locale, "colCoverage")}
                {sortField === "coverage" ? <OrderIcon size={14} /> : <ArrowUpDown size={14} />}
              </button>
            </th>
            <th scope="col">{t(locale, "colFit")}</th>
            <th scope="col" aria-sort={sortField === "risks" ? order : undefined}>
              <button
                type="button"
                className={`th-sort ${sortField === "risks" ? "is-active" : ""}`}
                onClick={() => onSort("risks")}
              >
                {t(locale, "colRisks")}
                {sortField === "risks" ? <OrderIcon size={14} /> : <ArrowUpDown size={14} />}
              </button>
            </th>
            <th scope="col">{t(locale, "colVerdict")}</th>
          </tr>
        </thead>
        <tbody className="stagger-list">
          {deals.map((deal) => {
            const rank = computeRankingScore(deal);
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
            const zh = locale === "zh";
            const profile = [
              stageLabel(deal.roundName || deal.stage, zh),
              deal.sector,
              deal.geography && geoLabel(deal.geography, zh),
              deal.owner,
            ].filter(Boolean).join(" · ");
            return (
              <tr
                key={deal.id}
                tabIndex={0}
                className={`triage-row ${checked ? "is-checked" : ""}`}
                onClick={() => onSelectDeal(deal)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectDeal(deal);
                  }
                }}
              >
                <td hidden={publicSite} onClick={(e) => e.stopPropagation()}>
                  {!publicSite && <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selectedIds.length >= 4}
                    aria-label={locale === "zh" ? `选择对比 ${deal.companyName}` : `Compare ${deal.companyName}`}
                    onChange={() => onToggleSelect(deal.id)}
                  />}
                </td>
                <td>
                  <div className="company-cell">
                    <span className={`company-avatar tone-${avatarTone(deal.companyName)}`} aria-hidden="true">{avatarInitial(deal.companyName)}</span>
                    <div>
                      <div className="pipeline-company">
                        <span className="company-name">{deal.companyName}</span>
                        {isSample(deal) ? (
                          <span className="pill pill-neutral">{zh ? "样例" : "Demo"}</span>
                        ) : null}
                      </div>
                      <div className="company-sub">{profile}</div>
                    </div>
                  </div>
                </td>
                <td className="tabular" data-label={t(locale, "colRankScore")}>
                  <div className="rank-cell" title={explainRank}>
                    <span className={`rank-num ${deal.screeningScore != null && rank < 0 ? "is-neg" : ""}`}>
                      {deal.screeningScore === null ? "—" : rank.toFixed(1)}
                    </span>
                    {deal.screeningScore != null && <div className="rank-bar-track" aria-hidden="true">
                      <div className={`rank-bar-fill ${barClass}`} style={{ width: `${barWidth}%` }} />
                    </div>}
                  </div>
                </td>
                <td className="tabular" data-label={t(locale, "colRawScore")}>
                  <span className="pd-raw">{deal.screeningScore?.toFixed(1) ?? "—"}</span>
                  {deal.screeningScore!=null && <span className="pd-grade">{tier.tier}</span>}
                </td>
                <td className="tabular" data-label={t(locale, "colCoverage")}>
                  <span className="coverage-value">{deal.evidenceCoverage === null ? "—" : `${Math.round(deal.evidenceCoverage)}%`}</span>
                </td>
                <td data-label={t(locale, "colFit")}>{fitPill(locale, deal.fundFit)}</td>
                <td data-label={t(locale, "colRisks")}>
                  {totalRisks > 0 ? (
                    <button
                      type="button"
                      className="review-link"
                      title={zh ? "打开冲突与补件" : "Open conflicts and requests"}
                      onClick={(event) => { event.stopPropagation(); onOpenDd(deal); }}
                    >
                      <span className={`status-dot ${deal.openConflicts ? "is-danger" : "is-warn"}`} aria-hidden="true" />
                      {[
                        deal.openConflicts ? (zh ? `${deal.openConflicts} 项冲突` : `${deal.openConflicts} conflict${deal.openConflicts === 1 ? "" : "s"}`) : null,
                        deal.redFlags.length ? (zh ? `${deal.redFlags.length} 项红旗` : `${deal.redFlags.length} flag${deal.redFlags.length === 1 ? "" : "s"}`) : null,
                      ].filter(Boolean).join(" · ")}
                    </button>
                  ) : (
                    <span className="muted-copy">—</span>
                  )}
                </td>
                <td title={zh ? deal.suggestionReason ?? undefined : undefined}>{isLocalResult(deal) && deal.fundFit==="fail"
                  ? <span className="pill pill-reject">{zh?"不符合基金条件":"Outside mandate"}</span>
                  : isLocalResult(deal) ? <span className="pill pill-neutral">{zh?"离线核对":"Local checks"}</span>
                  : verdictPill(locale, deal.suggestedResult)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
