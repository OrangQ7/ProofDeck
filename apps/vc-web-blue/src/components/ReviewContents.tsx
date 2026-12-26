import { useId, useState } from "react";
import { ArrowDown, ArrowRight, Check, ChevronDown, Files, ListChecks, ShieldAlert, X } from "lucide-react";
import type { DdWorkflowDto, JudgmentSubjectDto } from "../api";
import { evidenceStory } from "../evidence-story";
import { metricLabel } from "../text";

type ContentsProps={data:DdWorkflowDto;zh:boolean;subjects:JudgmentSubjectDto[];active?:string;select:(key:string)=>void;locate:(id:string)=>void;check:()=>void};
export function ReviewContents({data,zh,subjects,active,select,locate,check}:ContentsProps) {
  const [showLists, setShowLists] = useState(false);
  const listsId = useId();
  const pending=data.requests.filter(r=>!["verified","not_applicable"].includes(r.status)).length;
  const open=subjects.filter(s=>s.open).length;
  return <aside className="proof-index" aria-label={zh?"核查目录":"Review index"}>
    <div className="proof-index-body">
      {!!subjects.length && <div className="proof-index-list">
        <h3>{zh?"核查事项":"Figures to check"}<span>{zh?open+" 项待核实":open+" open"}</span></h3>
        <div className="issue-options">
          {subjects.map(s=>{
            const story=evidenceStory(s,zh);
            return <button key={s.key} className="issue-choice" data-review-select={s.key} type="button" aria-pressed={s.key===active}
              onClick={()=>select(s.key)}>
              <span><b>{metricLabel(s.metricKey,zh)}</b><small data-required={subjects.filter(t=>t.metricKey===s.metricKey).length>1}>{s.periodLabel}</small>{!s.open&&<Check size={13} aria-label={zh?"已关闭":"Closed"}/>}</span>
              <span>{story.sources.slice(0,2).map((v,i)=><span key={v.src.claimId}>{i>0&&<i>/</i>}{v.number} {v.unit}</span>)}{story.sources.length>2&&"…"}</span>
              <ArrowRight className="choice-indicator" size={16}/>
            </button>
          })}
        </div>
      </div>}
      {subjects.length>0 && <button type="button" className="toggle-lists" aria-expanded={showLists} aria-controls={listsId} onClick={()=>setShowLists(s=>!s)}>
        <ListChecks size={16}/>{zh?"清单":"Lists"}<ChevronDown size={13}/>
      </button>}
      <nav id={listsId} aria-label={zh?"工作清单":"Work lists"} className="index-jumps">
        <button type="button" onClick={()=>locate("request-log")}><Files size={16}/><span>{zh?"补件清单":"Requests"}</span><b>{pending}</b><ArrowDown size={14}/></button>
        <button type="button" onClick={()=>locate("risk-log")}><ShieldAlert size={16}/><span>{zh?"风险登记":"Risk log"}</span><b>{data.risks.length}</b><ArrowDown size={14}/></button>
        <button type="button" onClick={check}><ListChecks size={16}/><span>{zh?"上会准备":"IC checklist"}</span><b>{data.icReadiness.completeCount}/{data.icReadiness.components.length}</b><ArrowRight size={14}/></button>
      </nav>
      {!!data.unregisteredConflicts?.length && <p className="proof-unlogged">{zh?data.unregisteredConflicts.length+" 项差异待登记，已计入上会限制。":data.unregisteredConflicts.length===1?"One discrepancy still needs to be logged before review.":data.unregisteredConflicts.length+" discrepancies still need to be logged before review."}</p>}
    </div>
  </aside>
}

export function ReviewChecklist({data,zh,dialog}:{data:DdWorkflowDto;zh:boolean;dialog:React.RefObject<HTMLDialogElement>}) {
  const {components,completeCount}=data.icReadiness;
  const labels={complete:zh?"已完成":"Complete",partial:zh?"待补充":"Partial",missing:zh?"待填写":"Missing"};
  return <dialog className="proof-checklist" aria-labelledby="checklist-title" ref={dialog} onClick={e=>{
    if(e.target!==dialog.current)return;
    const r=e.currentTarget.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.current?.close();
  }}>
    <header><h3 id="checklist-title">{zh?"上会准备":"IC checklist"} <span>{completeCount} / {components.length}</span></h3>
      <button type="button" aria-label={zh?"关闭清单":"Close checklist"} onClick={()=>dialog.current?.close()}><X size={18}/></button>
    </header>
    {components.map(c=><details className="review-component" key={c.key}>
      <summary><b>{zh?c.labelZh:c.labelEn}</b><span data-status={c.status}>{labels[c.status]}</span><ChevronDown size={15}/></summary>
      <p>{zh?c.hintZh:c.hintEn}</p></details>)}
    <footer>{zh?"项目负责人 ":"Deal owner "}{data.dealOwner || (zh?"未指定":"Unassigned")} · {zh?"复核人 ":"Reviewer "}{data.riskReviewer?.reviewer || (zh?"未指定":"Unassigned")}</footer>
  </dialog>
}
