import { webTrial } from "../case-mode";
import { WebStart } from "./WebStart";
import { useRef, useCallback, useEffect, useState } from "react";
import { ArrowRight, EyeOff, FileUp, Globe, RotateCcw } from "lucide-react";
import { ukDemo } from "../case-mode";
import { vcApi } from "../api";
import type { Locale } from "../i18n";
import { DealWorkspace } from "./ProjectView";

export function OfflineCase({cn,close}:{cn:boolean;close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{ref.current?.showModal()},[])
  const [loaded,setLoaded]=useState<{cn:boolean;html:string}|null>(null)
  const [retry,tryAgain]=useState(0)
  useEffect(()=>{
    let current=true
    setLoaded(null)
    const asset=cn ? import("../offline-cn") : import("../offline-uk")
    asset.then(module=>{if(current)setLoaded({cn,html:module.default})})
      .catch(()=>{if(current)setLoaded({cn,html:""})})
    return ()=>{current=false}
  },[cn,retry])
  const html=loaded?.cn===cn?loaded.html:null
  const save=()=>{
    if (!html) return
    const url=URL.createObjectURL(new Blob([html],{type:"text/html;charset=utf-8"}))
    const a=document.createElement("a")
    a.href=url;a.download=cn?"ProofDeck-CN-Offline.html":"ProofDeck-Demo.html";a.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }
  return <dialog className="pd-backup" ref={ref} aria-label={cn?"中文离线案例":"Offline UK case"} onClose={close}>
    <div><span>{cn?"独立离线案例 · 保存到本机后可随时双击打开":"Offline case · Download to reopen anytime"}</span>
      <button type="button" disabled={!html} onClick={save}>{cn?"保存离线演示":"Save offline demo"}</button>
      <button type="button" onClick={()=>ref.current?.close()}>{cn?"关闭演示":"Close demo"}</button></div>
    {html===null ? <p role="status">{cn?"正在读取案例…":"Loading demo…"}</p> : !html ?
      <p role="alert">{cn?"请从安装目录直接打开 ProofDeck-CN-Offline.html。":"Open ProofDeck-Demo.html in the application folder."}
        <button type="button" onClick={()=>tryAgain(n=>n+1)}>{cn?"重试":"Retry"}</button></p> :
      <iframe title={cn?"ProofDeck · 澄川云服":"ProofDeck · UK"} sandbox="allow-scripts allow-downloads allow-popups allow-modals" srcDoc={html}/> }
  </dialog>
}
export function DemoLink({zh,small=false}:{zh:boolean;small?:boolean}){
  const [fallback,show]=useState(false)
  const [busy,wait]=useState(false)

  const path=zh?"/demo?lang=zh":"/demo?lang=en"
  return <>
    <a className={small?"demo-restore":"case-cta"} href={path} aria-busy={busy} onClick={async e=>{
      if(webTrial||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return
      e.preventDefault()
      if(busy)return
      wait(true)
      try{
        const r=await fetch("/health",{cache:"no-store",signal:AbortSignal.timeout(2200)})
        if(!r.ok||!(await r.json()).ok)throw Error()
        location.assign(path)
      }catch{show(true)}finally{wait(false)}
    }}>{busy?(zh?"正在打开…":"Opening…"):(zh?"打开 Demo":"Explore demo")} <ArrowRight size={16}/></a>
    {!small&&!webTrial&&<button type="button" className="pd-instant" onClick={()=>show(true)}>{zh?"直接体验离线版 ↗":"Open offline version ↗"}</button>}
    {fallback&&<OfflineCase cn={zh} close={()=>show(false)}/>}
  </>
}

const hiddenKey = "proofdeck.case.hidden";
export function useDemoChoice() {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(hiddenKey) === "1"; } catch { return false; }
  });
  return [hidden, (next: boolean) => {
    setHidden(next);
    try { localStorage.setItem(hiddenKey, next ? "1" : "0"); } catch { /* session only */ }
  }] as const;
}

export function DemoChoice({ zh, choose, hide, reading }: {
  zh: boolean; choose: () => void; hide: () => void; reading: boolean;
}) {
  if(webTrial)return <WebStart zh={zh} choose={choose} hide={hide} reading={reading}/>;
  return <section className="welcome-pair" aria-label={zh ? "开始使用" : "Get started"}>
    <article className="case-cover">
      <div className="case-caption"><span>DEMO</span> SEED &nbsp; / &nbsp; B2B AI
        <button type="button" onClick={hide}><EyeOff size={14}/>{zh ? "隐藏示例" : "Hide demo"}</button>
      </div>
      <h2>{zh ? "澄川云服" : "Brackenfield Systems Ltd"}</h2>
      <p>{zh ? "点开月收入曲线核对原件，再加入财务说明复核 ARR。" :
        "A London software company reports £1.2m in annual recurring revenue. How much can you match to signed contracts?"}</p>
      <div className="case-stats">
        <div><small>{zh ? "9 月 MRR" : "SEP MRR"}</small>{zh ? "$80k" : "£80k"}</div>
        <div><small>{zh ? "10 月 MRR" : "OCT MRR"}</small>{zh ? "$90k" : "£90k"}</div>
        <div><small>{zh ? "11 月 MRR" : "NOV MRR"}</small>{zh ? "$100k" : "£100k"}</div>
      </div>
      <DemoLink zh={zh}/>
      <small>{zh ? "虚构项目 · 无需密钥 · 不计入项目库" : "Fictional UK deal · No API key · Separate from your pipeline"}</small>
    </article>
    <article className="own-cover">
      <div className="case-caption"><FileUp size={18}/> {zh ? "我的工作区" : "YOUR WORKSPACE"}</div>
      <h2>{zh ? "分析自己的项目" : "Review your own deal"}</h2>
      <p>{zh ? "开启 AI 后可混合选择多家公司的材料，核对分组后再建档。离线模式每次处理一个项目。" : "With AI, drop several companies together and review groups before filing. Local mode handles one deal at a time."}</p>
      <div className="case-formats">PDF &nbsp; PPTX &nbsp; DOCX &nbsp; XLSX &nbsp; CSV &nbsp; MD &nbsp; TXT</div>
      <button type="button" className="case-cta" onClick={choose} disabled={reading}>
        {reading ? (zh ? "正在读取…" : "Reading…") : (zh ? "选择文件" : "Choose file")} <FileUp size={16}/>
      </button>
      <small>{zh ? "项目保存在本机 · 请使用公开或脱敏材料" : "Stored locally · Use public or redacted documents"}</small>
    </article>
  </section>;
}

export function DemoApp({ initial }: { initial: Locale }) {
  const [locale, setLocale] = useState(initial);
  const zh = locale === "zh";
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState(false);
  const open = useCallback(async (resetId?: string) => {
    setBusy(true);
    setFailure(false);
    try {
      const result = await vcApi.openDemo(resetId);
      if (resetId) {
        const url = new URL(location.href);
        url.searchParams.delete("tab");
        history.replaceState(null, "", url);
      }
      setId(result.dealId);
    } catch { setFailure(true); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void open(); }, [open]);
  const [standalone,showStandalone]=useState(false)
  const leave = async () => {
    if(!webTrial){
      try{const r=await fetch("/health",{cache:"no-store",signal:AbortSignal.timeout(2000)})
        if(!(await r.json()).ok)throw Error()
      }catch{alert(zh?"本地服务已停止，请双击 Start-ProofDeck.cmd。当前页面会保留。":"Start Start-ProofDeck.cmd to return to your workspace.");return}
    }
    location.assign(zh ? "/?lang=zh" : "/?lang=en")
  }
  return <main className="demo-stage">
    {standalone&&<OfflineCase cn={!ukDemo} close={()=>showStandalone(false)}/>}
    <header className="demo-line">
      <b>ProofDeck <span>DEMO</span></b>
      {!webTrial&&<button type="button" onClick={()=>showStandalone(true)}>{zh?"打开独立离线案例":"Open offline case"}</button>}
      <div>{webTrial ? (zh ? (ukDemo?"英国虚构案例 · 种子轮 · 英镑":"中国虚构案例 · 种子轮 · 美元") : (ukDemo?"Fictional UK seed deal · GBP":"Fictional China seed deal · USD")) : ukDemo ? (zh ? "离线演示 · 英国虚构项目 · 种子轮 · 英镑 · 不调用 AI" : "Fictional UK seed deal · B2B AI · £1m–£2m cheques · Resets on restart") : zh ? "离线演示 · 虚构项目 · 种子轮 · 美元 · 不调用 AI" : "Fictional fund · China / Seed / B2B AI · $1–2M cheques · Resets on restart"}</div>
      <button type="button" onClick={() => {
        const url = new URL(location.href);
        url.searchParams.set("case", ukDemo ? "uk" : "cn");
        url.searchParams.set("lang", zh ? "en" : "zh");
        document.documentElement.lang = zh ? "en-GB" : "zh-CN";
        history.replaceState(null,"",url);
        setLocale(zh ? "en" : "zh");
      }}><Globe size={14}/> {zh ? "EN" : "ZH"}</button>
      {id && <button type="button" disabled={busy} onClick={() => {
        if (confirm(zh ? "恢复此演示案例？所有标签页的演示修改将被清除。自己的项目不受影响。" :
          "Reset the demo across all tabs? This discards demo edits only. Your own deals stay unchanged.")) void open(id);
      }}><RotateCcw size={14}/> {zh ? "恢复案例" : "Reset demo"}</button>}
      <button type="button" onClick={leave}>{webTrial?(zh ? "退出演示" : "Exit demo"):(zh?"返回项目库切换离线 / AI":"Exit to switch Offline / AI")} <ArrowRight size={14}/></button>
    </header>
    {failure && <p className="banner-error" role="alert">{webTrial?(zh ? "案例未能加载或已在别处重置。" : "Demo unavailable or reset in another tab."):(zh?"请启动 Start-ProofDeck.cmd 后重试，或点击上方「打开独立离线案例」。":"Restart Start-ProofDeck.cmd or open ProofDeck-Demo.html in the app folder.")}
      <button type="button" className="btn-secondary" onClick={() => void open()}>{zh ? "重新打开" : "Reopen"}</button></p>}
    {busy ? <p role="status" className="case-wait">{zh ? "正在读取示例 PDF，建立原文索引…" : "Reading the deck and indexing original pages…"}</p>
      : id && !failure ? <DealWorkspace key={id} locale={locale} dealId={id} onBack={leave} onReopenDemo={() => void open()} onMutated={noRefresh} /> : null}
    {webTrial && <footer className="trial-credit">{zh?"Jessie Zhao 基于 NxcoreAI 的 EverRoom 改造。临时工作区闲置 1 小时后清理。":"Adapted by Jessie Zhao from NxcoreAI’s EverRoom. Trial expires after 1 hour idle."}</footer>}
  </main>;
}
const noRefresh = async () => {};
