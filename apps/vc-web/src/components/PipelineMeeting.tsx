import { useState } from "react";
import { Download, X } from "lucide-react";
import { type DashboardDeal, vcApi } from "../api";

type Props = {deals:DashboardDeal[]; zh:boolean; onClose:()=>void};
type Item = { id:string; name:string; action:number; context:string; owner:string };
export function PipelineMeeting({deals,zh,onClose}:Props) {
  const labels=zh?["建议约谈","优先补件","持续观察","暂不推进","待讨论"]:["Propose a call","Request documents","Watch","Pass for now","Discuss"];
  const [rows,update]=useState<Item[]>(()=>deals.map(d=>({
    id:d.id,name:d.companyName,context:"",owner:"",
    action:d.openConflicts||d.fundFit==="fail"?4:
      d.suggestedResult==="proceed"?0:d.suggestedResult==="watch_requires_review"?1:
      d.suggestedResult==="watch"?2:d.suggestedResult==="reject"?3:4
  })).sort((a,b)=>a.action-b.action));
  const [busy,setBusy]=useState(false);
  const [failure,fail]=useState(false);
  const [merged,setMerged]=useState(false);
  const [exported,setExported]=useState(false);
  const edit=(id:string,patch:Partial<Item>)=>{setExported(false);update(old=>old.map(a=>a.id===id?{...a,...patch}:a))};
  const collect=async()=>{
    setBusy(true);fail(false);setExported(false);
    try{
      const info=await Promise.all(rows.map(async item=>{
        const [notes,wf]=await Promise.all([vcApi.notes(item.id),vcApi.ddWorkflow(item.id)]);
        const note=notes.items[0];
        const pending=wf.requests.find(a=>a.status==="not_requested"&&a.priority==="P0");
        return {...item,owner:note?.author||"",context:[note?.text,pending?(zh?"未发送 · "+pending.titleZh:"Unsent · "+pending.titleEn):""].filter(Boolean).join(" / ")};
      }));
      update(info);setMerged(true)
    }catch{fail(true)}finally{setBusy(false)}
  };
  const summary=labels.map((label,i)=>({label,count:rows.filter(a=>a.action===i).length,i})).filter(r=>r.count>0);
  const download=()=>{
    const clean=(s:string)=>s.replace(/[\r\n|]/g," ").replace(/</g,"&lt;");
    const plain=zh?"# 项目例会 · 讨论稿\n\n供团队初筛讨论。行动均为建议，未发送邀约或补件请求，不代表投委会决议。\n\n":"# Pipeline meeting · draft\n\nProposed actions only. No messages sent or investment committee decisions made.\n\n";
    const md=plain+summary.map(s=>s.label+" "+s.count).join("  /  ")+"\n\n"+rows.map(a=>"## "+clean(a.name)+" · "+labels[a.action]+"\n\n"+(a.context?clean(a.context):"—")+(a.owner?"\n\n"+(zh?"备注人 · ":"Note by ")+clean(a.owner):"")+"\n").join("\n");
    const link=document.createElement("a");link.href=URL.createObjectURL(new Blob([md],{type:"text/markdown;charset=utf-8"}));link.download="ProofDeck-Pipeline.md";link.click();setTimeout(()=>URL.revokeObjectURL(link.href),10000);setExported(true)
  };
  return <div className="pm-back" onKeyDown={e=>{if(e.key==="Escape")onClose()}}>
    <section className="pm-sheet" role="dialog" aria-modal="true" aria-label={zh?"项目例会":"Pipeline meeting"}>
    <header><div><h2>{zh?"项目例会":"Pipeline meeting"} <small>{zh?"初筛讨论稿":"Screening draft"}</small></h2>
    <p>{zh?"根据初筛状态起草，可逐项调整。仅用于讨论，未发送任何邀约或请求。":"Drafted from screening status. Edit each action below. No invites or requests sent."}</p></div>
    <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}><X size={18}/></button></header>
    <div className="pm-totals">{summary.map(s=><div key={s.i} data-n={s.i}><b>{s.count}</b>{s.label}</div>)}</div>
    <div className="pm-list">{rows.map(row=><div className="pm-line" key={row.id}><strong>{row.name}</strong>
    <select data-n={row.action} aria-label={row.name} value={row.action} onChange={e=>edit(row.id,{action:Number(e.target.value)})} disabled={busy}>
    {labels.map((v,i)=><option value={i} key={i}>{v}</option>)}</select>
    <span>{row.context || (zh?"暂无讨论备注":"No discussion note")}</span></div>)}</div>
    {failure&&<div role="alert">{zh?"资料读取失败，未合并。请重试。":"Could not load notes. Retry."}</div>}
    <footer><small>{zh?"本次调整仅用于导出，关闭后不改变项目状态。":"Edits only apply to this export. Deal status stays unchanged."}</small>
      <button type="button" autoFocus className="btn-secondary" disabled={busy} onClick={()=>void collect()}>{busy?(zh?"正在汇总…":"Loading…"):merged?(zh?"刷新备注和补件":"Refresh notes and requests"):(zh?"汇总备注和补件":"Collect notes and requests")}</button>
      <button type="button" className="btn-primary" disabled={busy} onClick={download}><Download size={15}/>{exported?(zh?"已导出讨论稿":"Exported"):(zh?"导出讨论稿":"Export draft")}</button>
    </footer></section></div>
}
