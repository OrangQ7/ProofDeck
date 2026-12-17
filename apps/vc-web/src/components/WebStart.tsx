import { ArrowRight, FileUp, Trash2, X, ShieldCheck, FileText, ArrowUpRight } from "lucide-react"
import { useEffect, useState } from "react"
import { webTrial } from "../case-mode"

export function TrialExpiry(){
  const [expired,expire]=useState(false)
  useEffect(()=>{
    const show=()=>expire(true)
    window.addEventListener("trial-expired",show)
    return ()=>window.removeEventListener("trial-expired",show)
  },[])
  if(!webTrial||!expired)return null
  const zh=document.documentElement.lang.startsWith("zh")
  return <div role="alertdialog" className="modal-backdrop" style={{zIndex:10000}}>
    <div className="modal-panel" style={{padding:28,maxWidth:430}}>
      <p>{zh?"本次试用已结束，请打开新工作区。":"This trial has ended. Start a new workspace to continue."}</p>
      <a href={zh?"/?lang=zh":"/?lang=en"}>{zh?"重新开始":"Start again"}</a>
    </div>
  </div>
}
export function TrialNotice({zh}:{zh:boolean}){
  async function clear(){
    if(!confirm(zh?"清空此浏览器当前试用中的所有项目、案例与材料？清空后无法恢复。":"Delete all deals, files and case edits in this trial across tabs? This cannot be undone."))return
    try{
      const r=await fetch("/v1/trial/clear",{method:"POST",headers:{"x-proofdeck-client":"vc-web"}})
      if(!r.ok&&r.status!==401)throw Error()
      try{localStorage.removeItem("proofdeck.case.hidden")}catch{}
      location.replace(zh?"/?lang=zh":"/?lang=en")
    }catch{alert(zh?"清理失败，请重试。":"Cleanup failed. Try again.")}
  }
  return <div className="trial-strip"><ShieldCheck size={15}/><span>{zh?"临时工作区 · 闲置 1 小时后清理 · 仅限公开或脱敏材料":"Trial workspace · Expires after 1 hour idle · Public or redacted files only"}</span>
    <button onClick={clear}><Trash2 size={13}/>{zh?"清空试用":"Clear trial"}</button>
  </div>
}

export function WebStart({zh,choose,hide,reading}:{zh:boolean;choose:()=>void;hide:()=>void;reading:boolean}){
  const link=zh?"/demo?case=uk&lang=zh":"/demo?case=uk&lang=en"
  return <section className="web-start">
    <article className="uk-cover">
      <button className="pd-hide" type="button" aria-label={zh?"隐藏案例":"Hide demo"} title={zh?"隐藏案例":"Hide demo"} onClick={hide}><X size={16}/></button>
      <div className="case-copy">
        <div className="case-ident"><i/>{zh?"虚构案例  /  英国种子轮":"FICTIONAL CASE  /  UK SEED"}</div>
        <h2>{zh?"这 £120 万 ARR，合同能对上多少？":<>How much of <em>£1.2m</em><br/>in ARR is backed<br/>by contracts?</>}</h2>
        <p>{zh?"核对 Brackenfield 的路演材料和财务说明，把未解决的问题写入投委会简报。":"Compare the pitch deck with the finance note. Carry your follow-up question into the investment memo."}</p>
        <a className="pd-open" href={link}>{zh?"打开英国案例":"Open UK case"}<ArrowRight size={17}/></a>
      </div>
      <div className="case-plot">
        <div className="plot-name"><svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path fill="#9cead6" d="M1 9L15 2v8L1 17zm0 11 14-7v8L1 28zm17-16 12 6v8l-12-6zm0 11 12 6v8l-12-6z"/></svg><span>Brackenfield Systems<small>{zh?"伦敦  /  B2B 软件":"London  /  B2B software"}</small></span></div>
        <div className="plot-label">{zh?"月度经常性收入  ·  英镑":"Monthly recurring revenue  ·  GBP"}</div>
        <svg viewBox="0 0 330 154" role="img" aria-label="Sep £80k, Oct £90k, Nov £100k" className="pd-curve">
          <defs><linearGradient id="revenue" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#71edcd" stopOpacity=".29"/><stop offset="1" stopColor="#71edcd" stopOpacity=".01"/></linearGradient></defs>
          {[36,74,112].map(y=><path key={y} d={"M0 "+y+"H330"} stroke="#ffffff32" strokeDasharray="3 4"/>)}
          <path d="M31 112L165 74L299 36V134H31Z" fill="url(#revenue)"/>
          <path d="M31 112L165 74L299 36" fill="none" stroke="#85e9ca" strokeWidth="2.5"/>
          {[31,165,299].map((x,i)=><g key={x}><circle cx={x} cy={112-38*i} r={i===2?11:5} fill="#7de9cc" opacity=".18"/><circle cx={x} cy={112-38*i} r="4.2" stroke="#83ebcc" strokeWidth="2.5" fill="#113843"/><text x={x} y={95-38*i} fill="white" fontSize="16" textAnchor="middle" fontWeight="600">{["£80k","£90k","£100k"][i]}</text><text x={x} y="149" fill="#c1d4dd" textAnchor="middle" fontSize="12">{(zh?["9 月","10 月","11 月"]:["Sep","Oct","Nov"])[i]}</text></g>)}
        </svg>
        <a href={link+"&source=nov"}><FileText size={14}/>{zh?"查看路演材料，第 2 页":"Seed deck · p.2"}<ArrowUpRight size={14}/></a>
      </div>
    </article>
    <article className="own-upload">
      <span><FileUp size={24}/></span>
      <div><h3>{zh?"核对自己的项目":"Review your own deal"}</h3>
      <p>{zh?"拖入同一公司的材料。网页服务会用规则解析文本，不调用外部 AI。":"Drop files for one company. The trial server reads text using rules, without external AI."}</p>
      <small>PDF　PPTX　DOCX　XLSX　CSV　MD　TXT · {zh?"每份最多 80 MiB":"80 MiB per file"}</small></div>
      <button className="btn-secondary" onClick={choose} disabled={reading}>{reading?"…":zh?"选择文件":"Choose files"}<FileUp size={15}/></button>
    </article>
    <footer>{zh?"Jessie Zhao 基于 NxcoreAI 的 EverRoom 改造英国案例与尽调流程。":"UK case and diligence workflow adapted by Jessie Zhao from NxcoreAI’s EverRoom."}
    <a href={zh?"/demo?case=cn&lang=zh":"/demo?case=cn&lang=en"}>{zh?"打开澄川云服案例":"Open Chengchuan case"} <ArrowUpRight size={13}/></a></footer>
  </section>
}
