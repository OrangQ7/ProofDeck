import {useCallback,useEffect,useLayoutEffect,useRef,useState} from "react"
import {Laptop, Sparkles, Settings, X} from "lucide-react"
import {OPENAI_MODEL,vcApi,type RuntimeConfigDto} from "../api"
import type {ScreeningMode} from "../screening-display"
import "./modes.css"

export function ModelStrip({zh,locked,onMode}:{zh:boolean;locked:boolean;onMode?:(mode?:ScreeningMode)=>void}){
  const [rt,set]=useState<RuntimeConfigDto>()
  const [busy,wait]=useState(false)
  const [error,fail]=useState("")
  const [offline,disconnected]=useState(false)
  const [edit,open]=useState<RuntimeConfigDto>()
  const seq=useRef(0)
  const refresh=useCallback(async()=>{
    const n=++seq.current
    try{
      const now=await vcApi.runtimeConfig()
      if(seq.current===n){set(now);disconnected(false)}
    }catch{if(seq.current===n){set(undefined);disconnected(true)}}
  },[])
  useEffect(()=>{
    void refresh()
    window.addEventListener("focus",refresh)
    window.addEventListener("pageshow",refresh)
    const id=window.setInterval(refresh,15000)
    return ()=>{window.clearInterval(id);window.removeEventListener("focus",refresh);window.removeEventListener("pageshow",refresh)}
  },[refresh])
  const apply=async(save:()=>Promise<RuntimeConfigDto>)=>{
    fail("");wait(true)
    try{
      const cfg=await save()
      if(cfg.provider==="openai"&&(!cfg.hasApiKey||cfg.model!==OPENAI_MODEL))
        throw Error(zh?"未确认启用 "+OPENAI_MODEL+"，请检查模型与密钥。":"Could not confirm "+OPENAI_MODEL+". Check the model and key.")
      seq.current++;set(cfg);disconnected(false);open(undefined)
      window.dispatchEvent(new Event("pd-runtime"))
    }catch(e){
      fail(e instanceof Error?e.message:String(e))
      await refresh()
    }finally{wait(false)}
  }
  const active=!!rt?.hasApiKey && rt.provider !== "local"
  const ready = !busy && rt && (rt.provider === "local" || (active && rt.model &&
    (rt.provider !== "openai" || rt.model === OPENAI_MODEL)));
  const revision = ready ? rt.revision : undefined;
  const provider = rt?.provider;
  const model = rt?.model;
  // The deal action must use the setting rendered here, not a later network read.
  useLayoutEffect(() => {
    onMode?.(revision && provider ? {revision,provider,model:model ?? ""} : undefined);
    return () => onMode?.(undefined);
  }, [revision, provider, model, onMode]);
  const disabled=busy||locked||!rt
  const setup=()=>{fail("");open(rt)}
  const toggle=(ai:boolean)=>{
    if(disabled||!rt||active===ai)return
    if(ai&&!rt.pausedModel)return setup()
    void apply(()=>vcApi.changeMode(ai?"resume":"pause",rt.revision))
  }
  return <div className="pd-modes">
    <div className="pd-pick" data-active={rt?active?"ai":"local":"none"} role="group" aria-label={zh?"分析模式":"Analysis mode"}>
      <button disabled={disabled} type="button" aria-pressed={!!rt&&!active} onClick={()=>toggle(false)}><Laptop size={16}/>{zh?"离线模式":"Offline"}</button>
      <button disabled={disabled} type="button" aria-pressed={active} onClick={()=>toggle(true)}><Sparkles size={16}/>{zh?"AI 模式":"AI mode"}</button>
    </div>
    <div className="pd-summary" role="status">
      {offline ? <>{zh?"本地服务已断开，请启动 Start-ProofDeck.cmd":"Restart Start-ProofDeck.cmd"} <button type="button" onClick={refresh}>{zh?"重试":"Retry"}</button></> :
      !rt||busy?(zh?"正在同步模式…":"Syncing mode…"):
      rt.provider==="openai"&&(!active||rt.model!==OPENAI_MODEL)
        ? <strong role="alert">{zh?"模型配置不匹配，请重新配置 ":"Model mismatch. Reconfigure "}{OPENAI_MODEL}</strong> :
      active?<><strong>{rt.model}</strong>{onMode
        ? (zh?" · 初筛会向模型服务发送项目材料，可能产生费用。":" · Screening sends evidence to the provider. API fees may apply.")
        : (zh?" · 导入时确认发送，按 API 用量计费":" · Confirm imports before sending. API fees apply.")}</>:
      rt.pausedModel?<>{zh?"AI 已暂停 · 本次运行保留密钥，点 AI 模式恢复":"AI paused · Key in memory until you quit. Select AI to resume."}</>:
      onMode ? (zh?"核对原文和材料覆盖率，不调用 AI。":"Check source excerpts and coverage locally. No AI calls.")
        : (zh?"文件在本机处理，无需密钥。每次导入一家公司的材料。":"Processed locally. One company per import. No key required.")}
    </div>
    {(rt?.pausedModel||active)&&<button type="button" disabled={disabled} onClick={()=>{
      if(rt&&confirm(zh?"清除本次运行的密钥并使用离线模式？":"Forget the key and switch to offline mode?"))
        void apply(()=>vcApi.saveRuntimeConfig({provider:"local",pdfVisionMode:"off",revision:rt.revision}))
    }}>{zh?"清除密钥":"Forget key"}</button>}
    <button type="button" disabled={disabled} onClick={setup}><Settings size={15}/>{zh?"模型与密钥":"Model & key"}</button>
    {error&&!edit&&<div role="alert">{error}</div>}
    {edit&&<Setup cfg={edit} zh={zh} busy={busy} error={error} close={()=>{open(undefined);fail("")}} apply={apply}/>}
  </div>
}

const endpoints={openai:"https://api.openai.com/v1",anthropic:"https://api.anthropic.com"}
function Setup({cfg,zh,busy,error,close,apply}:{cfg:RuntimeConfigDto;zh:boolean;busy:boolean;error:string;close:()=>void;apply:(fn:()=>Promise<RuntimeConfigDto>)=>Promise<void>}){
  const ref=useRef<HTMLDialogElement>(null)
  const [provider,choose]=useState<keyof typeof endpoints>(cfg.provider==="anthropic"?"anthropic":"openai")
  const [model,setModel]=useState(provider==="openai"?OPENAI_MODEL:cfg.hasApiKey?cfg.model:"")
  const [base,setBase]=useState(cfg.hasApiKey?cfg.baseUrl:endpoints[provider])
  const [key,setKey]=useState("")
  const same=cfg.hasApiKey&&cfg.provider===provider&&cfg.baseUrl===base.trim()
  useEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close()},[])
  return <dialog ref={ref} aria-labelledby="pd-model-title" onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <form onSubmit={e=>{
      e.preventDefault()
      if(busy||!model.trim()||!base.trim()||(!same&&!key.trim()))return
      void apply(async()=>{
        const saved=await vcApi.saveRuntimeConfig({revision:cfg.revision,provider,apiKey:key.trim()||undefined,model:provider==="openai"?OPENAI_MODEL:model.trim(),baseUrl:base.trim(),pdfVisionMode:same?cfg.pdfVisionMode:"off"})
        setKey("")
        if(saved.provider!==provider||!saved.hasApiKey)throw Error(zh?"服务端未确认启用指定模型。":"Server did not confirm the requested provider.")
        return saved
      })
    }}>
      <div><h2 id="pd-model-title">{zh?"配置 AI 模式":"Set up AI mode"}</h2><button type="button" disabled={busy} onClick={close} aria-label={zh?"关闭":"Close"}><X size={18}/></button></div>
      <p>{zh?"导入时，AI 会逐份识别材料并按公司、轮次分组。启用本身不发送文件，也不验证连接。":"Review documents by company and round. Setup does not send files or test the connection."}</p>
      <label>{zh?"模型服务":"Provider"}<select value={provider} onChange={e=>{
        const p=e.target.value as keyof typeof endpoints
        choose(p);setBase(endpoints[p]);setModel(p==="openai"?OPENAI_MODEL:"");setKey("")
      }}><option value="openai">{zh?"OpenAI 或兼容服务":"OpenAI or compatible"}</option><option value="anthropic">Anthropic</option></select></label>
      <label>{zh?"服务地址":"Base URL"}<input required type="url" autoComplete="off" value={base} onChange={e=>{setBase(e.target.value);setKey("")}}/></label>
      <label>{zh?"模型 ID":"Model ID"}{provider==="openai"&&(zh?"（固定）":" (fixed)")}<input required autoComplete="off" readOnly={provider==="openai"} placeholder={zh?"填写你有权限使用的模型 ID":"Enter an available model ID"} value={provider==="openai"?OPENAI_MODEL:model} onChange={e=>setModel(e.target.value)}/></label>
      <label>API Key<input required={!same} type="password" autoComplete="off" placeholder={same?(zh?"留空沿用当前密钥":"Leave empty to keep key"):(zh?"只保存在本次运行的内存里":"In memory for this session only")} value={key} onChange={e=>setKey(e.target.value)}/></label>
      <p>{zh?"请核对服务地址。密钥仅在本次运行保留，导入前会请你确认发送，费用由你的 API 账户承担。":"Check the endpoint. The key stays in memory until shutdown. Confirm before sending imports. API fees apply."}</p>
      {cfg.pausedModel&&<p>{zh?"保存将替换暂停的配置。":"Saving replaces the paused setup."}</p>}
      {same&&cfg.pdfVisionMode!=="off"&&<p>{zh?"当前已开启 PDF 识图，页面图片可能发送至此服务。":"PDF vision is enabled. Page images may be sent."}</p>}
      {error&&<div role="alert">{error}</div>}
      <footer><button type="button" onClick={close} disabled={busy}>{zh?"取消":"Cancel"}</button><button type="submit" disabled={busy||!model.trim()||!base.trim()||(!same&&!key.trim())}>{zh?"启用 AI 模式":"Enable AI mode"}</button></footer>
    </form>
  </dialog>
}
