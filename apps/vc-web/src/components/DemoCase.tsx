import { useCallback, useEffect, useState } from "react";
import { ArrowRight, EyeOff, FileUp, Globe, RotateCcw } from "lucide-react";
import { vcApi } from "../api";
import type { Locale } from "../i18n";
import { DealWorkspace } from "./DealWorkspace";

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
  return <section className="welcome-pair" aria-label={zh ? "开始使用" : "Get started"}>
    <article className="case-cover">
      <div className="case-caption"><span>DEMO</span> SEED &nbsp; / &nbsp; B2B AI
        <button type="button" onClick={hide}><EyeOff size={14}/>{zh ? "隐藏示例" : "Hide demo"}</button>
      </div>
      <h2>{zh ? "澄川云服" : "Chengchuan Cloud"}</h2>
      <p>{zh ? "点开月收入曲线核对原件，试算持股，再用财务说明复核 ARR。" :
        "Trace MRR to the original deck, model ownership and reconcile the ARR figures."}</p>
      <div className="case-stats">
        <div><small>{zh ? "9 月 MRR" : "SEP MRR"}</small>$80k</div>
        <div><small>{zh ? "10 月 MRR" : "OCT MRR"}</small>$90k</div>
        <div><small>{zh ? "11 月 MRR" : "NOV MRR"}</small>$100k</div>
      </div>
      <a className="case-cta" href={zh ? "/demo" : "/demo?lang=en"}>{zh ? "体验演示案例" : "Explore demo"} <ArrowRight size={17}/></a>
      <small>{zh ? "虚构项目 · 无需密钥 · 不计入项目库" : "Fictional deal · No API key · Separate from your pipeline"}</small>
    </article>
    <article className="own-cover">
      <div className="case-caption"><FileUp size={18}/> {zh ? "我的工作区" : "YOUR WORKSPACE"}</div>
      <h2>{zh ? "分析自己的项目" : "Analyze your own deal"}</h2>
      <p>{zh ? "拖入商业计划书或财报，确认公司和轮次后创建项目。" : "Drop a deck or filing here, then confirm the company and round."}</p>
      <div className="case-formats">PDF &nbsp; PPTX &nbsp; DOCX &nbsp; XLSX &nbsp; CSV &nbsp; MD &nbsp; TXT</div>
      <button type="button" className="case-cta" onClick={choose} disabled={reading}>
        {reading ? (zh ? "正在读取…" : "Reading…") : (zh ? "选择文件" : "Choose file")} <FileUp size={16}/>
      </button>
      <small>{zh ? "资料保存在本机 · 建议使用公开或脱敏材料" : "Stored locally · Use public or redacted documents"}</small>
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
  const leave = () => location.assign(zh ? "/" : "/?lang=en");
  return <main className="demo-stage">
    <header className="demo-line">
      <b>ProofDeck <span>DEMO</span></b>
      <div>{zh ? "虚构案例 · 模拟基金投中国 B2B AI 种子轮，单笔 100–200 万美元 · 重启清空" : "Fictional fund · China / Seed / B2B AI · $1–2M cheques · Resets on restart"}</div>
      <button type="button" onClick={() => {
        const url = new URL(location.href);
        if (zh) url.searchParams.set("lang","en"); else url.searchParams.delete("lang");
        history.replaceState(null,"",url);
        setLocale(zh ? "en" : "zh");
      }}><Globe size={14}/> {zh ? "EN" : "中文"}</button>
      {id && <button type="button" disabled={busy} onClick={() => {
        if (confirm(zh ? "恢复此演示案例？所有标签页的演示修改将被清除。自己的项目不受影响。" :
          "Reset the demo across all tabs? This discards demo edits only. Your own deals stay unchanged.")) void open(id);
      }}><RotateCcw size={14}/> {zh ? "恢复案例" : "Reset demo"}</button>}
      <button type="button" onClick={leave}>{zh ? "退出演示" : "Exit demo"} <ArrowRight size={14}/></button>
    </header>
    {failure && <p className="banner-error" role="alert">{zh ? "案例未能加载或已在别处重置。" : "Demo unavailable or reset in another tab."}
      <button type="button" className="btn-secondary" onClick={() => void open()}>{zh ? "重新打开" : "Reopen"}</button></p>}
    {busy ? <p role="status" className="case-wait">{zh ? "正在读取示例 PDF，建立原文索引…" : "Reading the deck and indexing original pages…"}</p>
      : id && !failure ? <DealWorkspace key={id} locale={locale} dealId={id} onBack={leave} onMutated={noRefresh} /> : null}
  </main>;
}
const noRefresh = async () => {};
