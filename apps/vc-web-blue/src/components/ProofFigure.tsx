import { useId, useState } from "react";
import { ArrowUpRight, Calculator, ChevronDown, FileSpreadsheet, FileText } from "lucide-react";
import type { EvidenceStory, StorySource } from "../evidence-story";
import { sourceLabel } from "../text";

/** The blue band encodes only the smaller magnitude. Stripes are an arithmetic
 * difference, never a verified allocation. The band widths share one scale. */
export function ProofBands({ ratio, reverse = false }: { ratio:number; reverse?:boolean }) {
  const id = "bands"+useId().replace(/[^a-z0-9]/gi,"");
  const t = 94*ratio, gap = 94-t;
  const shape = (start:number, end:number, h:number) =>
    `M 0 ${start} C 116 ${start}, 114 ${end}, 240 ${end} v ${h} C 114 ${end+h}, 116 ${start+h}, 0 ${start+h} Z`;
  return <svg className="proof-bands" viewBox="0 0 240 166" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse">
        <rect width="6" height="6" fill="#e9efff"/>
        <path d="M-1 1L1 -1M-1 7L7 -1M5 7L7 5" stroke="#789bf6" strokeWidth="1.35"/>
      </pattern>
    </defs>
    <g transform={reverse?"translate(240 0) scale(-1 1)":undefined}>
      <path className="band-main" d={shape(36,47-t/2,t)} fill="currentColor"/>
      <path className="band-delta" d={shape(36+t,166-gap,gap)} fill={`url(#${id})`}/>
      <path stroke="currentColor" strokeWidth="3" d={`M1.5 36v94 M238.5 ${47-t/2}v${t}`}/>
      <path stroke="#7295eb" strokeWidth="3" d={`M238.5 ${166-gap}v${gap}`}/>
    </g>
  </svg>;
}

export function ProofFigure({story,zh,openSource}:{story:EvidenceStory;zh:boolean;openSource:(item:StorySource)=>void}) {
  const { sources, gap } = story;
  const [calc,setCalc] = useState(false);
  const calcId = useId();
  const reverse = (sources[0]?.amount ?? 0)<(sources[1]?.amount ?? 0);
  const max = sources[reverse?1:0], min = sources[reverse?0:1];
  const canChart=gap && gap.ratio>0 && gap.ratio<1 && sources.length===2;
  const sourceValue=(x:StorySource, i:number)=>
    <button key={x.src.claimId} className={"proof-value proof-v"+i} type="button"
      onClick={()=>openSource(x)} title={zh?"点击查看原文":"Open source"}>
      <span>{x.label||x.file}<ArrowUpRight size={14}/></span>
      <b>{x.number}<small>{x.unit}</small></b>
    </button>;
  return <>
    <div className="proof-plot" data-size={Math.max(0,...sources.map(s=>s.number.length))>8?"wide":undefined} data-reverse={reverse} data-chart={!!canChart}>
      {sources.map(sourceValue)}
      {canChart && <ProofBands ratio={gap.ratio} reverse={reverse}/>}
      {gap && <button type="button" className="proof-delta" aria-controls={calcId} aria-expanded={calc} onClick={()=>setCalc(v=>!v)}>
        <span>{gap.label} <Calculator size={13}/></span><b>{gap.number}<small>{gap.unit}</small></b>
      </button>}
    </div>
    {gap && <div id={calcId} className="proof-math" hidden={!calc}>
      <b>{max.number} − {min.number} = {gap.number} {gap.unit}</b>
      <span>{zh?"按两份材料的数值相减，差额的构成仍需凭证核实。":"The gap is arithmetic. Its composition still needs supporting records."}</span>
    </div>}
  </>;
}

export function SourceLine({item,zh,expanded,onRead,onExpand,children}:{
  item:StorySource;zh:boolean;expanded:boolean;onRead:()=>void;onExpand:()=>void;children:React.ReactNode
}){
  const id=useId(), {src}=item;
  const sheet= /\.(xlsx?|csv|ods)$/i.test(src.materialTitle??"")||src.location?.startsWith("cell:");
  const label=sourceLabel(src.materialTitle??"—",src.location,zh);
  return <div className="proof-ref">
    <button type="button" className="quote-source" onClick={onRead} title={label}>
      {sheet?<FileSpreadsheet size={17}/>:<FileText size={17}/>}
      <b>{item.file}</b><span>{label}</span><ArrowUpRight size={14}/>
    </button>
    <button type="button" className="proof-excerpt" onClick={onExpand} aria-controls={id} aria-expanded={expanded}>
      {expanded?(zh?"收起":"Hide"):(zh?"摘录":"Quote")}<ChevronDown size={14}/>
    </button>
    <blockquote hidden={!expanded} id={id}>{children}</blockquote>
  </div>
}
