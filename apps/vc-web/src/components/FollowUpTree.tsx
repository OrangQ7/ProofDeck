import { useState } from "react";
import { Check, Plus } from "lucide-react";
import { vcApi, type CompanyWorkspace } from "../api";

type Props = { dealId: string; points: NonNullable<CompanyWorkspace["mrrHistory"]>; zh: boolean };

export function FollowUpTree({dealId, points, zh}: Props) {
  const [selected,pick] = useState<number | null>(null);
  const [added,setAdded] = useState<number[]>([]);
  const [running,setRunning] = useState(false);
  const [failed,setFailed] = useState(false);
  const first=points[0]!, last=points[points.length-1]!;
  const pct=(last.amount/first.amount-1)*100;
  const fmt=(v:number)=>zh && last.currency==="CNY" && v>=10000 && v%1000===0 ? (v/10000)+" 万元" : last.currency+" "+v.toLocaleString(zh?"zh-CN":"en-US",{maximumFractionDigits:2});
  const choices=zh?[
    ["客户流失","核对到期与未续签客户","到期客户清单、续签结果及停订月份"],
    ["客户降档","核对存量客户降档金额","按客户列示期初、期末 MRR 及降档明细"],
    ["尚未拆分","先还原每月收入变动","分客户月度 MRR 变动表（新增、扩张、降档、流失）"]
  ]:[
    ["Churn","Check non-renewals","Renewal dates, results and churn month by customer"],
    ["Contraction","Check customer downgrades","Opening and closing MRR by customer, including downgrades"],
    ["Not yet known","Reconcile monthly movements","Monthly MRR by customer, with new, expansion, contraction and churn"]
  ];
  const period=first.period+" – "+last.period;
  const save=async (i:number)=>{
    if(running||added.includes(i))return;
    setRunning(true);setFailed(false);
    try{
      const result=await vcApi.ddAddRequest(dealId,{line:"financial",priority:"P0",title:period+" · "+choices[i]![2]!,purpose:choices[i]![1]});
      if(result.status!=="not_requested" && !result.existing)throw Error();
      setAdded(prev=>prev.concat(i));
    }catch{setFailed(true)}finally{setRunning(false)}
  };
  return <section className="panel paths">
    <header><h3>{zh?"月经常性收入下降，先查哪一项？":"MRR decline · what should we check first?"}</h3>
      <span>{zh?"公司披露 · 原因待核实":"Company data · cause unconfirmed"}</span></header>
    <div className="branch">
      <div className="trunk"><small>{period}</small><strong>{fmt(first.amount)} → {fmt(last.amount)}</strong><b>{pct.toFixed(1)}%</b><small>{zh?"月经常性收入变化":"Change in MRR"}</small></div>
      <svg viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden>
       {choices.map((_,i)=><path key={i} d={`M0 150 H18 C 58 150 36 ${50+100*i} 82 ${50+100*i} H100`} fill="none" stroke={selected===i?"#087a6d":"#b5c6d6"} strokeWidth={selected===i?3:1.7} vectorEffect="non-scaling-stroke"/>)}
      </svg>
      <div className="options">{choices.map(([title,detail],i)=><button type="button" key={i} aria-pressed={selected===i}
       onClick={()=>{pick(i);setFailed(false)}} disabled={running}><b>{title}</b><span>{detail}</span></button>)}</div>
    </div>
    <div className="ask"><div><small>{zh?"补件建议":"Suggested request"}</small><strong>{selected===null?(zh?"选择一条核查路径，预览所需材料":"Choose a path to preview a request"):choices[selected]![2]}</strong></div>
    {selected!=null && <button type="button" className="btn-primary" disabled={running||added.includes(selected)} onClick={()=>void save(selected)}>
     {added.includes(selected)?<Check size={16}/>:<Plus size={16}/>}{added.includes(selected)?(zh?"已在补件清单":"In request list"):(zh?"加入补件清单":"Add to request list")}</button>}</div>
    {failed&&<div role="alert">{zh?"未能添加，请重试。":"Could not add. Retry."}</div>}
  </section>
}
