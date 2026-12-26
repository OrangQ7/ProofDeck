import { useState, useRef, useEffect } from "react";
import { ArrowLeft, Download, FileText, Plus, Trash2, X } from "lucide-react";
import { describe, display, question, memo, type Check, type DocumentText } from "./file-check";
import { readDocument } from "./public-files";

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

export function FileReview({zh}:{zh:boolean}) {
  const [files,setFiles] = useState<DocumentText[]>([]);
  const [checks,setChecks] = useState<Check[]>([]);
  const [busy,setBusy] = useState("");
  const [error,setError] = useState("");
  const [questions,setQuestions] = useState<Record<string,string>>({});
  const [note,setNote] = useState("");
  const [tab,setTab] = useState(0);
  const [selected,setSelected] = useState(0);
  const [drag,setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  const dirty = files.length > 0 || Boolean(note);
  const gaps = checks.filter(g=>g.gap);
  const title = zh ? "核对我的材料" : "Check my files";
  const discard = zh ? "清空当前材料和记录？" : "Clear these documents and notes?";
  const report = () => memo(files,checks,questions,note,zh);
  useEffect(()=>{ document.title = title + " · ProofDeck"; },[title]);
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
    try {
      if (added.length + next.length > 8 || [...next,...added].reduce((n,f)=>n+f.size,0) > 32*1024*1024) {
        throw Error(zh?"每次最多核对 8 份文件，合计不超过 32 MiB。":"Use up to 8 files totalling at most 32 MiB.");
      }
      for (const file of added) {
        if (next.some(f=>f.name===file.name)) throw Error(file.name + (zh ? " 已在列表中，请先移除或重命名。" : " is already in the list. Remove or rename it first."));
        setBusy((zh ? "正在读取 " : "Reading ") + file.name);
        try {
          next.push({name:file.name, size:file.size, rows:await readDocument(file,zh)});
        } catch (err) { throw Error(file.name + " · " + (err as Error).message); }
      }
      setBusy(zh ? "正在核对数字…" : "Checking figures…");
      const result = next.length ? await analyze(next,zh) : [];
      setFiles(next);
      setChecks(result);
      setSelected(0);
      setQuestions(prev => Object.fromEntries(result.filter(g=>g.gap && g.key in prev).map(g=>[g.key,prev[g.key]])));
      if (!next.length) setNote("");
      setTab(result.length && !result[0].gap ? 1 : 0);
    } catch(err) { setError((err as Error).message); }
    finally { setBusy(""); working.current=false; }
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
      <a href={"?lang="+(zh?"en":"zh")}>{zh?"English":"中文"}</a>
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
    {!files.length&&<section className="pf-example">
      <h2>{zh?"想先试一组文件？":"Need a pair of documents?"}</h2>
      <p>{zh?"下载两份虚构的项目材料，一起拖入上方区域。核对第 2 页的 ARR 和财务说明。":"Download both fictional files, then drop them together above. Compare the ARR on page 2 with the finance note."}</p>
      {["Seed","Finance"].map((kind,i)=><a key={kind} href={"/cases/"+(zh?"Chengchuan":"Brackenfield")+"-"+kind+".pdf"} download>
        <Download size={15}/>{(zh?["商业计划书","财务说明"]:["Pitch deck","Finance note"])[i]} · PDF</a>)}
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
                <span>{row.filename} · {row.location}</span>
                <blockquote>{row.text}</blockquote>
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
