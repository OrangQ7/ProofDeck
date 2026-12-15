import { ArrowLeft, Download, Eye, EyeOff, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { computeRankingScore, vcApi, type CompanyWorkspace, type CopilotApplyResponse } from "../api";
import { t, type Locale } from "../i18n";
import { comparisonView, isOfflineScreen } from "../brief-priorities";
import { criterionLabel, rationaleLabel } from "../text";
import { CopilotDrawer } from "./CopilotDrawer";
import { dimensionLabel } from "./DimensionRadar";

function htmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const DIMENSION_ORDER = [
  "team",
  "problem",
  "market",
  "product",
  "traction",
  "business_gtm",
  "competition_moat",
  "financing_deal",
] as const;

const SERIES_COLORS = [
  { stroke: "#14306B", fill: "rgba(29, 78, 216, 0.14)" },
  { stroke: "#1F7A5A", fill: "rgba(31, 122, 90, 0.14)" },
  { stroke: "#A8670E", fill: "rgba(168, 103, 14, 0.14)" },
  { stroke: "#2B4C9B", fill: "rgba(124, 58, 237, 0.14)" },
];

interface ComparePersistedState {
  insights: string[];
  hiddenDealIds: string[];
  focusDimensions: string[];
}

interface DealCompareViewProps {
  locale: Locale;
  dealIds: string[];
  onBack: () => void;
  onOpenDeal: (dealId: string) => void;
}

export function DealCompareView({ locale, dealIds, onBack, onOpenDeal }: DealCompareViewProps) {
  const [workspaces, setWorkspaces] = useState<CompanyWorkspace[] | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const radarRef = useRef<SVGSVGElement | null>(null);

  const storageKey = useMemo(() => `vc-compare-state:${[...dealIds].sort().join(",")}`, [dealIds]);

  const [insights, setInsights] = useState<string[]>([]);
  const [hiddenDealIds, setHiddenDealIds] = useState<string[]>([]);
  const [focusDimensions, setFocusDimensions] = useState<string[]>([]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ComparePersistedState>;
        setInsights(Array.isArray(parsed.insights) ? parsed.insights : []);
        setHiddenDealIds(Array.isArray(parsed.hiddenDealIds) ? parsed.hiddenDealIds : []);
        setFocusDimensions(Array.isArray(parsed.focusDimensions) ? parsed.focusDimensions : []);
        return;
      }
    } catch {
      // ignore storage errors
    }
    setInsights([]);
    setHiddenDealIds([]);
    setFocusDimensions([]);
  }, [storageKey]);

  const persistState = useCallback(
    (next: ComparePersistedState) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore
      }
    },
    [storageKey]
  );

  const [loadFailed, setLoadFailed] = useState(false);
  const request = useRef(0);
  const loadWorkspaces = useCallback(async () => {
    const id = ++request.current;
    setLoadFailed(false);
    try {
      const list = await Promise.all(dealIds.map((key) => vcApi.companyWorkspace(key)));
      if (id === request.current) setWorkspaces(list);
    } catch {
      if (id === request.current) setLoadFailed(true);
    }
  }, [dealIds]);

  useEffect(() => {
    setWorkspaces(null);
    void loadWorkspaces();
    return () => { request.current += 1; };
  }, [loadWorkspaces]);

  const zh = locale === "zh";
  if (loadFailed) {
    return <div className="empty-state">
      <p>{zh ? "暂时无法读取全部项目，请重试。" : "Could not load all deals. Please try again."}</p>
      <button type="button" className="btn-secondary" onClick={onBack}>{t(locale, "backToDeals")}</button>{" "}
      <button type="button" className="btn-primary" onClick={() => void loadWorkspaces()}>{t(locale, "retry")}</button>
    </div>;
  }
  if (!workspaces) {
    return <div className="empty-state">{zh ? "正在加载多公司对比数据…" : "Loading comparison…"}</div>;
  }

  const visibleWorkspaces = workspaces.filter((ws) => !hiddenDealIds.includes(ws.deal.id));
  const activeWorkspaces = visibleWorkspaces.map(comparisonView);
  const allVisible = visibleWorkspaces.length === workspaces.length;
  const runs = activeWorkspaces.map((ws) => ws.run);
  const hasScores = runs.some(Boolean);
  const radarWorkspaces = activeWorkspaces.filter(({ run }) => run && DIMENSION_ORDER.every((key) =>
    run.criteria.some((item) => item.dimensionKey === key && item.rawScore != null)));
  const hasRadar = radarWorkspaces.length > 0;
  const radarNote = zh ? "仅绘制八个维度均有评分的项目，空缺值不按零分处理。" : "The chart includes only deals scored in all eight dimensions.";
  const kpiRows = [
    ...(hasScores ? [
      [zh ? "排序分" : "Rank score", ...activeWorkspaces.map(({ deal }) => deal.screeningScore == null ? "—" : computeRankingScore(deal).toFixed(1))],
      [zh ? "加权原始分" : "Raw score", ...activeWorkspaces.map(({ deal }) => deal.screeningScore?.toFixed(1) ?? "—")],
    ] : []),
    [t(locale, "colCoverage"), ...activeWorkspaces.map(({ deal }) => deal.evidenceCoverage != null ? `${Math.round(deal.evidenceCoverage)}%` : "—")],
    [t(locale, "colFit"), ...activeWorkspaces.map(({ deal }) => t(locale,
      deal.fundFit === "pass" ? "fitPass" : deal.fundFit === "fail" ? "fitFail" : deal.fundFit === "out_of_scope" ? "fitOutOfScope" : "fitUnknown"))],
    [zh ? "红旗 / 口径差异" : "Flags / conflicts", ...activeWorkspaces.map((ws) => `${ws.deal.redFlags.length} / ${ws.conflicts.length}`)],
    [t(locale, "colVerdict"), ...activeWorkspaces.map(({ deal }) => {
      if (isOfflineScreen(deal.model) && deal.suggestedResult === "check_only") return zh ? "本地规则 · 仅核对" : "Local checks only";
      return t(locale, deal.suggestedResult === "proceed" ? "verdictProceed"
        : deal.suggestedResult === "watch_requires_review" ? "verdictReview"
        : deal.suggestedResult === "watch" ? "verdictWatch"
        : deal.suggestedResult === "reject" ? "verdictReject"
        : deal.suggestedResult === "check_only" ? "verdictCheckOnly" : "verdictNone");
    })],
  ];

  // Overlaid Radar geometry
  const cx = 170;
  const cy = 148;
  const maxR = 98;
  const angleOf = (i: number) => (Math.PI * 2 * i) / DIMENSION_ORDER.length - Math.PI / 2;
  const pt = (i: number, ratio: number): [number, number] => [
    cx + Math.cos(angleOf(i)) * maxR * ratio,
    cy + Math.sin(angleOf(i)) * maxR * ratio,
  ];

  const baseCriteria = [...new Map(runs.flatMap((run) => run?.criteria ?? []).map((item) => [item.criterionKey, item])).values()];
  const criteriaTitle = zh ? `${baseCriteria.length} 项评分依据对比` : `${baseCriteria.length}-criterion matrix`;

  function toggleHidden(dealId: string) {
    if (!hiddenDealIds.includes(dealId) && visibleWorkspaces.length === 1) return;
    const nextHidden = hiddenDealIds.includes(dealId)
      ? hiddenDealIds.filter((id) => id !== dealId)
      : [...hiddenDealIds, dealId];
    setHiddenDealIds(nextHidden);
    persistState({ insights, hiddenDealIds: nextHidden, focusDimensions });
  }

  function removeInsight(idx: number) {
    const nextInsights = insights.filter((_, i) => i !== idx);
    setInsights(nextInsights);
    persistState({ insights: nextInsights, hiddenDealIds, focusDimensions });
  }

  function clearFocus() {
    setFocusDimensions([]);
    persistState({ insights, hiddenDealIds, focusDimensions: [] });
  }

  async function handleCopilotApplied(res: CopilotApplyResponse) {
    let nextInsights = insights;
    let nextHidden = hiddenDealIds;
    let nextFocus = focusDimensions;

    if (res.compareInsights !== undefined) {
      nextInsights = res.compareInsights;
      setInsights(nextInsights);
    }
    if (res.chartView?.hiddenDealIds !== undefined) {
      nextHidden = res.chartView.hiddenDealIds;
      setHiddenDealIds(nextHidden);
    }
    if (res.chartView?.focusDimensions !== undefined) {
      nextFocus = res.chartView.focusDimensions;
      setFocusDimensions(nextFocus);
    }
    persistState({ insights: nextInsights, hiddenDealIds: nextHidden, focusDimensions: nextFocus });

    if (res.refreshDealIds.length > 0) {
      await loadWorkspaces();
    }
  }

  function exportCompareReport() {
    const svgHtml = radarRef.current ? radarRef.current.outerHTML : "";
    const names = activeWorkspaces.map((ws) => ws.deal.companyName).join(zh ? "、" : " vs ");
    const title = htmlText(zh ? `ProofDeck 项目对比（${names}）` : `ProofDeck comparison (${names})`);
    const now = new Date().toLocaleString();

    const insightHtml = insights.length && allVisible
      ? `<section class="card"><h2>${locale === "zh" ? "项目对比备注" : "Comparison notes"}</h2><ul>${insights
          .map((item) => `<li>${htmlText(item)}</li>`)
          .join("")}</ul></section>`
      : "";


    const critRows = baseCriteria.map((base) => {
      const cells = runs.map((r) => {
        const c = r?.criteria.find((x) => x.criterionKey === base.criterionKey);
        if (!c || c.rawScore === null) return "<td>—</td>";
        const isOverride = c.rationale.startsWith("[GP 人工覆写");
        return `<td><strong>${c.rawScore}/4</strong>${isOverride ? ' <span class="badge">人工覆写</span>' : ""}</td>`;
      });
      const focused = focusDimensions.includes(base.dimensionKey);
      return `<tr class="${focused ? "focused" : ""}"><td>${htmlText(dimensionLabel(base.dimensionKey, locale))}</td><td><strong>${htmlText(criterionLabel(base.label, zh))}</strong></td>${cells.join("")}</tr>`;
    });

    const html = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; color: #0E1726; margin: 32px auto; max-width: 980px; line-height: 1.5; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .meta { color: #5F687B; font-size: 12px; margin-bottom: 20px; }
  .grid { display: grid; grid-template-columns: 360px 1fr; gap: 20px; align-items: start; margin-bottom: 20px; }
  .card { border: 1px solid #E2E6EC; border-radius: 12px; padding: 16px 18px; margin-bottom: 16px; background: #fff; }
  .card h2 { font-size: 14px; margin: 0 0 12px; color: #2F394B; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 8px 10px; border-bottom: 1px solid #eaecf0; text-align: left; }
  th { background: #F6F8FA; font-weight: 600; color: #4A5468; }
  tr.focused td { background: #EEF2F9; }
  .badge { font-size: 10px; background: #FBF1E1; color: #94590B; padding: 1px 5px; border-radius: 4px; font-weight: 600; }
  ul { margin: 0; padding-left: 18px; }
  li { margin-bottom: 6px; }
  @media print { body { margin: 12px; } }
</style>
</head>
<body>
  <h1>${title}</h1>
  <div class="meta">ProofDeck · ${now}</div>
  ${insightHtml}
  <div class="${hasRadar ? "grid" : ""}">
    ${hasRadar ? `<div class="card"><h2>${zh ? "八维度评分对比" : "Eight-dimension radar"}</h2>${svgHtml}<div class="meta">${radarNote}</div></div>` : ""}
    <div class="card">
      <h2>${locale === "zh" ? "核心决策指标对比" : "Core Metrics"}</h2>
      <table>
        <thead><tr><th>${locale === "zh" ? "指标" : "Metric"}</th>${activeWorkspaces.map((w) => `<th>${htmlText(w.deal.companyName)}</th>`).join("")}</tr></thead>
        <tbody>${kpiRows.map((row) => `<tr>${row.map((cell, i) => (i === 0 ? `<td>${htmlText(cell)}</td>` : `<td><strong>${htmlText(cell)}</strong></td>`)).join("")}</tr>`).join("")}</tbody>
      </table>
    </div>
  </div>
  ${baseCriteria.length > 0 ? `<div class="card">
    <h2>${criteriaTitle}</h2>
    <table>
      <thead><tr><th>${locale === "zh" ? "维度" : "Dimension"}</th><th>${locale === "zh" ? "评分项" : "Criterion"}</th>${activeWorkspaces.map((w) => `<th>${htmlText(w.deal.companyName)}</th>`).join("")}</tr></thead>
      <tbody>${critRows.join("")}</tbody>
    </table>
  </div>` : ""}
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vc-compare-brief-${Date.now()}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return (
    <div className={`workspace ${copilotOpen ? "with-copilot" : ""}`}>
      <div className="ws-topbar">
        <button type="button" className="btn-secondary" onClick={onBack}>
          <ArrowLeft size={14} />
          {locale === "zh" ? "返回项目库" : "Back to Deals"}
        </button>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn-secondary" disabled={!visibleWorkspaces.length} onClick={exportCompareReport}>
            <Download size={14} />
            {locale === "zh" ? "导出早会汇报" : "Export Brief"}
          </button>
          <button
            type="button"
            className={copilotOpen ? "btn-secondary" : "btn-primary"}
            onClick={() => setCopilotOpen((v) => !v)}
          >
            <Sparkles size={14} />
            {locale === "zh" ? (copilotOpen ? "收起对比助手" : "对比助手") : copilotOpen ? "Close Copilot" : "Copilot"}
          </button>
        </div>
      </div>

      <header className="page-head">
        <div>
          <h1 className="page-title">
            {locale === "zh"
              ? `多项目对比 (${activeWorkspaces.length}/${workspaces.length} 家)`
              : `Side-by-Side Comparison (${activeWorkspaces.length}/${workspaces.length} Deals)`}
          </h1>
          {focusDimensions.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12, color: "#14306B" }}>
              <span>
                {locale === "zh" ? "聚焦高亮维度：" : "Focused dimensions: "}
                <strong>{focusDimensions.map((d) => dimensionLabel(d, locale)).join(" · ")}</strong>
              </span>
              <button type="button" className="btn-link" onClick={clearFocus} style={{ fontSize: 12 }}>
                {locale === "zh" ? "清除" : "Clear"}
              </button>
            </div>
          )}
        </div>
        <div className="viz-legend" style={{ flexWrap: "wrap" }}>
          {visibleWorkspaces.length === 0 && <span>{zh ? "全部项目已隐藏，请选择要显示的项目。" : "All deals hidden. Select deals to show."}</span>}
          {workspaces.map((ws, idx) => {
            const isHidden = hiddenDealIds.includes(ws.deal.id);
            const color = SERIES_COLORS[idx % SERIES_COLORS.length]!.stroke;
            return (
              <button
                key={ws.deal.id}
                type="button"
                onClick={() => toggleHidden(ws.deal.id)}
                className={`legend-toggle ${isHidden ? "is-hidden" : ""}`}
                disabled={!isHidden && visibleWorkspaces.length === 1}
                title={zh ? "显示或隐藏该项目" : "Toggle deal visibility"}
              >
                <i style={{ background: isHidden ? "#C9D0DA" : color }} />
                <span>{ws.deal.companyName}</span>
                {isHidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
            );
          })}
        </div>
      </header>

      {/* Partner Meeting Insights Card (synced with Copilot & Export) */}
      {activeWorkspaces.length > 0 && insights.length > 0 && (
        <section className="panel compare-insights-card">
          <div className="panel-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={14} style={{ color: "#14306B" }} />
              {locale === "zh" ? "项目对比备注" : "Comparison notes"}
            </h2>
          </div>
          {!allVisible && (
            <p className="muted-copy">{zh ? "部分项目已隐藏。对比备注可能涉及隐藏项目，本次导出将略过备注。" : "Comparison notes are omitted from the export while any deals are hidden."}</p>
          )}
          <ul className="compare-insights-list">
            {insights.map((text, idx) => (
              <li key={`${idx}-${text.slice(0, 12)}`}>
                <span>{text}</span>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => removeInsight(idx)}
                  aria-label="Remove insight"
                >
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {activeWorkspaces.length > 0 && <div className={hasRadar ? "compare-top-grid" : undefined}>
        {/* Overlaid Multi-Company Radar */}
        {hasRadar && <section className="panel">
          <div className="panel-head">
            <h2>{zh ? "八维度评分对比" : "Eight-dimension radar"}</h2>
          </div>
          <svg
            ref={radarRef}
            viewBox="0 0 340 296"
            style={{ width: "100%", maxWidth: 360, margin: "0 auto", display: "block" }}
          >
            {[0.25, 0.5, 0.75, 1].map((ring) => (
              <polygon
                key={ring}
                points={DIMENSION_ORDER.map((_, i) => pt(i, ring).join(",")).join(" ")}
                fill="none"
                stroke="#E2E6EC"
                strokeWidth="1"
              />
            ))}
            {DIMENSION_ORDER.map((key, i) => {
              const [x2, y2] = pt(i, 1);
              const [lx, ly] = pt(i, 1.22);
              const focused = focusDimensions.includes(key);
              return (
                <g key={key}>
                  <line
                    x1={cx}
                    y1={cy}
                    x2={x2}
                    y2={y2}
                    stroke={focused ? "#14306B" : "#E2E6EC"}
                    strokeWidth={focused ? "2" : "1"}
                  />
                  <text
                    x={lx}
                    y={ly + 3.5}
                    textAnchor="middle"
                    fontSize={focused ? "12" : "11"}
                    fontWeight={focused ? "700" : "500"}
                    fill={focused ? "#14306B" : "#2F394B"}
                  >
                    {dimensionLabel(key, locale)}
                  </text>
                </g>
              );
            })}
            {radarWorkspaces.map(({ deal, run }) => {
              const origIdx = workspaces.findIndex((w) => w.deal.id === deal.id);
              const color = SERIES_COLORS[origIdx % SERIES_COLORS.length]!;
              const points = DIMENSION_ORDER.map((dimKey, i) => {
                const items = (run?.criteria ?? []).filter((c) => c.dimensionKey === dimKey && c.rawScore !== null);
                const avg = items.length ? items.reduce((s, c) => s + (c.rawScore ?? 0), 0) / items.length : 0;
                return pt(i, avg / 4).join(",");
              }).join(" ");
              return (
                <polygon
                  key={deal.id}
                  points={points}
                  fill={color.fill}
                  stroke={color.stroke}
                  strokeWidth="2"
                ><title>{deal.companyName}</title></polygon>
              );
            })}
          </svg>
          <p className="muted-copy">{radarNote}</p>
        </section>}

        {/* Core KPI Comparison Table */}
        <section className="panel">
          <div className="panel-head">
            <h2>{locale === "zh" ? "核心决策指标对比" : "Core Metrics"}</h2>
          </div>
          <div className="table-wrap" style={{ marginTop: 0 }}>
            <table className="triage-table">
              <thead>
                <tr>
                  <th>{locale === "zh" ? "指标" : "Metric"}</th>
                  {activeWorkspaces.map((ws) => {
                    const origIdx = workspaces.findIndex((w) => w.deal.id === ws.deal.id);
                    return (
                      <th key={ws.deal.id}>
                        <button
                          type="button"
                          className="th-sort"
                          style={{ color: SERIES_COLORS[origIdx % SERIES_COLORS.length]!.stroke, fontWeight: 600 }}
                          onClick={() => onOpenDeal(ws.deal.id)}
                        >
                          {ws.deal.companyName}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {kpiRows.map(([name, ...values]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    {values.map((value, i) => (
                      <td key={activeWorkspaces[i]?.deal.id} className="tabular">{value}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>}

      {baseCriteria.length > 0 && <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2>{criteriaTitle}</h2>
        </div>
        <div className="table-wrap" style={{ marginTop: 0 }}>
          <table className="triage-table">
            <thead>
              <tr>
                <th>{locale === "zh" ? "维度" : "Dimension"}</th>
                <th>{locale === "zh" ? "评分项" : "Criterion"}</th>
                {activeWorkspaces.map((ws) => {
                  const origIdx = workspaces.findIndex((w) => w.deal.id === ws.deal.id);
                  return (
                    <th key={ws.deal.id} style={{ color: SERIES_COLORS[origIdx % SERIES_COLORS.length]!.stroke }}>
                      {ws.deal.companyName}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {baseCriteria.map((base) => {
                const cells = runs.map((r) => r?.criteria.find((c) => c.criterionKey === base.criterionKey) ?? null);
                const maxScore = Math.max(...cells.map((c) => c?.rawScore ?? -1));
                const focused = focusDimensions.includes(base.dimensionKey);
                return (
                  <tr key={base.criterionKey} className={focused ? "is-focused-row" : ""}>
                    <td style={{ color: focused ? "#14306B" : "var(--ink-muted)", fontSize: 12, fontWeight: focused ? 600 : 400 }}>
                      {dimensionLabel(base.dimensionKey, locale)}
                    </td>
                    <td><strong>{criterionLabel(base.label, zh)}</strong></td>
                    {cells.map((cell, idx) => {
                      const sc = cell?.rawScore ?? null;
                      const isOverride = Boolean(cell?.rationale.startsWith("[GP 人工覆写"));
                      return (
                        <td key={`${base.criterionKey}-${idx}`} className="tabular" title={cell ? rationaleLabel(cell.rationale, zh) : undefined}>
                          {sc === null ? (
                            <span style={{ color: "var(--ink-muted)" }}>—</span>
                          ) : (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                              <span
                                className={`score-tag ${sc === maxScore && sc >= 3 ? "is-strong" : sc <= 1 ? "is-weak" : ""}`}
                              >
                                {sc}/4
                              </span>
                              {isOverride && (
                                <span className="override-pill">{locale === "zh" ? "人工覆写" : "Override"}</span>
                              )}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>}

      <CopilotDrawer
        open={copilotOpen}
        locale={locale}
        dealIds={workspaces.map((w) => w.deal.id)}
        companyNames={workspaces.map((w) => w.deal.companyName)}
        currentInsights={insights}
        hiddenDealIds={hiddenDealIds}
        focusDimensions={focusDimensions}
        onClose={() => setCopilotOpen(false)}
        onApplied={handleCopilotApplied}
      />
    </div>
  );
}
