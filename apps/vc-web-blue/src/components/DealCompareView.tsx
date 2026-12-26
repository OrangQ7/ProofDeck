import { ArrowLeft, Download, Eye, EyeOff, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { computeRankingScore, vcApi, type CompanyWorkspace, type CopilotApplyResponse } from "../api";
import { isLocalResult } from "../pipeline";
import { scopeWorkspace } from "../stage-scope";
import { fitText, verdictText, type Locale } from "../i18n";
import { CopilotDrawer } from "./CopilotDrawer";
import { dimensionLabel } from "./DimensionRadar";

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
  { stroke: "#1251ce", fill: "rgba(18, 81, 206, 0.09)" },
  { stroke: "#16745d", fill: "rgba(22, 116, 93, 0.09)" },
  { stroke: "#99600f", fill: "rgba(153, 96, 15, 0.09)" },
  { stroke: "#983755", fill: "rgba(152, 55, 85, 0.09)" },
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
  const [hiddenSelection, setHiddenDealIds] = useState<string[]>([]);
  // A previous session may have hidden every company. Restore the chart and its legend together.
  const hiddenDealIds = dealIds.every(id => hiddenSelection.includes(id)) ? [] : hiddenSelection;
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

  const loadWorkspaces = useCallback(async (signal?: AbortSignal) => {
    const list = await Promise.all(dealIds.map((id) => vcApi.companyWorkspace(id)));
    if (signal?.aborted) return;
    setWorkspaces(list.map(scopeWorkspace));
  }, [dealIds]);

  useEffect(() => {
    const controller = new AbortController();
    void loadWorkspaces(controller.signal);
    return () => controller.abort();
  }, [loadWorkspaces]);

  if (!workspaces) {
    return <div className="empty-state">{locale === "zh" ? "正在加载多公司对比数据…" : "Loading comparison…"}</div>;
  }

  const visibleWorkspaces = workspaces.filter((ws) => !hiddenDealIds.includes(ws.deal.id));
  const activeWorkspaces = visibleWorkspaces.length ? visibleWorkspaces : workspaces;
  const resultLabel = (ws: CompanyWorkspace) => isLocalResult(ws.deal) && ws.deal.fundFit==="fail"
      ? (locale==="zh"?"不符合基金条件":"Outside mandate") : isLocalResult(ws.deal)
    ? (locale==="zh"?"离线核对 · 未评级":"Local checks · Unrated") : verdictText(locale,ws.deal.suggestedResult);
  const runs = activeWorkspaces.map((ws) => isLocalResult(ws.deal) ? null : ws.runs.find((r) => r.id === ws.deal.latestRunId) ?? ws.runs[0] ?? null);

  // Overlaid Radar geometry
  const cx = 170;
  const cy = 148;
  const maxR = 98;
  const angleOf = (i: number) => (Math.PI * 2 * i) / DIMENSION_ORDER.length - Math.PI / 2;
  const pt = (i: number, ratio: number): [number, number] => [
    cx + Math.cos(angleOf(i)) * maxR * ratio,
    cy + Math.sin(angleOf(i)) * maxR * ratio,
  ];

  const baseCriteria = runs.find(Boolean)?.criteria ?? [];
  const rankText = ({ deal }: CompanyWorkspace) => deal.screeningScore == null ? "—" : computeRankingScore(deal).toFixed(1);

  function toggleHidden(dealId: string) {
    if (activeWorkspaces.length === 1 && !hiddenDealIds.includes(dealId)) return;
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
    const title = locale === "zh"
      ? `ProofDeck 项目对比 (${activeWorkspaces.map((w) => w.deal.companyName.split(" ")[0]).join(" vs ")})`
      : `ProofDeck Comparison Brief (${activeWorkspaces.map((w) => w.deal.companyName.split(" ")[0]).join(" vs ")})`;
    const now = new Date().toLocaleString();

    const insightHtml = insights.length
      ? `<section class="card"><h2>${locale === "zh" ? "合伙人早会洞察与结论" : "Partner Insights & Verdict"}</h2><ul>${insights
          .map((item) => `<li>${item.replace(/</g, "&lt;")}</li>`)
          .join("")}</ul></section>`
      : "";

    const kpiRows = [
      [locale === "zh" ? "排序分" : "Rank Score", ...activeWorkspaces.map(rankText)],
      [locale === "zh" ? "加权原始分" : "Raw Score", ...activeWorkspaces.map((ws) => ws.deal.screeningScore?.toFixed(1) ?? "—")],
      [locale === "zh" ? "引用覆盖率" : "Coverage", ...activeWorkspaces.map((ws) => ws.deal.evidenceCoverage != null ? `${Math.round(ws.deal.evidenceCoverage)}%` : "—")],
      [locale === "zh" ? "红旗 / 冲突" : "Flags / Conflicts", ...activeWorkspaces.map((ws) => `${ws.deal.redFlags.length} / ${ws.conflicts.length}`)],
      [locale === "zh" ? "系统建议" : "Verdict", ...activeWorkspaces.map((ws) => resultLabel(ws))],
    ];

    const critRows = baseCriteria.map((base) => {
      const cells = runs.map((r) => {
        const c = r?.criteria.find((x) => x.criterionKey === base.criterionKey);
        if (!c || c.rawScore === null) return "<td>—</td>";
        const isOverride = c.rationale.startsWith("[GP 人工覆写");
        return `<td><strong>${c.rawScore}/4</strong>${isOverride ? ' <span class="badge">人工覆写</span>' : ""}</td>`;
      });
      const focused = focusDimensions.includes(base.dimensionKey);
      return `<tr class="${focused ? "focused" : ""}"><td>${dimensionLabel(base.dimensionKey, locale)}</td><td><strong>${base.label}</strong></td>${cells.join("")}</tr>`;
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
  <div class="meta">Generated by ProofDeck Screening Copilot · ${now}</div>
  ${insightHtml}
  <div class="grid">
    <div class="card"><h2>${locale === "zh" ? "八维评分对比" : "Screening by dimension"}</h2>${svgHtml}</div>
    <div class="card">
      <h2>${locale === "zh" ? "核心指标" : "Core Metrics"}</h2>
      <table>
        <thead><tr><th>${locale === "zh" ? "指标" : "Metric"}</th>${activeWorkspaces.map((w) => `<th>${w.deal.companyName.split(" ")[0]}</th>`).join("")}</tr></thead>
        <tbody>${kpiRows.map((row) => `<tr>${row.map((cell, i) => (i === 0 ? `<td>${cell}</td>` : `<td><strong>${cell}</strong></td>`)).join("")}</tr>`).join("")}</tbody>
      </table>
    </div>
  </div>
  <div class="card">
    <h2>${locale === "zh" ? "评分明细" : "Screening criteria"}</h2>
    <table>
      <thead><tr><th>${locale === "zh" ? "维度" : "Dimension"}</th><th>${locale === "zh" ? "评分项" : "Criterion"}</th>${activeWorkspaces.map((w) => `<th>${w.deal.companyName.split(" ")[0]}</th>`).join("")}</tr></thead>
      <tbody>${critRows.join("")}</tbody>
    </table>
  </div>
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
    <div className={`workspace pd-comparison ${copilotOpen ? "with-copilot" : ""}`}>
      <div className="ws-topbar">
        <button type="button" className="btn-secondary" onClick={onBack}>
          <ArrowLeft size={14} />
          {locale === "zh" ? "返回项目库" : "Back to Deals"}
        </button>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn-secondary" onClick={exportCompareReport}>
            <Download size={14} />
            {locale === "zh" ? "导出早会汇报" : "Export Brief"}
          </button>
          <button
            type="button"
            className={copilotOpen ? "btn-secondary" : "btn-primary"}
            onClick={() => setCopilotOpen((v) => !v)}
          >
            <Sparkles size={14} />
            {locale === "zh" ? (copilotOpen ? "收起对话副驾驶" : "AI 对比副驾驶") : copilotOpen ? "Close Copilot" : "AI Copilot"}
          </button>
        </div>
      </div>

      <header className="page-head">
        <div>
          <h1 className="page-title">
            {locale === "zh" ? "项目对比" : "Deal comparison"}
            <span className="pd-visible-count">
              {locale === "zh"
                ? `显示 ${activeWorkspaces.length} / ${workspaces.length} 家`
                : `${activeWorkspaces.length} of ${workspaces.length} visible`}
            </span>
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
          {workspaces.map((ws, idx) => {
            const isHidden = hiddenDealIds.includes(ws.deal.id);
            const isLast = !isHidden && activeWorkspaces.length === 1;
            const color = SERIES_COLORS[idx % SERIES_COLORS.length]!.stroke;
            return (
              <button
                key={ws.deal.id}
                type="button"
                onClick={() => toggleHidden(ws.deal.id)}
                className={`legend-toggle ${isHidden ? "is-hidden" : ""}`}
                aria-pressed={!isHidden}
                disabled={isLast}
                title={isLast ? (locale === "zh" ? "至少保留一家项目" : "Keep at least one deal visible")
                  : ws.deal.companyName + (isHidden ? (locale === "zh" ? " · 显示" : " · Show") : (locale === "zh" ? " · 隐藏" : " · Hide"))}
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
      {insights.length > 0 && (
        <section className="panel compare-insights-card">
          <div className="panel-head">
            <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={14} style={{ color: "#14306B" }} />
              {locale === "zh" ? "合伙人早会洞察与结论（同步写入导出汇报）" : "Partner Insights & Verdict (Synced to Export)"}
            </h2>
          </div>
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

      {activeWorkspaces.some(ws=>isLocalResult(ws.deal)) && <p className="pd-compare-note">
        {locale==="zh"?"离线项目可比较引用覆盖和冲突，未参与投资评分及雷达图。":"Local checks count toward coverage and conflicts only. Unrated deals are excluded from the radar chart."}
      </p>}
      <div className="compare-top-grid">
        {/* Overlaid Multi-Company Radar */}
        <section className="panel">
          <div className="panel-head">
            <h2>{locale === "zh" ? "八维评分对比" : "Screening by dimension"}</h2>
          </div>
          <svg
            role="img"
            aria-label={locale === "zh" ? "八项初筛维度对比" : "Comparison across eight screening dimensions"}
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
            {activeWorkspaces.map((ws, i) => {
              const origIdx = workspaces.findIndex((w) => w.deal.id === ws.deal.id);
              const run = runs[i];
              if (!run) return null;
              const color = SERIES_COLORS[origIdx % SERIES_COLORS.length]!;
              const points = DIMENSION_ORDER.map((dimKey, i) => {
                const items = (run?.criteria ?? []).filter((c) => c.dimensionKey === dimKey && c.rawScore !== null);
                const avg = items.length ? items.reduce((s, c) => s + (c.rawScore ?? 0), 0) / items.length : 0;
                return pt(i, Math.max(0.06, avg / 4)).join(",");
              }).join(" ");
              return (
                <polygon
                  key={ws.deal.id}
                  points={points}
                  fill={color.fill}
                  stroke={color.stroke}
                  strokeWidth="2"
                />
              );
            })}
          </svg>
        </section>

        {/* Core KPI Comparison Table */}
        <section className="panel">
          <div className="panel-head">
            <h2>{locale === "zh" ? "核心指标" : "Core Metrics"}</h2>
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
                          {ws.deal.companyName.split(" ")[0]}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{locale === "zh" ? "排序分" : "Rank score"}</td>
                  {activeWorkspaces.map((ws) => (
                    <td key={ws.deal.id} className="tabular"><strong>{rankText(ws)}</strong></td>
                  ))}
                </tr>
                <tr>
                  <td>{locale === "zh" ? "原始分" : "Raw score"}</td>
                  {activeWorkspaces.map((ws) => (
                    <td key={ws.deal.id} className="tabular">{ws.deal.screeningScore?.toFixed(1) ?? "—"}</td>
                  ))}
                </tr>
                <tr>
                  <td>{locale === "zh" ? "引用覆盖率" : "Coverage"}</td>
                  {activeWorkspaces.map((ws) => (
                    <td key={ws.deal.id} className="tabular">{ws.deal.evidenceCoverage != null ? `${Math.round(ws.deal.evidenceCoverage)}%` : "—"}</td>
                  ))}
                </tr>
                <tr>
                  <td>{locale === "zh" ? "基金匹配" : "Fund fit"}</td>
                  {activeWorkspaces.map((ws) => (
                    <td key={ws.deal.id}>{fitText(locale, ws.deal.fundFit)}</td>
                  ))}
                </tr>
                <tr>
                  <td>{locale === "zh" ? "红旗 / 冲突" : "Flags / Conflicts"}</td>
                  {activeWorkspaces.map((ws) => (
                    <td key={ws.deal.id} className="tabular">{ws.deal.redFlags.length} / {ws.conflicts.length}</td>
                  ))}
                </tr>
                <tr>
                  <td>{locale === "zh" ? "系统建议" : "Verdict"}</td>
                  {activeWorkspaces.map((ws) => (
                    <td key={ws.deal.id}><strong>{resultLabel(ws)}</strong></td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {baseCriteria.length > 0 && <section className="panel pd-compare-breakdown">
        <div className="panel-head">
          <h2>{locale === "zh" ? "评分明细" : "Screening criteria"}</h2>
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
                      {ws.deal.companyName.split(" ")[0]}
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
                    <td><strong>{base.label}</strong></td>
                    {cells.map((cell, idx) => {
                      const sc = cell?.rawScore ?? null;
                      const isOverride = Boolean(cell?.rationale.startsWith("[GP 人工覆写"));
                      return (
                        <td key={`${base.criterionKey}-${idx}`} className="tabular" title={cell?.rationale}>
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
