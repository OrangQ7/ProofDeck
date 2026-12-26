import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DashboardDeal } from "../api";
import type { Locale } from "../i18n";
import { estimateTextWidth, layoutScatterLabels, nearbyGroups } from "../scatter-labels";

interface PipelineChartsProps {
  locale: Locale;
  deals: DashboardDeal[];
  onSelectDeal: (deal: DashboardDeal) => void;
}

function dotColor(deal: DashboardDeal): string {
  if (!deal.suggestedResult || deal.suggestedResult === "check_only" || deal.fundFit === "out_of_scope") return "#9aa3b0";
  if (deal.suggestedResult === "reject") return "#ba493e";
  if (deal.suggestedResult === "proceed") return "#174bd6";
  if (deal.suggestedResult === "watch_requires_review") return "#174bd6";
  return "#ba7513";
}

const LABEL_FONT = 12;
const CAPTION_FONT = 11.5;
const CHART_H = 222;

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
  const [pinnedSector, setPinnedSector] = useState<string|null>(null);
  const [sectorHover, setSectorHover] = useState<string|null>(null);
  const sectorOf = (d:DashboardDeal) => d.sector || (zh ? "未分类" : "Other");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ ids: string[]; x: number; y: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<SVGGElement | null>(null);
  const [W, setW] = useState(520);
  const [fontFamily, setFontFamily] = useState("sans-serif");
  const scored = deals.filter((d) => d.screeningScore != null && d.evidenceCoverage != null);
  const hovered = scored.find((d) => d.id === hoveredId) ?? null;

  // Lay out in real pixels so labels keep their size and are re-placed when the panel narrows.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setFontFamily(getComputedStyle(el).fontFamily || "sans-serif");
    const update = () => setW(Math.max(210, Math.round(el.clientWidth)));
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
  const padL = 32;
  const padR = 25;
  const padT = 15;
  const padB = 35;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (cov: number) => padL + (Math.max(0, Math.min(100, cov)) / 100) * plotW;
  const yOf = (score: number) => padT + (1 - Math.max(0, Math.min(100, score)) / 100) * plotH;
  const R = 5;

  const captions = useMemo(() => {
    const m = textMeasurer(fontFamily, CAPTION_FONT, 600);
    const mk = (text: string, x: number, y: number, anchor: "start" | "end") => {
      const w = m(text);
      return { text, x, y, anchor, box: { x: anchor === "end" ? x - w : x, y: y - CAPTION_FONT, w, h: CAPTION_FONT + 3 } };
    };
    return {
      proceed: mk(zh ? "优先复核" : "Priority review", xOf(98), yOf(92), "end"),
      need: mk(zh ? "高分待补证" : "Need Evidence", xOf(3), yOf(92), "start"),
      reject: mk(zh ? "低分高覆盖" : "Low score · high coverage", xOf(98), yOf(5), "end"),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [W, fontFamily, zh]);

  const shortName = (deal: DashboardDeal) => deal.companyName.split(" ")[0]!.slice(0, 10);
  const pts = useMemo(() => scored.map((d) => ({ id: d.id, x: xOf(d.evidenceCoverage ?? 0), y: yOf(d.screeningScore ?? 0), r: R, label: shortName(d) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scored.map((d) => `${d.id}:${d.evidenceCoverage}:${d.screeningScore}:${d.companyName}`).join("|"), W]);
  // A caption is optional. Never paint it over a real point at the edge of its zone.
  const visibleCaptions = useMemo(() => Object.entries(captions).filter(([key,caption]) => {
    const {x,y,w,h} = caption.box;
    if (w > plotW * (key==="need" ? 0.58 : 0.33)) return false;
    return !pts.some(pt => pt.x+pt.r+3>x && pt.x-pt.r-3<x+w && pt.y+pt.r+3>y && pt.y-pt.r-3<y+h);
  }),[pts,captions,plotW]);
  useEffect(() => { setPicker(null); setHoveredId(null); setSectorHover(null); setPinnedSector(null); },[deals]);
  useEffect(() => { setPicker(null); },[W]);
  const labels = useMemo(() => new Map(layoutScatterLabels(pts, {
    bounds: { x: padL + 1, y: 0, w: W - padL - 1, h: H - padB },
    measure: textMeasurer(fontFamily, LABEL_FONT),
    fontSize: LABEL_FONT, gap: 6,
    reserved: visibleCaptions.map(([,caption])=>caption.box),
  }).map((l) => [l.id, l])), [pts, fontFamily, visibleCaptions, W]);
  const groups = useMemo(() => nearbyGroups(pts), [pts]);
  const ptOf = new Map(pts.map((p) => [p.id, p]));
  const dealOf = new Map(scored.map((d) => [d.id, d]));
  const describe = (d: DashboardDeal) => `${d.companyName} · ${d.screeningScore?.toFixed(1)} / ${Math.round(d.evidenceCoverage ?? 0)}%`;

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
  const activeSector = hovered ? sectorOf(hovered) : sectorHover ?? pinnedSector;
  const subdued = (deal: DashboardDeal) => hovered ? hovered.id !== deal.id : !!activeSector && sectorOf(deal) !== activeSector;
  const nearby = hovered ? (groups.get(hovered.id)?.length ?? 1) - 1 : 0;
  const activePt = hovered ? ptOf.get(hovered.id) : undefined;

  // Sector averages
  const sectorMap = new Map<string, { sum: number; count: number }>();
  for (const deal of deals) {
    if (deal.screeningScore==null) continue;
    const sector = sectorOf(deal);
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
    <section className="viz-grid ink-chart" aria-label={locale === "zh" ? "项目评分与赛道分析" : "Pipeline analytics"}>
      {/* Quadrant Scatter Plot */}
      <div className="viz-panel pd-quadrant">
        {!scored.length && <div className="pd-blank-plot">{zh?"暂无可比较的初筛分":"No comparable scores yet"}</div>}
        <div className="viz-head">
          <h3>{zh?"初筛分与引用覆盖率":"Score vs. coverage"}</h3>
          <div className="viz-legend">
            <span><i style={{ background: "#174bd6" }} />{zh?"推进 / 复核":"Priority"}</span>
            <span><i style={{ background: "#ba7513" }} />{zh?"观察":"Watch"}</span>
            <span><i style={{ background: "#ba493e" }} />{zh?"放弃":"Reject"}</span>
            {scored.some(d=>!d.suggestedResult||d.suggestedResult==="check_only"||d.fundFit==="out_of_scope")&&
              <span><i style={{background:"#9aa3b0"}}/>{zh?"未评分":"Unscored"}</span>}
          </div>
        </div>
        <div ref={wrapRef} style={{ position: "relative" }}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="quadrant-svg" role="group" aria-label={zh ? "评分 × 覆盖率散点图，可用 Tab 逐个聚焦项目" : "Score vs coverage scatter; Tab through deals"}>
          {/* Quadrant subtle highlight for top-right Proceed zone */}
          <rect
            x={xOf(65)}
            y={yOf(100)}
            width={xOf(100) - xOf(65)}
            height={yOf(70) - yOf(100)}
            fill="#eaf1ff"
            opacity="0.7"
          />
          {/* Grid lines */}
          {[0, 25, 55, 70, 100].map((v) => (
            <g key={`y-${v}`}>
              <line x1={padL} y1={yOf(v)} x2={W - padR} y2={yOf(v)} stroke={v===0?"#c9d1da":"#e9edf3"} strokeWidth="1" />
              <text x={padL - 8} y={yOf(v) + 3.5} textAnchor="end" fontSize="11.5" fill={v===70?"#174bd6":v===55?"#aa4f44":"#5d6470"}>{v}</text>
            </g>
          ))}
          {[0, 25, 50, 65, 100].map((v) => (
            <g key={`x-${v}`}>
              <line x1={xOf(v)} y1={padT} x2={xOf(v)} y2={H - padB} stroke={v===0?"#c9d1da":"#e0e5ed"} strokeWidth="1" strokeDasharray={v===0 ? undefined : "1 5"} />
              <text x={xOf(v)} y={H - padB + 14} textAnchor="middle" fontSize="11.5" fill={v===65 ? "#174bd6" : "#5d6470"}>{v}%</text>
            </g>
          ))}
          {/* Threshold dashed lines: Coverage 65%, Score 70 & 55 */}
          <line x1={xOf(65)} y1={padT} x2={xOf(65)} y2={H - padB} stroke="#9aa3b0" strokeDasharray="3 3" strokeWidth="1" />
          <line x1={padL} y1={yOf(70)} x2={W - padR} y2={yOf(70)} stroke="#174bd6" strokeDasharray="3 4" strokeWidth="1" opacity="0.35" />
          <line x1={padL} y1={yOf(55)} x2={W - padR} y2={yOf(55)} stroke="#ba493e" strokeDasharray="3 4" strokeWidth="1" opacity="0.35" />

          {/* Quadrant labels */}
          {visibleCaptions.map(([key,c])=><text key={key} x={c.x} y={c.y} textAnchor={c.anchor}
            fontSize={CAPTION_FONT} fill={key==="proceed"?"#174bd6":key==="reject"?"#904245":"#526589"}>{c.text}</text>)}

          {/* Axis titles */}
          <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" fontSize="11.5" fill="#4A5468">
            {zh ? "引用覆盖率" : "Evidence coverage"}
          </text>

          {hovered && activePt && !picker && <path d={`M ${padL} ${activePt.y} H ${activePt.x} V ${H - padB}`}
            fill="none" stroke={dotColor(hovered)} strokeWidth={1} strokeDasharray="4 3" opacity=".7" pointerEvents="none"/>}
          {/* Labels first, so dots stay on top. Dots never move; only labels are placed around them. */}
          <g aria-hidden="true" pointerEvents="none">
            {scored.map((deal) => {
              const l = labels.get(deal.id);
              if (!l?.visible) return null;
              const dim = subdued(deal);
              const pt = ptOf.get(deal.id)!;
              const leader = l.leader || (l.box && Math.abs(pt.y-l.box.y-l.box.h/2)>10 ? {
                x1:pt.x, y1:pt.y,
                x2:Math.max(l.box.x,Math.min(pt.x,l.box.x+l.box.w)),
                y2:Math.max(l.box.y,Math.min(pt.y,l.box.y+l.box.h))
              } : null);
              return (
                <g key={`l-${deal.id}`} opacity={dim ? 0.34 : 1} data-label-for={deal.id} style={{cursor:"pointer",pointerEvents:"auto"}}
                  onMouseEnter={()=>setHoveredId(deal.id)} onMouseLeave={()=>setHoveredId(null)}
                  onClick={()=>onSelectDeal(deal)}>
                  {l.box && <rect x={l.box.x} y={l.box.y} width={l.box.w} height={l.box.h} fill="transparent"/>}
                  {leader ? <line x1={leader.x1} y1={leader.y1} x2={leader.x2} y2={leader.y2} stroke="#7B8497" strokeWidth="1" pointerEvents="none"/> : null}
                  <text x={l.textX} y={l.textY} fontSize={LABEL_FONT} fontWeight={hoveredId === deal.id ? 600 : 500} fill={hoveredId === deal.id ? dotColor(deal) : "#192331"}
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
            const radius = near ? 3.25 : R;
            return (
              <g
                key={deal.id}
                data-point-for={deal.id}
                style={{ cursor: "pointer", outline: "none" }}
                tabIndex={0}
                role="button"
                aria-haspopup={near ? "dialog" : undefined} aria-expanded={near ? !!picker?.ids.includes(deal.id) : undefined}
                aria-label={`${describe(deal)}${near ? (zh ? `；附近还有 ${near} 个项目，按回车选择` : `; ${near} more nearby, press Enter to choose`) : ""}`}
                onMouseEnter={() => setHoveredId(deal.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => setHoveredId(deal.id)}
                onBlur={() => setHoveredId(null)}
                onClick={(e) => activate(deal, e.currentTarget)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(deal, e.currentTarget); } }}
              >
                <circle cx={p.x} cy={p.y} r={near ? 5 : 10} fill="transparent" stroke="none" />
                {isHovered ? <circle cx={p.x} cy={p.y} r={near ? 5 : R + 4} fill="none" stroke={color} strokeWidth="1.5" opacity="0.6" /> : null}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={radius}
                  fill={deal.fundFit === "fail" ? "#ffffff" : color}
                  stroke={deal.fundFit==="fail" ? color : "#fff"}
                  strokeWidth={deal.fundFit === "fail" ? 2 : 1}
                  opacity={subdued(deal) ? 0.38 : 1}
                />
              </g>
            );
          })}
        </svg>

        {/* Full names on hover / focus, including every project sitting on the same spot. */}
        {hovered && activePt && !picker ? (
          <div role="tooltip" className="ink-detail" style={{
            left: Math.min(W - Math.min(W-12,215), Math.max(0,activePt.x - 106)),
            width: Math.min(W-12,215),
            ...(activePt.y < H/2 ? {top:activePt.y + 33} : {bottom:H-activePt.y + 30})}}>
            <b>{hovered.companyName}</b>
            <div>{zh?"初筛":"Score"} <strong>{hovered.screeningScore?.toFixed(1)}</strong>
            <span>{zh?"引用覆盖":"Coverage"} <strong>{hovered.evidenceCoverage}%</strong></span></div>
            {nearby>0 && <small>{zh?`附近共 ${nearby+1} 个项目，点选查看`:`Choose from ${nearby+1} nearby deals`}</small>}
          </div>
        ) : null}

        {/* Dots too close to click apart: list them all. */}
        {picker ? (
          <div ref={pickerRef} role="dialog" onBlur={e=>{ if (!e.currentTarget.contains(e.relatedTarget as Node|null)) setPicker(null); }} aria-label={zh ? "选择附近的项目" : "Choose a nearby deal"}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); closePicker(); } }}
            style={{
              position: "absolute", left: W < 280 ? W/2 : Math.min(Math.max(picker.x, 135), W - 135), top: Math.min(100, picker.y + R + 6), transform: "translateX(-50%)",
              background: "#fff", border: "1px solid var(--border-strong, #C9D0DA)", borderRadius: 8, boxShadow: "0 8px 24px rgba(16,24,40,.14)", padding: 6, zIndex: 3, width: Math.min(260,W-4), maxHeight:210,overflowY:"auto",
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
      </div>

      <section className="viz-panel pd-sectors">
        <div className="viz-head">
          <h3>{zh?"赛道平均分":"Sector averages"}</h3>
          <span>{zh?"满分 100":"Out of 100"}</span>
        </div>
        <div className="pd-sector-list">
          {sectors.map((sec,index)=><button type="button" className="pd-sector" key={sec.name}
              onMouseEnter={()=>setSectorHover(sec.name)} onMouseLeave={()=>setSectorHover(null)}
              onFocus={()=>setSectorHover(sec.name)} onBlur={()=>setSectorHover(null)}
              onClick={()=>{setPinnedSector(prev=>prev===sec.name?null:sec.name);setSectorHover(null)}}
              onKeyDown={e=>{if(e.key==="Escape"){setSectorHover(null);setPinnedSector(null)}}}
              aria-pressed={pinnedSector===sec.name}
              data-active={activeSector===sec.name}
              title={zh?`在图中突出显示${sec.name}`:`Highlight ${sec.name} on the scatter plot`}>
            <span className="ink-rank" aria-hidden="true">{String(index+1).padStart(2,"0")}</span>
            <span className="pd-sector-label">
              <span title={sec.name}>{sec.name}</span>
              <small>{zh?sec.count+" 家":sec.count+(sec.count===1?" deal":" deals")}</small>
              <strong>{sec.avg.toFixed(1)}</strong>
            </span>
            <span className="ink-track"><span style={{width:Math.min(100,Math.max(0,sec.avg))+"%"}}/></span>
          </button>)}
          {!sectors.length&&<span>{zh?"尚无可用评分":"No scores available"}</span>}
        </div>
        <p>{zh?"按初筛原始分统计，不含离线核对。":"Raw scores only. Local checks excluded."}</p>
      </section>
    </section>
  );
}
