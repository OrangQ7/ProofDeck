import { useLayoutEffect, useRef, useState } from "react";
import { vcApi, type EvidenceItem, type OriginalPdfPage } from "../api";

import { normalizeEvidence as normalize, matchesSourceLine } from "../evidence-search";

export function OriginalPage({ item, zh }: { item: EvidenceItem; zh: boolean }) {
  const [page, setPage] = useState<OriginalPdfPage | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "open" | "error">("idle");
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(false);
  const [matchIndex, setMatchIndex] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const open = async () => {
    if (state === "open") { setState("idle"); setPage(null); return; }
    setState("loading");
    try {
      if (!page) setPage(await vcApi.originalPdfPage(item.id));
      setState("open");
    } catch { setState("error"); }
  };
  const needle = normalize(query);
  const hits = page?.lines.filter(line => matchesSourceLine(item.quotedText,line.text,needle)) ?? [];
  const active = Math.min(matchIndex, Math.max(0, hits.length - 1));
  const selected = hits[active];
  const center = selected && selected.top + selected.height / 2;
  // Only scroll the PDF viewport, never jump the drawer or the document underneath it.
  useLayoutEffect(() => {
    const box = viewport.current, img = image.current;
    if (!box || !img || center == null) return;
    const reveal = () => {
      if (img.clientHeight) box.scrollTop = img.clientHeight * center - box.clientHeight / 2;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(img);
    observer.observe(box);
    reveal();
    return () => observer.disconnect();
  }, [center, state, needle, zoom, active]);
  const move = (offset: number) => {
    if (hits.length) setMatchIndex((active + offset + hits.length) % hits.length);
  };
  return <section style={{ marginBottom: 12 }}>
    <button type="button" className="btn-secondary" onClick={() => void open()} disabled={state === "loading"}>
      {state === "loading" ? (zh ? "读取原页…" : "Loading…") : state === "open" ? (zh ? "收起原页" : "Close page")
        : (zh ? `查看 PDF 原件 · 第 ${item.locationValue} 页` : `View original PDF · page ${item.locationValue}`)}
    </button>
    {state === "error" && <p role="alert">{zh ? "无法读取此版本的原页，请检查原文件和存储权限。" : "Page unavailable. Check the original and storage permissions."}</p>}
    {state === "open" && page && <>
      <div className="pdf-tools" style={{ margin: "12px 0 6px" }}>
        <input type="search" value={query} aria-label={zh ? "在本页查找" : "Find on this page"}
          onChange={e => { setQuery(e.target.value); setMatchIndex(0); }}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); move(e.shiftKey ? -1 : 1); } }}
          placeholder={zh ? "在本页查找科目或金额" : "Find a row or amount"} />
        {hits.length > 1 && <>
          <button type="button" className="btn-secondary" onClick={() => move(-1)}>{zh ? "上一处" : "Previous"}</button>
          <button type="button" className="btn-secondary" onClick={() => move(1)}>{zh ? "下一处" : "Next"}</button>
        </>}
        <button type="button" className="btn-secondary" onClick={() => setZoom(!zoom)}>{zoom ? "100%" : "180%"}</button>
      </div>
      <div aria-live="polite" className="muted-copy" style={{ fontSize: 12, marginBottom: 6 }}>
        {page.pageNo} / {page.pageCount} · {hits.length
          ? zh ? `第 ${active + 1} 处，共 ${hits.length} 处匹配，请对照原件核实` : `Match ${active + 1} of ${hits.length}, check the original`
          : zh ? "未匹配到文本行，请直接核对原页" : "No text match. Review the original page."}
      </div>
      <div ref={viewport} style={{ overflow: "auto", maxHeight: "62vh", border: "1px solid #ddd" }}>
        <div style={{ position: "relative", width: zoom ? "180%" : "100%" }}>
          <img ref={image} onError={() => { setPage(null); setState("error"); }} style={{ display: "block", width: "100%" }} src={`data:image/png;base64,${page.png}`} alt={item.materialTitle + " · " + page.pageNo} />
          {hits.map((line, i) => <div key={i} data-active={i === active} style={{ position: "absolute", left: 0, right: 0, top: line.top * 100 + "%", height: line.height * 100 + "%", background: i === active ? "rgba(255,175,0,.36)" : "rgba(255,192,0,.15)", boxShadow: i === active ? "inset 3px 0 #ab6400" : undefined, pointerEvents: "none" }} />)}
        </div>
      </div>
    </>}
  </section>;
}
