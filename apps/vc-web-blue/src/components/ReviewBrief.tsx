import {useContext} from "react";
import {ArrowLeft,ArrowRight,ArrowUpRight,ChevronDown} from "lucide-react";
import type {DdWorkflowDto,JudgmentSubjectDto} from "../api";
import {humanizeRiskText,riskTitle,riskObservation,icImpactLabel,noteSummary,subjectTitle,newerFigures} from "../judgment-display";
import {metricLabel,sourceLabel,formatFigure} from "../text";
import {evidenceStory} from "../evidence-story";
import {markedFigure,ReviewEvidence} from "./JudgmentPanel";
import {ProofBands} from "./ProofFigure";

interface Props {
  data:DdWorkflowDto; zh:boolean; subjects:JudgmentSubjectDto[];
  screen:string; mandate:"checks"|"outside"|"standard"; active?:string;
  visit:(key?:string)=>void;check:()=>void;risks:()=>void;
}
export function ReviewBrief({data,zh,subjects,screen,mandate,active,visit,check,risks}:Props) {
  const inspect=useContext(ReviewEvidence);
  const {riskGate:g,icReadiness:ready}=data;
  const pending=data.unregisteredConflicts??[];
  const blockers=data.risks.filter(r=>!r.excludedFromGate&&["critical","significant"].includes(r.residualRating));
  const unmatched=pending.filter(c=>!subjects.some(s=>s.key==="conflict:"+c.id));
  const open=subjects.filter(s=>s.open);
  const views=subjects.map(subject=>({subject,story:evidenceStory(subject,zh)}));
  const held=g.gate==="blocked", conditional=g.gate==="conditional";
  const missing=ready.components.length-ready.completeCount;
  const noDocs=!data.materials.length && !views.length && !held && !conditional;
  const headline=noDocs?(zh?"等待项目材料":"Awaiting documents"):held?(zh?"暂缓上会":"Hold for review"):mandate==="checks"?(zh?"仅核对材料":"Document review only"):
    mandate==="outside"?(zh?"超出投资范围":"Outside mandate"):conditional?(zh?"有条件推进":"Conditions outstanding"):
    missing?(zh?"简报待补齐":"In preparation"):(zh?"简报已备齐":"Memo complete");
  // Logging a discrepancy as a risk must not remove its figures from the brief.
  // Only attribute the hold to a topic if its own risk is still critical.
  const blockingSubjects = open.filter(s => pending.some(c => "conflict:"+c.id === s.key)
    || blockers.some(r => r.residualRating === "critical" && r.sourceKey?.replace(/^sanity:sanity-impossible-conflict-/, "conflict:") === s.key));
  const names=Array.from(new Set([...blockingSubjects,...unmatched].map(s=>metricLabel(s.metricKey,zh))));
  const topics=names.slice(0,2).map(n=>zh?n:n.toLowerCase().replace(/^(arr|mrr)$/,v=>v.toUpperCase())).join(zh?" 和 ":" and ")+(names.length>2?(zh?"等指标":" and other figures"):"");
  const gap = blockingSubjects.length === 1 && !unmatched.length
    ? views.find(v => v.subject === blockingSubjects[0])?.story.gap : null;
  const amount = gap && gap.number + (gap.unit.startsWith("/") ? "" : " ") + gap.unit;
  const lead=noDocs ? (zh?"还没有可供投委会核查的原文，请先补充项目材料。":"Add project documents before submitting the memo for review.")
    : held && topics && amount
    ? (zh ? "两份材料中的 "+topics+" 相差 "+amount+"，提交前请核对原始明细。"
      : "The two sources differ by "+amount+" on "+topics+". Reconcile the figures before submission.")
    : held&&topics
    ? (zh?"现有材料对"+(topics.match(/^[A-Z]/)?" ":"")+topics+"的统计口径不同，需核实后再提交。":"The sources disagree on "+topics+". Reconcile the figures before submission.")
    : held||conditional?(zh?"仍有影响上会的风险，请复核证据和缓释措施。":"Material risks remain open. Review the evidence and proposed mitigations.")
    : mandate==="checks"?(zh?"本次仅核对原文和补件，不参与基金初筛评级。":"This project is limited to document checks. No screening recommendation applies.")
    : mandate==="outside"?(zh?"项目触发基金排除条件，需要复核投资范围。":"The project falls outside the current fund criteria.")
    : missing?(zh?"未发现阻断上会的重大风险，尚有 "+missing+" 项简报内容需要补充。":missing+" sections still need work. No material risk is blocking the review.")
    : (zh?"准备事项已完成，最终决策由投资委员会记录。":"The memo is ready for the committee’s decision.");
  const historic=data.risks.filter(r=>!r.excludedFromGate&&r.falsePositiveEligible);
  return <article className="memo-finding proof-brief">
    <header className="brief-lede">
      <div className="finding-head">
        <div className="brief-state" data-gate={g.gate}>{zh?"上会状态":"Committee status"}</div>
        <h3>{headline}</h3>
        <p>{lead}</p>
      </div>
      <dl className="brief-facts">
        <div><dt>{zh?"初筛意见":"Screening"}</dt><dd>{screen}</dd></div>
        <div><dt>{zh?"材料来源":"Documents"}</dt><dd>{data.materials.length}{zh?" 份":""}</dd></div>
        <div><dt>{zh?"上会准备":"Preparation"}</dt><dd><button type="button" onClick={check} aria-label={zh?"查看上会清单":"View IC checklist"}>{ready.completeCount} / {ready.components.length}<ArrowUpRight size={14}/></button></dd></div>
      </dl>
    </header>
    <div className="brief-columns">
      <section className="brief-reasons">
        <h4>{zh?"判断依据":"Investment considerations"}</h4>
        {!views.length&&!unmatched.length&&!blockers.length&&<p>{noDocs?(zh?"暂无原文可核对。":"No sources to review yet."):(zh?"当前没有未决的数字冲突。":"No outstanding discrepancies.")}</p>}
        <ol className="brief-evidence">
        {views.map(({subject:s,story})=><li key={s.key} tabIndex={-1} data-review-key={s.key} data-current={active===s.key}>
          <div className="brief-line">
            <h5 data-proof-anchor="">{subjectTitle(s,zh)}</h5>
            <button type="button" className="jump-proof" onClick={()=>visit(s.key)}>{zh?"核对差异":"Review figures"}<ArrowUpRight size={14}/></button>
          </div>
          <div className="brief-comparison">
            {story.sources.map(({src,label,number,unit,file},i)=><span key={src.claimId}>
              {i===1&&story.gap&&<ProofBands ratio={story.gap.ratio} reverse={(story.sources[0].amount??0) < (story.sources[1].amount??0)}/>}
              <button type="button" onClick={e=>{
                if(src.evidenceId&&inspect(src.evidenceId))return;
                const details=e.currentTarget.closest("li")?.querySelector("details");if(details)details.open=true;
              }} title={zh?"查看原文":"Open source"}>
                <small>{label||file}</small><b>{number} <span>{unit}</span></b>
              </button>
            </span>)}
          </div>
          {s.latest&&<p className="brief-record">{noteSummary(s.latest,zh)}</p>}
          {s.latest && newerFigures(s).length>0 && <p>{zh?"记录后出现了新数字，需重新核实。":"Recheck the figures added since the last review."}</p>}
          {s.history[1]&&s.latest&&s.history[1].icImpact!==s.latest.icImpact&&<p>{icImpactLabel(s.history[1].icImpact,zh)} → {icImpactLabel(s.latest.icImpact,zh)}</p>}
          {s.open?<p>{story.implication}</p>:!s.latest&&<p>{zh?"差异已关闭，暂无核实记录。":"Closed without a written finding."}</p>}
          <details className="brief-sources">
            <summary>{zh?"原文依据":"Source notes"} · {s.sources.length} <ChevronDown size={13}/></summary>
            {story.sources.map(({src})=><p key={src.claimId}>
              <button type="button" disabled={!src.evidenceId} onClick={()=>src.evidenceId&&inspect(src.evidenceId)}>{sourceLabel(src.materialTitle??"—",src.location,zh)} <ArrowUpRight size={13}/></button>
              {markedFigure(src.quote,src.value)}
            </p>)}
            {s.history.slice(1).map(n=><p key={n.id}>{noteSummary(n,zh)}</p>)}
          </details>
        </li>)}
        {unmatched.map(c=><li key={c.id}><h5>{metricLabel(c.metricKey,zh)} {c.periodLabel}</h5>
          <p>{c.values?.length?c.values.map(v=>formatFigure(v,zh)).join(zh?" 与 ":" vs "):humanizeRiskText(c.summary,zh)}</p></li>)}
        {blockers.map(r=><li key={r.id}><h5>{riskTitle(r,zh)}</h5><p>{riskObservation(r,zh)}</p></li>)}
        </ol>
      </section>
      <aside className="brief-follow">
        <h4>{held?(zh?"重新提交前":"Before resubmission"):(zh?"后续安排":"Next steps")}</h4>
        <ol>
          {noDocs&&<li><button type="button" onClick={()=>visit()}>{zh?"返回核查并补充材料":"Return to review to add documents"}<ArrowRight size={15}/></button></li>}
          {mandate==="outside"&&<li>{zh?"复核基金投资范围。":"Confirm mandate fit."}</li>}
          {views.filter(({subject:s})=>s.open).map(({subject:s,story})=><li key={s.key}>
            <button type="button" onClick={()=>visit(s.key)}><span>{s.latest?.nextStep||(zh?"核对"+story.next:"Check "+story.next.charAt(0).toLowerCase()+story.next.slice(1))}</span><ArrowRight size={15}/></button>
          </li>)}
          {(pending.length>0||blockers.length>0||held||conditional)&&<li>
            <button type="button" onClick={risks}><span>{pending.length?(zh?"登记 "+pending.length+" 项待核差异并复核风险":pending.length===1?"Log the discrepancy and review residual risk":"Log "+pending.length+" discrepancies and review residual risk"):(zh?"复核剩余风险与缓释证据":"Reassess outstanding risks and mitigations")}</span><ArrowRight size={15}/></button>
          </li>}
          {!!historic.length && <li>{zh?historic.length+" 项历史误抽标记仍需复核人确认。":historic.length+" potential extraction errors need sign-off."}</li>}
          {!!missing&&<li><button type="button" onClick={check}><span>{zh?"补齐 "+missing+" 项上会材料":missing===1?"Complete the last memo section":"Complete "+missing+" outstanding memo sections"}</span><ArrowRight size={15}/></button></li>}
          {!noDocs&&!missing&&!held&&!conditional&&mandate==="standard"&&<li>{zh?"记录投委会讨论与决策。":"Record the committee decision."}</li>}
        </ol>
        <button type="button" className="brief-return" onClick={()=>visit()}><ArrowLeft size={15}/>{zh?"回到核查":"Back to review"}</button>
      </aside>
    </div>
  </article>
}
