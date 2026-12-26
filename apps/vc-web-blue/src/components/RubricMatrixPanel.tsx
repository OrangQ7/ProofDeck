import { ArrowUpRight, ChevronLeft, ChevronRight, FileText, Check } from "lucide-react";
import { useMemo, useState } from "react";

import type { EvidenceItem, WorkspaceCriterion, WorkspaceRun } from "../api";
import type { Locale } from "../i18n";
import { criterionLabel, dimensionLabel, rationaleLabel, sourceLabel } from "../text";

const DIM_KEYS = [
  "team",
  "problem",
  "market",
  "product",
  "traction",
  "business_gtm",
  "competition_moat",
  "financing_deal",
] as const;

type MatrixFilter = "all" | "strong" | "low" | "mid" | "unknown";

interface RubricMatrixPanelProps {
  locale: Locale;
  run: WorkspaceRun;
  evidenceMap: Map<string, EvidenceItem>;
  onOpenEvidence: (id: string) => void;
  runText?:string;
  onRunScreening?: () => void;
  busy?: boolean;
}

function dedupeCitations(
  ids: string[],
  evidenceMap: Map<string, EvidenceItem>,
  zh: boolean,
): Array<{ id: string; label: string; count: number; quote: string }> {
  const groups = new Map<string, { id: string; label: string; count: number; quote: string }>();
  for (const id of ids) {
    const ev = evidenceMap.get(id);
    if (!ev) continue;
    const label = sourceLabel(ev.materialTitle, ev.locationValue, zh);
    const existing = groups.get(label);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(label, { id, label, count: 1, quote: ev.quotedText ?? "" });
    }
  }
  return Array.from(groups.values());
}

export function RubricMatrixPanel({
  locale,
  run,
  evidenceMap,
  onOpenEvidence,
  onRunScreening, runText,
  busy = false,
}: RubricMatrixPanelProps) {
  const zh = locale === "zh";
  const [filter, setFilter] = useState<MatrixFilter>("all");

  const stats = useMemo(() => {
    const total = run.criteria.length;
    const scored = run.criteria.filter((c) => c.rawScore !== null);
    const strong = scored.filter((c) => (c.rawScore ?? 0) >= 3);
    const mid = scored.filter((c) => c.rawScore === 2);
    const low = scored.filter((c) => (c.rawScore ?? 0) <= 1);
    const unknown = run.criteria.filter((c) => c.rawScore === null);
    const verified = scored.filter((c) => c.verified);
    const isOffline =
      Boolean(run.model?.startsWith("local-")) ||
      run.criteria.some((c) => /^Offline heuristic/i.test(c.rationale ?? ""));
    return { total, scored: scored.length, strong: strong.length, mid: mid.length, low: low.length, unknown: unknown.length, verified: verified.length, isOffline };
  }, [run]);

  const dimGroups = useMemo(() => {
    return Array.from(new Set<string>([...DIM_KEYS,...run.criteria.map(c=>c.dimensionKey)])).map((dimKey) => {
      const allInDim = run.criteria.filter((c) => c.dimensionKey === dimKey);
      const scoredInDim = allInDim.filter((c) => c.rawScore !== null);
      const avg =
        scoredInDim.length > 0
          ? scoredInDim.reduce((s, c) => s + (c.rawScore ?? 0), 0) / scoredInDim.length
          : null;
      const weightPct = allInDim.reduce((s, c) => s + (c.weightBps ?? 0), 0) / 100;
      const visible = allInDim.filter((c) => {
        if (filter === "strong") return c.rawScore !== null && c.rawScore >= 3;
        if (filter === "mid") return c.rawScore === 2;
        if (filter === "low") return c.rawScore !== null && c.rawScore <= 1;
        if (filter === "unknown") return c.rawScore === null;
        return true;
      });
      return { dimKey, label: dimensionLabel(dimKey, zh), avg, weightPct, totalInDim: allInDim.length, scoredCount: scoredInDim.length, visible };
    }).filter((g) => g.visible.length > 0);
  }, [run, filter, zh]);

  const [picked,setPicked]=useState<string>();
  const items=dimGroups.flatMap(g=>g.visible);
  const current=items.find(c=>c.criterionKey===picked)??items[0];
  const index=items.indexOf(current);
  const sourceNotes=(item: WorkspaceCriterion)=>{
    const cites=dedupeCitations(item.evidenceIds,evidenceMap,zh);
    const text=rationaleLabel(item.rationale,zh);
    return <article className="basis-proof" key={item.criterionKey}>
      <div className="basis-direction">
        <span>{dimensionLabel(item.dimensionKey,zh)}</span>
        <div>
          <button className="basis-prev" type="button" disabled={index<=0} onClick={()=>move(-1)} aria-label={zh?"上一项":"Previous criterion"}><ChevronLeft size={16}/></button>
          <span>{index+1} / {items.length}</span>
          <button className="basis-next" type="button" disabled={index>=items.length-1} onClick={()=>move(1)} aria-label={zh?"下一项":"Next criterion"}><ChevronRight size={16}/></button>
        </div>
      </div>
      <h3>{criterionLabel(item.label,zh)}</h3>
      <div className="basis-info">
        <strong>{item.rawScore===null?(zh?"待补充":"Missing"):item.rawScore+" / 4"}</strong>
        <span>{zh?"权重 ":"Weight "}{(item.weightBps??0)/100}%</span>
        {item.confidence!=null&&!stats.isOffline&&<span>{zh?"置信度 ":"Confidence "}{Math.round(item.confidence*100)}%</span>}
        {item.rawScore!==null&&<span>{item.verified?(zh?"已核实":"Verified"):(zh?"待核实":"Unverified")}</span>}
      </div>
      {text&&<p className="basis-reason">{text}</p>}
      {cites.length>0?<section>
        <h4>{zh?"评分原文":"Source excerpts"} <span>{cites.length}</span></h4>
        {cites.map(c=><button key={c.id} type="button" className="basis-source" onClick={()=>onOpenEvidence(c.id)}>
          <span><FileText size={15}/>{c.label}{c.count>1?" ×"+c.count:""}<ArrowUpRight size={15}/></span>
          {c.quote&&<q>{c.quote}</q>}
        </button>)}
      </section>:<p className="basis-unlinked">{zh?"本项暂无关联原文。":"No source excerpts are linked to this criterion."}</p>}
    </article>
  };
  function move(by:number){
    const next=items[index+by];
    if(!next)return;
    setPicked(next.criterionKey);
    requestAnimationFrame(()=>{
      const row=document.querySelector<HTMLElement>('.basis-row[aria-pressed="true"]');
      if(row && (row.getBoundingClientRect().top<64||row.getBoundingClientRect().bottom>innerHeight||matchMedia("(max-width:860px)").matches))
        row.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"instant":"smooth"});
    });
  }
  return <div className="finance-paper basis-sheet">
    <header className="finance-head">
      <h2>{zh?"初筛依据":"Screening basis"}</h2>
      <div className="basis-summary">
        <span>{zh?"已评分 ":"Scored "}<b>{stats.scored} / {stats.total}</b></span>
        <span>{zh?"已核实 ":"Verified "}<b>{stats.verified}</b></span>
        {stats.isOffline&&onRunScreening&&<button type="button" className="btn-secondary" disabled={busy} onClick={onRunScreening}>{runText??(zh?"重新初筛":"Run screening")}</button>}
      </div>
    </header>
    {stats.isOffline&&<p className="basis-offline">{zh?"离线核对只衡量证据类型与核实程度，分数不代表商业质量。":"Offline scores measure evidence coverage and verification only."}</p>}
    <div className="basis-body">
      <section>
        <div className="basis-filters" role="group" aria-label={zh?"按分数筛选":"Filter by score"}>
          {([
            ["all",zh?"全部":"All",stats.total],
            ["low",zh?"低分":"Low",stats.low],
            ["mid",zh?"中性":"Neutral",stats.mid],
            ["strong",zh?(stats.isOffline?"强证据":"高分"):"High",stats.strong],
            ["unknown",zh?"缺材料":"Missing",stats.unknown],
          ] as const).map(([key,label,count])=><button type="button" key={key} aria-pressed={filter===key}
            data-filter={key} onClick={()=>{setFilter(key);setPicked(undefined)}}>{label} <span>{count}</span></button>)}
        </div>
        {dimGroups.length===0&&<div className="basis-none">
          <p>{zh?"当前分组没有评分项。":"No criteria in this group."}</p>
          <button type="button" className="btn-secondary" onClick={()=>setFilter("all")}>{zh?"显示全部":"Show all"}</button>
        </div>}
        {dimGroups.map(g=><section key={g.dimKey} className="basis-group">
          <h4>{g.label} <span>{zh?"权重 ":"Weight "}{g.weightPct}%</span>
            <small>{g.avg==null?(zh?"暂无评分":"Unscored"):(zh?"均分 ":"Avg. ")+g.avg.toFixed(1)+" / 4"}</small>
          </h4>
          {g.visible.map(item=><div key={item.criterionKey}>
            <button type="button" className="basis-row" aria-pressed={item===current} onClick={(ev)=>{
              setPicked(item.criterionKey);
              if(matchMedia("(max-width:860px)").matches){
                const target=ev.currentTarget;
                requestAnimationFrame(()=>target.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"instant":"smooth"}));
              }
            }}>
              <span>{criterionLabel(item.label,zh)}</span>
              {item.verified&&<Check size={14} aria-label={zh?"已核实":"Verified"}/>}
              <span className="basis-score" data-missing={item.rawScore===null}>
                <i aria-hidden="true">{[1,2,3,4].map(k=><em key={k} data-filled={item.rawScore!=null&&k<=item.rawScore}/>)}</i>
                <b>{item.rawScore===null?(zh?"缺材料":"Missing"):item.rawScore+" / 4"}</b>
              </span>
              <ChevronRight size={15}/>
            </button>
            {item===current&&<div className="basis-inline">{sourceNotes(item)}</div>}
          </div>)}
        </section>)}
      </section>
      {current&&<aside className="basis-side">{sourceNotes(current)}</aside>}
    </div>
  </div>
}
