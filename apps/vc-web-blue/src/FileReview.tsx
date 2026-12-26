import { useState, useRef, useEffect } from "react";
import { ArrowLeft, Download, FileText, Plus, Trash2, X } from "lucide-react";
import { describe, display, question, memo, sourceLocation, type Check, type DocumentText } from "./file-check";
import { appendDocuments } from "./public-files";

function analyze(files:DocumentText[],zh:boolean) {
  return new Promise<Check[]>((resolve,reject) => {
    const worker = new Worker(new URL("./field-worker.ts",import.meta.url),{ type:"module" });
    const stop = () => { clearTimeout(timer); worker.terminate(); };
    const fail = () => {
      stop();
      reject(new Error(zh ? "未完成核对，请拆分文件后重试。" : "Review interrupted. Split large files and try again."));
    };
    const timer = setTimeout(fail, 30000);
    worker.onerror = fail;
    worker.onmessage = ({data}) => {
      stop();
      if (data.error) reject(new Error(data.error));
      else resolve(data.checks);
    };
    worker.postMessage({ files, zh });
  });
}

export function FileReview({zh:initialZh}:{zh:boolean}) {
  const [zh,setZh] = useState(initialZh);
  const [files,setFiles] = useState<DocumentText[]>([]);
  const [checks,setChecks] = useState<Check[]>([]);
  const [busy,setBusy] = useState("");
  const [error,setError] = useState("");
  const [skipped,setSkipped] = useState<string[]>([]);
  const [questions,setQuestions] = useState<Record<string,string>>({});
  const [note,setNote] = useState("");
  const [tab,setTab] = useState(0);
  const [selected,setSelected] = useState(0);
  const [drag,setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  const dirty = files.length > 0 || Boolean(note) || Boolean(busy);
  const gaps = checks.filter(g=>g.gap);
  const title = zh ? "核对我的材料" : "Check my files";
  const discard = zh ? "清空当前材料和记录？" : "Clear these documents and notes?";
  const report = () => memo(files,checks,questions,note,zh);
  useEffect(()=>{
    document.title = title + " · ProofDeck";
    document.documentElement.lang = zh ? "zh-CN" : "en";
    const url = new URL(window.location.href);
    url.searchParams.set("lang",zh ? "zh" : "en");
    window.history.replaceState(window.history.state,"",url);
  },[title,zh]);
  useEffect(()=>{
    if (!dirty) return;
    const confirm = (e:BeforeUnloadEvent) => {e.preventDefault(); e.returnValue=true;};
    window.addEventListener("beforeunload", confirm);
    return ()=>window.removeEventListener("beforeunload",confirm);
  },[dirty]);

  async function change(next:DocumentText[],added:File[]) {
    if (working.current) return;
    working.current = true;
    setError("");
    setSkipped([]);
    try {
      const batch = await appendDocuments(next,added,zh,name=>setBusy((zh ? "正在读取 " : "Reading ") + name));
      if (added.length && batch.files.length === next.length) { setSkipped(batch.skipped); return; }
      next = batch.files;
      setBusy(zh ? "正在核对数字…" : "Checking figures…");
      const result = next.length ? await analyze(next,zh) : [];
      setSkipped(batch.skipped);
      setFiles(next);
      setChecks(result);
      setSelected(0);
      setQuestions(prev => Object.fromEntries(result.filter(g=>g.gap && g.key in prev).map(g=>[g.key,prev[g.key]])));
      if (!next.length) setNote("");
      setTab(result.length && !result[0].gap ? 1 : 0);
    } catch(err) { setError((err as Error).message); }
    finally { setBusy(""); working.current=false; }
  }

  const samples = ["Seed","Finance"].map(kind=>(zh?"Chengchuan":"Brackenfield")+"-"+kind+".pdf");
  async function tryExample() {
    if (working.current || files.length) return;
    working.current=true;
    setError("");
    setBusy(zh?"正在打开两份示例…":"Opening both documents…");
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(), 15000);
    let pair:File[];
    try {
      pair = await Promise.all(samples.map(async name=>{
        const response = await fetch("/cases/"+name,{signal:controller.signal});
        if (!response.ok) throw Error();
        return new File([await response.blob()],name,{type:"application/pdf"});
      }));
    } catch {
      setError(zh?"示例加载失败，请重试或直接选择自己的文件。":"Could not open the examples. Retry or choose your own documents.");
      setBusy("");
      return;
    } finally {
      clearTimeout(timeout);
      controller.abort();
      working.current=false;
    }
    await change([],pair);
  }

  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([report()],{type:"text/plain;charset=utf-8"}));
    link.download = "ProofDeck-IC.txt";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  return <main className="pd-file" lang={zh?"zh-CN":"en"}>
    <header>
      <a href={zh?"/cn":"/en"}><ArrowLeft size={16}/> ProofDeck</a>
      <span>{zh ? "浏览器本地核对" : "In-browser review"}</span>
      <button className="site-language" disabled={!!busy} type="button" lang={zh?"en":"zh-CN"} onClick={()=>setZh(!zh)}>{zh?"English":"中文"}</button>
    </header>
    <h1>{title}</h1>
    <p>{zh?"选同一家公司的 BP 和财务材料，对照数字和原文，整理补件问题。":"Compare the pitch deck with supporting documents, trace the figures and draft follow-up questions."}</p>
    <div className="pf-privacy">{zh?"文件只在此页面处理。刷新或关闭前请先导出简报。":"Your files stay in this tab. Export the memo before you reload or close it."}</div>
    <input hidden ref={input} type="file" multiple accept=".pdf,.txt,.md,.csv,.docx,.xlsx,.pptx" disabled={!!busy}
      onChange={e=>{ const list=Array.from(e.target.files??[]);e.target.value="";if(list.length) void change([...files],list); }}/>
    <button className="pf-drop" data-drag={drag} data-small={!!files.length} disabled={!!busy}
      onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)}
      onDrop={e=>{e.preventDefault();setDrag(false);if(e.dataTransfer.files.length) void change([...files],Array.from(e.dataTransfer.files))}}
      onClick={()=>input.current?.click()}>
      <strong><Plus size={20}/>{busy || (files.length ? zh?"添加材料":"Add files" : zh?"选择文件，或直接拖到这里":"Choose files or drop them here")}</strong>
      <span>{zh?"文字版 PDF、Word、PPT、Excel、TXT、MD、CSV":"Text PDFs, DOCX, PPTX, XLSX, TXT, MD, CSV"} · {zh?"最多 8 份，每份 12 MiB，总计 32 MiB":"8 files · 12 MiB each · 32 MiB total"}</span>
    </button>
    {error&&<p role="alert">{error}</p>}
    {!!skipped.length&&<p role="status">{zh?"已跳过内容相同的文件 · ":"Skipped duplicate files · "}{skipped.join(zh?"、":", ")}</p>}
    {!files.length&&<section className="pf-example">
      <h2>{zh?"先用示例试一次":"Try the sample files"}</h2>
      <p>{zh?"对照一家虚构公司的商业计划书和财务说明，看看两份材料里的 ARR 相差多少。":"Check the ARR in a fictional company’s pitch deck against its finance note."}</p>
      <div className="pf-actions">
      <button className="btn-secondary pf-try" type="button" disabled={!!busy} onClick={tryExample}>{zh?"直接核对两份示例":"Compare both PDFs"} →</button>
      {samples.map((name,i)=><a key={name} href={"/cases/"+name} download>
        <Download size={15}/>{(zh?["商业计划书","财务说明"]:["Pitch deck","Finance note"])[i]} · PDF</a>)}
      </div>
    </section>}
    {!!files.length&&<>
      <section className="pf-files">
        {files.map(f=><div key={f.name}><FileText size={15}/><span>{f.name}</span>
          <button disabled={!!busy} aria-label={(zh?"移除 ":"Remove ")+f.name}
            onClick={()=>{if(window.confirm(zh?"移除此文件并重新核对？":"Remove this file and rerun the comparison?"))void change(files.filter(item=>item!==f),[])}}><X size={15}/></button>
        </div>)}
        <button disabled={!!busy} onClick={()=>{if(window.confirm(discard))void change([],[])}}><Trash2 size={15}/>{zh?"清空":"Clear"}</button>
      </section>
      <nav>{[zh?"冲突与补件":"Differences",zh?"数字与原文":"Sources",zh?"IC 简报":"IC memo"].map((name,i)=>
        <button key={i} aria-current={i===tab?"page":undefined} onClick={()=>{setTab(i);setSelected(0)}}>{name}{i<2&&<small>{i?checks.length:gaps.length}</small>}</button>)}</nav>
      {tab===2 ? <section className="pf-memo"><label>{zh?"核查意见":"Review notes"}
        <textarea value={note} onChange={e=>setNote(e.target.value)} placeholder={zh?"哪些问题会影响你的判断？":"What still needs to be verified?"}/></label>
        <button className="btn-primary" onClick={download}><Download size={15}/>{zh?"导出简报":"Export memo"}</button>
        <pre>{report()}</pre>
      </section> : <>
        <p className="pf-hint">{zh?"按指标、期间和单位匹配可读文本。范围、币种和表格识别请对照原件复核。":"Checks compare readable figures by metric, period and unit. Verify scope, currency and table extraction against the originals."}</p>
        {!(tab ? checks : gaps).length ? <p role="status">{!checks.length ? (zh?"未提取到可核对的数字，请检查原文或补充材料。":"No figures extracted. Check the source text or add another document.") :
          files.length<2?(zh?"再添加一份材料即可对照。":"Add a second document to compare.") :
          zh?"未识别到同期间、同单位的跨文件差异。请在「数字与原文」中人工核查。":"No comparable differences flagged. Inspect the Sources tab for unpaired figures."}</p>
          : <div className="pf-checks">
            <aside>{(tab ? checks : gaps).map((group,i)=><button key={group.key} aria-pressed={i===selected} onClick={()=>setSelected(i)}>{describe(group,zh)}</button>)}</aside>
            {[(tab?checks:gaps)[selected]].map(g=>g&&<article key={g.key}>
              <h2>{describe(g,zh)}</h2>
              {g.figures.map((row,i)=><div className="pf-row" key={i}>
                <strong>{display(row.value)}</strong>
                <span>{row.filename} · {sourceLocation(row.location,zh)}</span>
                <blockquote>{row.header && <>{row.header}<br/></>}{row.text}</blockquote>
              </div>)}
              {g.gap && <label>{zh?"补件问题 · 将写入简报":"Follow-up request · included in memo"}
                <textarea value={questions[g.key]??question(g,zh)} onChange={e=>setQuestions({...questions,[g.key]:e.target.value})}/>
              </label>}
              <button className="btn-secondary" onClick={()=>setTab(2)}>{zh?"查看 IC 简报":"Review IC memo"} →</button>
            </article>)}
          </div>}
      </>}
    </>}
  </main>;
}
