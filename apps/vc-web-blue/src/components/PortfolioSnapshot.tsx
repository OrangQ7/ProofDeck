import "../styles/overview-ink.css";
import type { Locale } from "../i18n";

type Segment = "priority" | "watch" | "reject" | "unscreened";
interface Props {
  locale: Locale;
  counts: Record<Segment | "all" | "openConflicts",number> & {avgCoverage: number | null};
  includesSamples: boolean;
  filter: Segment | "all";
  onFilter: (filter: Segment | "all") => void;
}

/** Keep these totals scoped to the full pipeline, even when the table is filtered. */
export function PortfolioSnapshot({locale,counts,includesSamples,filter,onFilter}:Props) {
  const zh=locale==="zh";
  const groups = [
    ["priority", zh?"推进 / 复核":"Proceed / review"],
    ["watch", zh?"观察":"Watch"],
    ["reject", zh?"放弃":"Reject"],
    ["unscreened", zh?"未评分":"Unscored"],
  ] as const;
  return <section className="pd-snapshot ink-summary" aria-label={zh?"项目初筛概览":"Screening overview"}>
    <div className="pd-sum-head">
      <div>
        <h3>{zh?"项目总数":"Total deals"}</h3>
        <div className="pd-sum-num">{counts.all.toLocaleString(zh?"zh-CN":"en-US")}</div>
      </div>
      {includesSamples&&<span>{zh?"含示例项目":"Includes samples"}</span>}
    </div>
    <dl className="pd-sum-pair">
      <div><dt>{zh?"平均引用覆盖":"Avg. coverage"}</dt>
      <dd>{counts.avgCoverage==null?"—":<>{counts.avgCoverage}<span>%</span></>}</dd></div>
      <div><dt>{zh?"待核实冲突":"Open conflicts"}</dt><dd>{counts.openConflicts}</dd></div>
    </dl>
    <div className="pd-mix">
      <div className="pd-mix-bar" aria-hidden="true">
        {groups.flatMap(([key])=>Array.from({ length: counts.all <= 32 ? counts[key] : Number(counts[key]>0) }, (_,i)=>
          <div key={key+i} data-slice={key} style={{flex:counts.all<=32?1:counts[key],opacity:filter==="all"||filter===key?1:.25}}/>))}
      </div>
      <div className="pd-mix-labels">
        {groups.map(([key,label])=><button key={key} type="button" data-slice={key}
          title={zh?"筛选下方项目表":"Filter the deal table"} aria-controls="deal-grid"
          aria-pressed={filter===key} onClick={()=>onFilter(filter===key?"all":key)}>
          <i aria-hidden="true"/><span>{label}</span><b>{counts[key]}</b>
        </button>)}
      </div>
    </div>
  </section>
}
