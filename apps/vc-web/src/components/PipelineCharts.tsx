import { roundLabels } from "../round-labels";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DashboardDeal } from "../api";
import { pendingOrCheckOnly } from "../brief-priorities";
import type { Locale } from "../i18n";
import { estimateTextWidth, layoutScatterLabels, nearbyGroups } from "../scatter-labels";

interface PipelineChartsProps {
  locale: Locale;
  deals: DashboardDeal[];
  onSelectDeal: (deal: DashboardDeal) => void;
}

function dotColor(deal: DashboardDeal): string {
  if (deal.suggestedResult === "check_only" || deal.fundFit === "out_of_scope") return "#8C95A6";
  if (deal.fundFit === "fail" || deal.suggestedResult === "reject") return "#B4322F";
  if (deal.suggestedResult === "proceed") return "#1F7A5A";
  if (deal.suggestedResult === "watch_requires_review") return "#14306B";
  return "#A8670E";
}

const LABEL_FONT = 11;
const CAPTION_FONT = 10;
const CHART_H = 256;

let measureCtx: CanvasRenderingContext2D | null | undefined;
function textMeasurer(fontFamily: string, fontSize: number, weight = 500) {
  if (measureCtx === undefined) measureCtx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
  return (text: string) => {
    if (!measureCtx) return estimateTextWidth(text, fontSize);
    measureCtx.font = `${weight} ${fontSize}px ${fontFamily}`;
    return measureCtx.measureText(text).width;
  };
}

export function PipelineCharts({ locale, deals, onSelectDeal }: PipelineChartsProps) {
  const zh = locale === "zh";
  const [preferredChart, setChart] = useState<"quadrant" | "coverage" | null>(() => {
    try {
      const choice = localStorage.getItem("proofdeck.pipeline.chart");
      return choice === "coverage" || choice === "quadrant" ? choice : null;
    } catch { return null; }
  });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ ids: string[]; x: number; y: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<SVGGElement | null>(null);
  const [W, setW] = useState(520);
  const [fontFamily, setFontFamily] = useState("sans-serif");
  const scored = deals.filter((d) => d.screeningScore != null && d.evidenceCoverage != null &&
    Number.isFinite(d.screeningScore) && Number.isFinite(d.evidenceCoverage) && d.suggestedResult !== "check_only");
  const chart = preferredChart ?? (scored.length ? "quadrant" : "coverage");
  function chooseChart(next: "quadrant" | "coverage") {
    setHoveredId(null);
    setPicker(null);
    setChart(next);
    try { localStorage.setItem("proofdeck.pipeline.chart", next); } catch { /* The view remains usable in private mode. */ }
  }
  const hovered = scored.find((d) => d.id === hoveredId) ?? null;

  // Lay out in real pixels so labels keep their size and are re-placed when the panel narrows.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setFontFamily(getComputedStyle(el).fontFamily || "sans-serif");
    const update = () => setW(Math.max(260, Math.round(el.clientWidth)));
    update();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener("resize", update);
    return () => { ro?.disconnect(); window.removeEventListener("resize", update); };
  }, []);

  useEffect(() => {
    if (!picker) return;
    pickerRef.current?.querySelector("button")?.focus();
    const close = (e: MouseEvent) => { if (!pickerRef.current?.contains(e.target as Node)) setPicker(null); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [picker]);

  const H = CHART_H;
  const padL = 42;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (cov: number) => padL + (Math.max(0, Math.min(100, cov)) / 100) * plotW;
  const yOf = (score: number) => padT + (1 - Math.max(0, Math.min(100, score)) / 100) * plotH;
  const R = 6;

  const captions = useMemo(() => {
    const m = textMeasurer(fontFamily, CAPTION_FONT, 600);
    const mk = (text: string, x: number, y: number, anchor: "start" | "end") => {
      const w = m(text);
      return { text, x, y, anchor, box: { x: anchor === "end" ? x - w : x, y: y - CAPTION_FONT, w, h: CAPTION_FONT + 3 } };
    };
    return {
      proceed: mk(zh ? "高分高覆盖" : "High score & coverage", xOf(98), yOf(94), "end"),
      need: mk(zh ? "高分低覆盖" : "High score, low coverage", xOf(3), yOf(94), "start"),
      reject: mk(zh ? "低分高覆盖" : "Low score, high coverage", xOf(98), yOf(6), "end"),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [W, fontFamily, zh]);

  const labelsByDeal = useMemo(() => roundLabels(deals, zh), [deals, zh]);
  const shortName = (deal: DashboardDeal) => {
    const suffix = labelsByDeal.get(deal.id);
    const name = deal.companyName.split(" ")[0]!.slice(0, 10);
    return suffix ? name + " · " + suffix.replace(/^Series /, "") : name;
  };
  const displayName = (d: DashboardDeal) => [d.companyName, labelsByDeal.get(d.id)].filter(Boolean).join(" · ");
  const pts = useMemo(() => scored.map((d) => ({ id: d.id, x: xOf(d.evidenceCoverage ?? 0), y: yOf(d.screeningScore ?? 0), r: R, label: shortName(d) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scored.map((d) => `${d.id}:${d.evidenceCoverage}:${d.screeningScore}:${d.companyName}`).join("|"), labelsByDeal, W]);
  const labels = useMemo(() => new Map(layoutScatterLabels(pts, {
    bounds: { x: padL + 1, y: 0, w: W - padL - 1, h: H - padB },
    measure: textMeasurer(fontFamily, LABEL_FONT),
    fontSize: LABEL_FONT,
    reserved: [captions.proceed.box, captions.need.box, captions.reject.box],
  }).map((l) => [l.id, l])), [pts, fontFamily, captions, W]);
  const groups = useMemo(() => nearbyGroups(pts), [pts]);
  const ptOf = new Map(pts.map((p) => [p.id, p]));
  const dealOf = new Map(scored.map((d) => [d.id, d]));
  const describe = (d: DashboardDeal) => `${displayName(d)} · ${d.screeningScore?.toFixed(1)} / ${Math.round(d.evidenceCoverage ?? 0)}%`;

  const activate = (deal: DashboardDeal, el: SVGGElement) => {
    const group = groups.get(deal.id) ?? [deal.id];
    if (group.length > 1) {
      const p = ptOf.get(deal.id)!;
      returnFocusRef.current = el;
      setPicker({ ids: group, x: p.x, y: p.y });
    } else {
      onSelectDeal(deal);
    }
  };
  const closePicker = () => { setPicker(null); returnFocusRef.current?.focus(); };
  const active = hovered ? (groups.get(hovered.id) ?? [hovered.id]).map((id) => dealOf.get(id)!).filter(Boolean) : [];
  const activePt = hovered ? ptOf.get(hovered.id) : undefined;

  // Verdict distribution
  const total = Math.max(1, deals.length);
  const segments = [
    { key: "proceed", label: locale === "zh" ? "推进 / 复核" : "Proceed / Review", count: deals.filter((d) => d.suggestedResult === "proceed" || d.suggestedResult === "watch_requires_review").length, color: "#14306B" },
    { key: "watch", label: locale === "zh" ? "观察" : "Watch", count: deals.filter((d) => d.suggestedResult === "watch").length, color: "#A8670E" },
    { key: "reject", label: locale === "zh" ? "不匹配 / 拒绝" : "Mismatch / reject", count: deals.filter((d) => d.suggestedResult === "reject").length, color: "#B4322F" },
    { key: "pending", label: locale === "zh" ? "待初筛 / 仅核对" : "Pending / check only", count: deals.filter(pendingOrCheckOnly).length, color: "#C9D0DA" },
  ];

  // Sector averages
  const sectorMap = new Map<string, { sum: number; count: number }>();
  for (const deal of scored) {
    const sector = deal.sector || (locale === "zh" ? "未分类" : "Other");
    const entry = sectorMap.get(sector) ?? { sum: 0, count: 0 };
    entry.sum += deal.screeningScore ?? 0;
    entry.count += 1;
    sectorMap.set(sector, entry);
  }
  const sectors = [...sectorMap.entries()]
    .map(([name, val]) => ({ name, avg: Math.round((val.sum / val.count) * 10) / 10, count: val.count }))
    .sort((a, b) => b.avg - a.avg)
    .slice(0, 5);

  return (
    <section className="viz-grid" aria-label={locale === "zh" ? "漏斗可视化分析" : "Pipeline analytics"}>
      {/* Quadrant Scatter Plot */}
      <div className="viz-panel">
        <div className="pipeline-chart-switch" role="group" aria-label={zh ? "项目图表" : "Project chart"}>
          <button type="button" aria-pressed={chart === "quadrant"} onClick={() => chooseChart("quadrant")}>{zh ? "决策象限" : "Quadrant"}</button>
          <button type="button" aria-pressed={chart === "coverage"} onClick={() => chooseChart("coverage")}>{zh ? "材料覆盖" : "Coverage"}</button>
        </div>
        <div ref={wrapRef} style={{ position: "relative" }}>
        {chart === "coverage" ? (
          <>
            <div className="viz-head"><div>
              <h3>{zh ? "项目材料覆盖率" : "Evidence coverage by project"}</h3>
              <span>{zh ? "点击项目查看原文与数据。覆盖率按有引用的初筛项权重计算，横线表示未计算。" : "Select a project. Coverage reflects weighted criteria with citations. A dash means not assessed."}</span>
            </div></div>
            <div className="project-coverage-list">
              {[...deals].sort((a, b) => (b.evidenceCoverage ?? -1) - (a.evidenceCoverage ?? -1)).map(d =>
                <button type="button" key={d.id} className="project-bar" onClick={() => onSelectDeal(d)}>
                  <strong title={displayName(d)}>{d.companyName}
                    {labelsByDeal.has(d.id) && <small className="round-caption">{labelsByDeal.get(d.id)}</small>}
                  </strong>
                  <span className="project-track"><i style={{width: Math.max(0, Math.min(100, d.evidenceCoverage ?? 0)) + "%"}} /></span>
                  <b>{d.evidenceCoverage == null ? "—" : Math.round(d.evidenceCoverage) + "%"}</b>
                  <span aria-hidden>↗</span>
                </button>)}
            </div>
          </>
        ) : <>
        <div className="viz-head">
          <div>
            <h3>{zh ? "评分 × 覆盖率决策象限" : "Score vs. Coverage Quadrant"}</h3>
            <span style={{ display: "block", minHeight: 18 }}>{hovered ? describe(hovered)
              : (zh ? `评分和覆盖率齐全的项目共 ${scored.length} 个项目` : `${scored.length} deals with both score and coverage`)}</span>
          </div>
          <div className="viz-legend" style={{flexWrap:"wrap", gap:8}}>
            <span><i style={{ background: "#1F7A5A" }} />{zh ? "推进" : "Proceed"}</span>
            <span><i style={{ background: "#14306B" }} />{zh ? "复核" : "Review"}</span>
            <span><i style={{ background: "#A8670E" }} />{zh ? "观察" : "Watch"}</span>
            <span><i style={{ background: "#B4322F" }} />{zh ? "拒绝" : "Reject"}</span>
          </div>
        </div>
        <div style={{position:"relative"}}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="quadrant-svg" role="group" aria-label={zh ? "评分 × 覆盖率散点图，可用 Tab 逐个聚焦项目" : "Score vs coverage scatter; Tab through deals"}>
          {/* Quadrant subtle highlight for top-right Proceed zone */}
          <rect
            x={xOf(65)}
            y={yOf(100)}
            width={xOf(100) - xOf(65)}
            height={yOf(70) - yOf(100)}
            fill="#EEF2F9"
            opacity="0.7"
          />
          {/* Grid lines */}
          {[0, 25, 50, 75, 100].map((v) => (
            <g key={`y-${v}`}>
              <line x1={padL} y1={yOf(v)} x2={W - padR} y2={yOf(v)} stroke="#E8EBF0" strokeWidth="1" />
              <text x={padL - 8} y={yOf(v) + 3.5} textAnchor="end" fontSize="10" fill="#5F687B">{v}</text>
            </g>
          ))}
          {[0, 25, 50, 75, 100].map((v) => (
            <g key={`x-${v}`}>
              <line x1={xOf(v)} y1={padT} x2={xOf(v)} y2={H - padB} stroke="#E8EBF0" strokeWidth="1" />
              <text x={xOf(v)} y={H - padB + 14} textAnchor="middle" fontSize="10" fill="#5F687B">{v}%</text>
            </g>
          ))}
          {/* Threshold dashed lines: Coverage 65%, Score 70 & 55 */}
          <line x1={xOf(65)} y1={padT} x2={xOf(65)} y2={H - padB} stroke="#8C95A6" strokeDasharray="3 3" strokeWidth="1" />
          <line x1={padL} y1={yOf(70)} x2={W - padR} y2={yOf(70)} stroke="#14306B" strokeDasharray="3 3" strokeWidth="1" opacity="0.5" />
          <line x1={padL} y1={yOf(55)} x2={W - padR} y2={yOf(55)} stroke="#B4322F" strokeDasharray="3 3" strokeWidth="1" opacity="0.45" />

          {/* Quadrant labels */}
          <text x={captions.proceed.x} y={captions.proceed.y} textAnchor="end" fontSize={CAPTION_FONT} fontWeight="600" fill="#14306B">{captions.proceed.text}</text>
          <text x={captions.need.x} y={captions.need.y} textAnchor="start" fontSize={CAPTION_FONT} fill="#5F687B">{captions.need.text}</text>
          <text x={captions.reject.x} y={captions.reject.y} textAnchor="end" fontSize={CAPTION_FONT} fill="#8E2522" opacity="0.75">{captions.reject.text}</text>

          {/* Axis titles */}
          <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" fontSize="10.5" fill="#4A5468">
            {zh ? "资料覆盖率 (%)" : "Evidence Coverage (%)"}
          </text>

          {/* Labels first, so dots stay on top. Dots never move; only labels are placed around them. */}
          <g aria-hidden="true" pointerEvents="none">
            {scored.map((deal) => {
              const l = labels.get(deal.id);
              if (!l?.visible) return null;
              const dim = hoveredId && !(groups.get(hoveredId) ?? []).includes(deal.id);
              return (
                <g key={`l-${deal.id}`} opacity={dim ? 0.35 : 0.95} data-label-for={deal.id}>
                  {l.leader ? <line x1={l.leader.x1} y1={l.leader.y1} x2={l.leader.x2} y2={l.leader.y2} stroke="#7B8497" strokeWidth="1" /> : null}
                  <text x={l.textX} y={l.textY} fontSize={LABEL_FONT} fontWeight={hoveredId === deal.id ? 600 : 500} fill="#0E1726"
                    stroke="#ffffff" strokeWidth="3" strokeLinejoin="round" paintOrder="stroke">{shortName(deal)}</text>
                </g>
              );
            })}
          </g>

          {/* Data points */}
          {scored.map((deal) => {
            const p = ptOf.get(deal.id)!;
            const isHovered = hoveredId === deal.id;
            const color = dotColor(deal);
            const group = groups.get(deal.id) ?? [deal.id];
            const near = group.length - 1;
            return (
              <g
                key={deal.id}
                data-point-for={deal.id}
                style={{ cursor: "pointer", outline: "none" }}
                tabIndex={0}
                role="button"
                aria-label={`${describe(deal)}${near ? (zh ? `；附近还有 ${near} 个项目，按回车选择` : `; ${near} more nearby, press Enter to choose`) : ""}`}
                onMouseEnter={() => setHoveredId(deal.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => setHoveredId(deal.id)}
                onBlur={() => setHoveredId(null)}
                onClick={(e) => activate(deal, e.currentTarget)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(deal, e.currentTarget); } }}
              >
                {isHovered ? <circle cx={p.x} cy={p.y} r={R + 4} fill="none" stroke={color} strokeWidth="1.5" opacity="0.6" /> : null}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={R}
                  fill={deal.fundFit === "fail" ? "#ffffff" : color}
                  stroke={color}
                  strokeWidth={deal.fundFit === "fail" ? 2.5 : 2}
                  opacity={hoveredId && !isHovered ? 0.55 : 0.95}
                />
              </g>
            );
          })}
          {scored.length === 0 && <g pointerEvents="none">
            <rect x={padL+4} width={plotW-8} y={yOf(50)-24} height={49} fill="#fff" opacity=".97" />
            <text x={padL + plotW/2} y={yOf(50)-6} fontSize="12" textAnchor="middle" fontWeight="600" fill="#223451">{zh ? "暂无可绘制的评分" : "No scores to chart"}</text>
            <text x={padL + plotW/2} y={yOf(50)+12} fontSize="11" textAnchor="middle" fill="#51627a">{zh ? "可切换到「材料覆盖」查看项目" : "Choose Coverage to view projects"}</text>
          </g>}
        </svg>

        {/* Full names on hover / focus, including every project sitting on the same spot. */}
        {hovered && activePt && !picker ? (
          <div role="tooltip" style={{
            position: "absolute", left: Math.min(Math.max(activePt.x, 90), W - 90), top: activePt.y - R - 6, transform: "translate(-50%, -100%)",
            background: "#0E1726", color: "#fff", fontSize: 12, lineHeight: 1.45, padding: "5px 8px", borderRadius: 6, pointerEvents: "none", whiteSpace: "nowrap", zIndex: 2,
          }}>
            {active.map((d) => <div key={d.id}>{describe(d)}</div>)}
            {active.length > 1 ? <div style={{ opacity: 0.75 }}>{zh ? "点击后选择要打开的项目" : "Click to choose which to open"}</div> : null}
          </div>
        ) : null}

        {/* Dots too close to click apart: list them all. */}
        {picker ? (
          <div ref={pickerRef} role="dialog" aria-label={zh ? "选择附近的项目" : "Choose a nearby deal"}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); closePicker(); } }}
            style={{
              position: "absolute", left: Math.min(Math.max(picker.x, 135), W - 135), top: picker.y + R + 6, transform: "translateX(-50%)",
              background: "#fff", border: "1px solid var(--border-strong, #C9D0DA)", borderRadius: 8, boxShadow: "0 8px 24px rgba(16,24,40,.14)", padding: 6, zIndex: 3, minWidth: 250, maxWidth: Math.max(250, W - 16),
            }}>
            <div style={{ fontSize: 11, color: "#5F687B", padding: "2px 6px 4px" }}>{zh ? `这里有 ${picker.ids.length} 个项目` : `${picker.ids.length} deals here`}</div>
            {picker.ids.map((id) => dealOf.get(id)).filter((d): d is DashboardDeal => Boolean(d)).map((d) => (
              <button key={d.id} type="button" onClick={() => { setPicker(null); onSelectDeal(d); }}
                style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left", border: 0, background: "transparent", padding: "6px 8px", borderRadius: 6, fontSize: 12.5 }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#F1F3F7"; }} onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}>
                <i style={{ width: 9, height: 9, borderRadius: 9, background: d.fundFit === "fail" ? "#fff" : dotColor(d), border: `2px solid ${dotColor(d)}`, flex: "none" }} />
                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{describe(d)}</span>
              </button>
            ))}
          </div>
        ) : null}
        </div>
        </>}
        </div>
      </div>

      {/* Funnel Distribution + Sector Avg */}
      <div className="viz-panel">
        <div className="viz-head">
          <div>
            <h3>{zh ? "初筛状态与赛道均分" : "Screening status & sector scores"}</h3>
            <span>{locale === "zh" ? `共 ${deals.length} 个项目` : `${deals.length} deals tracked`}</span>
          </div>
        </div>

        <div className="funnel-bar" role="img" aria-label="Verdict distribution">
          {segments.filter((s) => s.count > 0).map((seg) => (
            <div
              key={seg.key}
              className="funnel-seg"
              style={{ width: `${(seg.count / total) * 100}%`, background: seg.color }}
              title={`${seg.label}: ${seg.count}`}
            />
          ))}
        </div>

        <div className="funnel-legend">
          {segments.map((seg) => (
            <div key={seg.key} className="funnel-legend-item">
              <span><i style={{ background: seg.color }} />{seg.label}</span>
              <strong className="tabular">{seg.count}</strong>
            </div>
          ))}
        </div>

        <div className="sector-bars">
          <div className="sector-bars-title">{locale === "zh" ? "赛道平均分" : "Avg score by sector"}</div>
          {!sectors.length && <span className="muted-copy">{zh ? "暂无同时具备评分和覆盖率的项目" : "No projects with both scores and coverage yet"}</span>}
          {sectors.map((sec) => (
            <div key={sec.name} className="sector-row">
              <span className="sector-name">
                {sec.name}{" "}
                <small>
                  {sec.count === 1
                    ? (locale === "zh" ? "(1·单样本)" : "(1 · n=1)")
                    : `(${sec.count})`}
                </small>
              </span>
              <div className="sector-track">
                <div className="sector-fill" style={{ width: `${Math.min(100, sec.avg)}%` }} />
              </div>
              <span className="sector-val tabular">{sec.avg.toFixed(1)}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
