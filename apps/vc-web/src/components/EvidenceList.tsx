import { useMemo, useState } from "react";
import type { EvidenceItem } from "../api";
import { decodeEntities, evidenceLabel, sourceLabel } from "../text";
import { normalizeEvidence } from "../evidence-search";

const batchSize = 50;
const pdfPage = (ev: EvidenceItem) => ev.locationType === "page" ? ev.locationValue.replace(/^page:/i, "") : "";

// Map the normalized match back into the source string so a late match is visible
// and the excerpt keeps the document's original punctuation and amounts.
function excerpt(text: string, query: string) {
  if (!query) return text.length > 180 ? text.slice(0, 180) + "…" : text;
  const at = normalizeEvidence(text).indexOf(query);
  if (at < 0) return text.slice(0, 180);
  let start = 0, end = 0, length = 0;
  for (const char of text) {
    if (length <= at) start = end;
    length += normalizeEvidence(char).length;
    end += char.length;
    if (length >= at + query.length) break;
  }
  const left = Math.max(0, start - 65), right = Math.max(left + 180, end + 35);
  return <>{left > 0 && "…"}{text.slice(left, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end, right)}{right < text.length && "…"}</>;
}

export function EvidenceList({ items, zh, onInspect }: {
  items: EvidenceItem[]; zh: boolean; onInspect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [material, setMaterial] = useState("");
  const [page, setPage] = useState("");
  const [batch, setBatch] = useState(0);
  const index = useMemo(() => {
    const materials = new Map<string, string>();
    const rows = items.map(item => {
      materials.set(item.materialId, item.materialTitle);
      const text = decodeEntities(item.quotedText);
      return { item, text, page: pdfPage(item), search: normalizeEvidence(text) };
    });
    return { materials, rows };
  }, [items]);
  const source = index.materials.has(material) ? material : "";
  const hasPages = index.rows.some(r => r.page && (!source || r.item.materialId === source));
  const needle = normalizeEvidence(query);
  const pageNo = hasPages ? page.trim().normalize("NFKC") : "";
  const results = useMemo(() => index.rows.filter(r =>
    (!source || r.item.materialId === source) && (!pageNo || r.page === pageNo) && (!needle || r.search.includes(needle))
  ), [index, source, pageNo, needle]);
  const current = Math.min(batch, Math.max(0, Math.ceil(results.length / batchSize) - 1));
  const from = current * batchSize, to = Math.min(from + batchSize, results.length);
  const filtered = Boolean(query || source || pageNo);
  const searchLabel = zh ? "搜索原文或金额" : "Find text or amount";
  return <>
    {(items.length > 8 || hasPages || filtered) && <>
      <div className="ev-filters">
        <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
          onChange={e => { setQuery(e.target.value); setBatch(0); }} />
        {hasPages && <input type="text" inputMode="numeric" aria-label={zh ? "页码" : "Page"} placeholder={zh ? "页码" : "Page"}
          value={page} onChange={e => { setPage(e.target.value); setBatch(0); }} />}
        {index.materials.size > 1 && <select aria-label={zh ? "筛选文件" : "Filter by file"} value={source}
          onChange={e => { setMaterial(e.target.value); setPage(""); setBatch(0); }}>
          <option value="">{zh ? "全部文件" : "All files"}</option>
          {[...index.materials].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>}
      </div>
      <div className="ev-pagination">
        <span aria-live="polite">{results.length === 0 ? (zh ? "未找到匹配的原文" : "No matching excerpts")
          : results.length <= batchSize ? (zh ? `共 ${results.length} 个片段` : `${results.length} result(s)`)
          : (zh ? `第 ${from + 1}–${to} 条，共 ${results.length} 条` : `${from + 1}–${to} of ${results.length}`)}</span>
        {filtered && <button className="btn-text" type="button" onClick={() => { setQuery(""); setPage(""); setMaterial(""); setBatch(0); }}>{zh ? "清除筛选" : "Clear"}</button>}
        {results.length > batchSize && <>
          <button type="button" className="btn-secondary" disabled={!current} onClick={() => setBatch(current - 1)}>{zh ? "上一批" : "Previous"}</button>
          <button type="button" className="btn-secondary" disabled={to >= results.length} onClick={() => setBatch(current + 1)}>{zh ? "下一批" : "Next"}</button>
        </>}
      </div>
    </>}
    <div className="ev-list" key={JSON.stringify([source, pageNo, needle, current])}>
      {results.slice(from, to).map(({ item, text }) =>
        <button key={item.id} type="button" className="ev-row" onClick={() => onInspect(item.id)}>
          <div className="ev-row-meta">
            <span>{sourceLabel(item.materialTitle, item.locationValue, zh)}</span>
            <span className={"pill " + (item.evidenceType === "verified_fact" && !item.publicLead ? "pill-proceed" : "pill-neutral")}>{evidenceLabel(item, zh)}</span>
          </div>
          <p>{excerpt(text, needle)}</p>
        </button>)}
    </div>
  </>;
}
