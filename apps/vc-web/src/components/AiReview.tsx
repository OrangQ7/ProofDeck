import {useEffect,useRef,useState} from "react"
import {FileText,ArrowRight,X} from "lucide-react"
import {vcApi,tickets,type RuntimeConfigDto,type DocumentReview,type ProfilePreview,type DashboardDeal} from "../api"
import {companyKey,incompleteImport,type ImportResult} from "../material-import"
import {ImportModal} from "./ImportModal"
import "./ai-review.css"
type Row={file:File;review?:DocumentReview;error?:string;name:string;round:string;done?:boolean}
type Batch={files:File[];rt:RuntimeConfigDto}
const zhLabels:Record<string,string>={deck:"路演材料",financial:"财务材料",contract:"合同",note:"纪要",other:"其他材料",funding_raised:"融资额",valuation:"估值",revenue:"营业收入",gross_margin:"毛利率",customer_count:"客户数",net_income:"净利润",net_revenue_retention:"净收入留存",churn:"流失率",reported:"公司披露",ask:"本轮要价",forecast:"预测 / 目标",third_party:"第三方",historical:"历史",unclear:"待核实"}
const label=(key:string,zh:boolean)=>zh&&zhLabels[key]?zhLabels[key]:key.length===3?key.toUpperCase():key.replace(/_/g," ")
const stage=(s:string)=>{
  const v=s.trim().toLowerCase().replace(/\s+|轮|round/g,"")
  if(["seed","种子"].includes(v))return "Seed"
  if(["preseed","pre-seed"].includes(v))return "Pre-seed"
  const series=/^(?:series)?([a-l])$/.exec(v)
  return series?"Series "+series[1].toUpperCase():s.trim()
}
const groupKey=(r:Row)=>JSON.stringify([companyKey(r.name),stage(r.round).toLowerCase()])
const order=(a:string,b:string)=>a<b?-1:a>b?1:0
export function groups(rows:Row[]){
  const result=new Map<string,Row[]>()
  for(const row of [...rows].sort((a,b)=>order(groupKey(a),groupKey(b))||order(a.file.name,b.file.name)||order(a.name,b.name))){
    if(row.done||!row.review||!row.name.trim())continue
    const key=groupKey(row)
    result.set(key,[...result.get(key)??[],row])
  }
  return Array.from(result.values())
}
function conflicts(reviews:DocumentReview[],zh:boolean){
  const keys=new Map<string,Set<string>>()
  for(const doc of reviews)for(const f of doc.facts){
    if(!["reported","ask"].includes(f.basis))continue
    const key=[label(f.metric,zh),f.period|| (zh?"期间未标明":"period unknown"),label(f.basis,zh)].join(" · ")
    const values=keys.get(key)||new Set<string>()
    values.add(f.amount!=null?f.amount+" "+f.unit:f.value)
    keys.set(key,values)
  }
  return Array.from(keys).filter(([,v])=>v.size>1).map(([k,v])=>k+" — "+[...v].join(" / "))
}
function Evidence({doc,zh}:{doc:DocumentReview;zh:boolean}){
  return <>
    {(doc.partial||doc.pagesFailed>0||doc.rejected>0)&&<p className="air-warn">
      {doc.partial&&(zh?"长文仅审阅开头与结尾。":"Long file. Only start and end reviewed. ")}
      {doc.pagesFailed>0&&(zh?"未读页数 ":"Unread pages ")+doc.pagesFailed+" "}
      {doc.rejected>0&&(zh?"未通过出处校验，已移除 ":"Unsupported fields removed ")+doc.rejected}
    </p>}
    <details><summary>{label(doc.kind,zh)} · {doc.facts.length} {zh?"项数字 · 核对出处":"figures · Review sources"}</summary>
    {([doc.company,doc.round,...doc.facts]).map((p,i)=>p?<div key={i} className="air-proof">
      <strong>{i===0?(zh?"公司":"Company"):i===1?(zh?"轮次":"Round"):label(doc.facts[i-2].metric,zh)} · {p.value}</strong>
      {i>1&&<span> {label(doc.facts[i-2].basis,zh)} {doc.facts[i-2].period}</span>}
      <div>“{p.quote}”</div>
    </div>:null)}
    {!doc.company&&!doc.round&&!doc.facts.length&&<p>{zh?"没有可核对的字段。请回原文确认。":"No supported fields. Check the original."}</p>}
    </details>
  </>
}
export function SavedReviews({items,zh}:{items:{title:string;id:string;review:DocumentReview}[];zh:boolean}){
  const flags=conflicts(items.map(i=>i.review),zh)
  return <details className="air-saved"><summary>AI · {zh?"导入时的原文摘录":"Import evidence"} ({items.length}){flags.length?" · "+(zh?"待对照 ":"Review ")+flags.length:""}</summary>
    <p>{zh?"以下是导入时的候选值，未通过人工核实。请以最新原件为准。":"Candidates at import, unverified. Check current originals."}</p>
    {flags.map(f=><p className="air-warn" key={f}>{f}</p>)}
    {items.map(i=><div key={i.id} className="air-doc"><strong>{i.title}</strong> · {i.review.model}<Evidence doc={i.review} zh={zh}/></div>)}
  </details>
}

type Props={batch:Batch;zh:boolean;close:()=>void;deals?:DashboardDeal[];created?:(id:string,r?:ImportResult)=>Promise<void>;attach?:(files:File[])=>Promise<void>;target?:DashboardDeal}
export function AiReview({batch,zh,close,deals,created,attach,target}:Props){
  const {files,rt}=batch
  const [rows,setRows]=useState<Row[]>(()=>files.map(file=>({file,name:"",round:""})))
  const active=useRef(false)
  const [saving,save]=useState(false)
  const [started,start]=useState(false),[busy,setBusy]=useState(false),[progress,setProgress]=useState(0)
  const [selected,select]=useState<Row[]|null>(null)
  const [problem,setProblem]=useState("")
  const [last,setLast]=useState<string>("")
  const ctl=useRef<AbortController|null>(null)
  useEffect(()=>()=>{ctl.current?.abort();void vcApi.discard(files)},[files])
  const read=async()=>{
    if(busy)return
    if(active.current)return
    active.current=true;const ctrl=new AbortController();ctl.current=ctrl
    start(true);setBusy(true)
    for(const [i,row] of rows.entries()){
      if(ctrl.signal.aborted)return
      if(row.review)continue
      setProgress(i+1)
      try{
        const item=await vcApi.aiReview(row.file,rt.revision,ctrl.signal)
        tickets.set(row.file,item.ticket)
        if(ctrl.signal.aborted){void vcApi.discard([row.file]);return}
        setRows(old=>old.map((r,k)=>k!==i?r:{file:r.file,review:item.review,name:item.review.company?.value??"",round:item.review.round?.value??""}))
      }catch(e){
        if(ctrl.signal.aborted)return
        setRows(old=>old.map((r,k)=>k!==i?r:{...r,error:e instanceof Error?e.message:"Error"}))
        if((e as any)?.status===409||String(e).includes("permissions")||String(e).includes("quota"))break
      }
    }
    setBusy(false);active.current=false
  }
  const choices=groups(rows)
  const unresolved=rows.filter(r=>!r.done&&(!r.review||!r.name.trim())).length
  const failed=rows.filter(r=>!r.review).length
  const targetMatch=target&&choices.length===1&&!unresolved&&companyKey(choices[0][0].name)===companyKey(target.companyName)&&(!choices[0][0].round||stage(choices[0][0].round)===stage(target.roundName||target.stage)||(target.stage==="阶段未确认"&&!target.roundName))
  if(selected&&created){
    const first=selected[0], stageName=stage(first.round)
    const asks=selected.flatMap(r=>r.review!.facts.filter(f=>f.metric==="funding_raised"&&["reported","ask"].includes(f.basis)&&!!f.amount))
    const preview:ProfilePreview={reviewRevision:rt.revision,name:first.name.trim(),roundName:stageName||null,stage:stageName||null,geography:null,sector:null,description:null,defaultCheckSize:null,website:null,duplicate:null,roundSize:asks.length&&asks.every(f=>f.unit===asks[0].unit&&f.amount===asks[0].amount)?{amount:asks[0].amount!,currency:asks[0].unit||"currency_unspecified"}:null}
    return <ImportModal files={selected.map(r=>r.file)} locale={zh?"zh":"en"} deals={deals??[]} preview={preview} onClose={()=>select(null)} onCreated={async(id,result)=>{
      const rest=rows.some(r=>!r.done&&!selected.includes(r))
      if(rest&&result&&incompleteImport(result)){
        setProblem(first.name+(zh?" 部分材料未处理成功，请在项目库核对。":" · Incomplete import. Check this deal."))
      }
      if(!rest){await created(id,result);close();return}
      setRows(rows.map(r=>selected.includes(r)?{...r,done:true}:r))
      setLast(result&&incompleteImport(result)?"":first.name);await created("",result)
    }}/>
  }
  const edit=(idx:number,key:"name"|"round",value:string)=>setRows(rows.map((r,i)=>idx===i?{...r,[key]:value}:r))
  return <div className="modal-backdrop"><section role="dialog" aria-modal="true" aria-label={zh?"AI 导入":"AI import"} className="modal-panel air">
    <header><div><small>PROOFDECK　/　{rt.model}</small><h2>{!started?(zh?"发送前确认":"Review before sending"):busy?(zh?"正在逐份识别":"Reading files"):(zh?"核对公司与融资轮次":"Review companies and rounds")}</h2></div>
    <button disabled={saving} className="icon-btn" type="button" aria-label={zh?"关闭":"Close"} onClick={close}><X size={18}/></button></header>
    <div className="air-body" key={!started?"before":busy?"progress":"review"}>
      {!started?<><p>{zh?"本次将把所选文件的解析正文发送到以下服务，费用由你的 API 账户承担。请仅使用获授权的公开或脱敏材料。":"Extracted text will be sent to the service below and billed to your API account. Use authorised public or redacted documents only."}</p>
        <div className="air-box"><strong>{rt.baseUrl}</strong><div>{rt.pdfVisionMode==="off"?(zh?"PDF 只读取文字层":"PDF text only"):(zh?"PDF 也会发送页面图像 · ":"PDF page images also sent · ")+rt.pdfVisionMode}</div></div>
        <p>{zh?"每份最多分析 64,000 字符，长文取首尾。先核对分组，再决定是否建档。":"Up to 64,000 characters per file, using the start and end for long documents. Review groups before filing."}</p>
        {files.map((f,i)=><div className="air-line" key={i}><FileText size={15}/>{f.name}</div>)}</>:<>
        {busy?<><progress max={files.length} value={progress-1}/><p>{progress} / {files.length}　{files[progress-1]?.name}</p></>:<>
        {problem&&<p className="air-warn">{problem}</p>}
        {last&&<p role="status">{last} · {zh?"已归档。请继续处理余下文件。":"Filed. Review remaining files."}</p>}
        <p>{zh?"可直接修正公司名和轮次。空白公司不会归档，未注明轮次的材料单独分组。数字均待核实。":"Edit names and rounds to regroup. Blank companies stay unfiled. Unspecified rounds stay separate. Figures are unverified."}</p>
        {choices.length>0&&<p><a href="#pd-group-preview" onClick={e=>{e.preventDefault();document.getElementById("pd-group-preview")?.scrollIntoView()}}>{zh?"查看分组并归档":"Review groups and file"} ↓　{choices.length}</a></p>}
        {rows.map((r,i)=>r.done?null:<div key={i} className="air-doc">
          <b>{r.file.name}</b>
          {!r.review?<p className="air-warn">{r.error||(zh?"尚未读取":"Not read")}</p>:<>
            <div className="air-fields"><label>{zh?"公司":"Company"}<input maxLength={160} value={r.name} onChange={e=>edit(i,"name",e.target.value)} placeholder={zh?"请手动确认":"Check company"}/></label>
            <label>{zh?"轮次":"Round"}<input maxLength={120} value={r.round} onChange={e=>edit(i,"round",e.target.value)} placeholder={zh?"未注明":"Unknown"}/></label></div>
            <Evidence doc={r.review} zh={zh}/></>}
        </div>)}
        {failed>0&&<button type="button" className="btn-secondary" onClick={read}>{zh?"重试未读文件":"Retry unread files"} ({failed})</button>}
        <h3 id="pd-group-preview">{zh?"归档预览":"Filing preview"} · {choices.length} {unresolved>0&&" / "+unresolved+(zh?" 份待处理":" unresolved")}</h3>
        {choices.map(group=><div key={groupKey(group[0])} className="air-box">
          <strong>{group[0].name} · {stage(group[0].round)||(zh?"轮次未明":"Unknown round")}</strong>
          <p>{group.map(r=>r.file.name).join(" · ")}</p>
          {conflicts(group.map(r=>r.review!),zh).map(f=><p key={f} className="air-warn">{zh?"请对照原文 · ":"Check amounts · "}{f}</p>)}
          {!attach&&<button className="btn-primary" onClick={()=>select(group)}>{zh?"确认本组":"Review this group"} <ArrowRight size={14}/></button>}
        </div>)}
        {attach&&!targetMatch&&<p className="air-warn">{zh?"与当前项目不一致或归属未明。请核对，或从项目库分组导入。":"Mismatch or unknown company. Review the selection or import from Deals."}</p>}
        </>}
      </>}
    </div>
    <footer><button disabled={saving} type="button" className="btn-secondary" onClick={close}>{busy?(zh?"停止":"Stop"):(zh?"关闭":"Close")}</button>
    {!started&&<button type="button" className="btn-primary" onClick={read}>{zh?"发送并识别":"Send and review"} ({files.length})</button>}
    {attach&&started&&!busy&&<button className="btn-primary" disabled={saving||!targetMatch} onClick={async()=>{save(true);try{await attach(files);close()}finally{save(false)}}}>{zh?"补充到 ":"Attach to "}{target?.companyName}</button>}
    </footer></section></div>
}
