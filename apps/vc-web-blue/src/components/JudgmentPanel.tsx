import { createContext, useContext, useEffect, useState } from "react";
import { useActor } from "../actor";
import { vcApi as api, type DdWorkflowDto, type JudgmentIcImpact, type JudgmentPriceImpact, type JudgmentStatus, type JudgmentSubjectDto } from "../api";
import { icImpactLabel, judgmentStatusLabel, newerFigures, noteSummary, priceImpactLabel, subjectTitle } from "../judgment-display";
import { ArrowRight, FilePlus2, PenLine } from "lucide-react";
import { ProofFigure, SourceLine } from "./ProofFigure";
import { evidenceStory, type StorySource } from "../evidence-story";
import { focusQuote, formatFigure, sourceLabel } from "../text";

export const ReviewEvidence = createContext<(id:string)=>boolean>(()=>false);
type Act = (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>;
const small = { fontSize: 12, color: "var(--muted)" } as const;

/**
 * "What changed our judgment?" — per conflicted figure: the original statements with citations, the analyst's
 * verification so far, the effect on IC / price, and the next request. Recording never picks a figure, edits the
 * original claims or lifts the gate; that still goes through conflict rulings and the designated reviewer.
 */
const REQUEST_STATUS_ZH: Record<string, string> = { not_requested: "未发送", requested: "已发送", received: "已收到", verified: "已核实", discrepancy: "有出入", not_applicable: "不适用" };

/** Emphasize a literal numeric match only. Never rewrite the cited text or infer a conversion from a rounded figure. */
export function markedFigure(quote:string,value:string|number|null|undefined) {
  const raw=String(value??"").trim().match(/^([+-]?[\d,]+(?:\.\d+)?)(?:\s*(.*))?$/);
  if(!raw) return quote;
  const n=Number(raw[1].replace(/,/g,""));
  if(!Number.isFinite(n)) return quote;
  const pct=/^(?:%|percent)/i.test(raw[2]||"");
  const money=/^(?:CNY|USD|RMB|GBP|EUR|SGD|HKD|JPY)\b/i.test(raw[2]||"");
  const hits=[...quote.matchAll(/(?<![\d.,])([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*(万|亿|[kmb]\b|[%％]))?(?![\d]|[.]\d)/gi)].filter(m=>{
    const unit=(m[2]||"").toLowerCase();
    if(pct!==/[%％]/.test(unit))return false;
    if(money && !unit && /^[年\-\/]/.test(quote.slice((m.index??0)+m[0].length))) return false;
    const scale=unit==="万"?1e4:unit==="亿"?1e8:unit==="k"?1e3:unit==="m"?1e6:unit==="b"?1e9:1;
    return Number(m[1].replace(/,/g,""))*scale===n;
  });
  const hit=hits[0];
  if(hits.length!==1||!hit||hit.index==null)return quote;
  return <>{quote.slice(0,hit.index)}<mark>{hit[0]}</mark>{quote.slice(hit.index+hit[0].length)}</>;
}

export function JudgmentSubject({ subject, data, zh, busy, act, dealId, onFocusRequest, onOpenTool, onMemo, active }: {
  subject: JudgmentSubjectDto; data: DdWorkflowDto; zh: boolean; busy: boolean; act: Act; dealId: string;
  onFocusRequest: (itemKey: string) => void; onOpenTool?: (tool: "valuation") => void;
  onMemo?:()=>void;active:boolean
}) {
  const story=evidenceStory(subject,zh);
  const openSource=(row:StorySource)=>{
    if(row.src.evidenceId && inspect(row.src.evidenceId)) return;
    setFull(prev=>prev===row.src.claimId ? null : row.src.claimId);
  };
  const [actor] = useActor(zh);
  const inspect = useContext(ReviewEvidence);
  const [full, setFull] = useState<string|null>(null);
  const linked = data.requests.find((r) => r.id === subject.latest?.drlItemId) ?? data.requests.find((r) => r.itemKey === subject.key);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    status: "unverified" as JudgmentStatus, finding: "", verifiedValue: "", evidenceIds: [] as string[],
    icImpact: (subject.latest?.icImpact ?? "defer_ic") as JudgmentIcImpact, priceImpact: (subject.latest?.priceImpact ?? "no_change") as JudgmentPriceImpact, nextStep: "", drlItemId: linked?.id ?? "", author: actor,
  });
  useEffect(() => {
    setForm((cur) => (cur.author ? cur : { ...cur, author: actor }));
  }, [actor]);
  const verified = form.status === "verified";
  const effectiveAuthor = form.author.trim() || actor;
  const openRequests = data.requests.filter((r) => r.status !== "verified" && r.status !== "not_applicable");
  const drlItemId = openRequests.some(r => r.id === form.drlItemId) ? form.drlItemId : "";
  const received = (subject.receivedEvidence ?? []).filter(e => !subject.sources.some(s => s.evidenceId === e.evidenceId));
  const evidenceIds = form.evidenceIds.filter(id => subject.sources.some(s => s.evidenceId === id) || received.some(e => e.evidenceId === id));
  const canSave = Boolean(effectiveAuthor && form.finding.trim()
    && (verified ? form.verifiedValue.trim() && evidenceIds.length > 0 : form.nextStep.trim() || drlItemId));
  const newFigures = newerFigures(subject);
  const latest = subject.latest;
  const statusText = !subject.open ? (zh ? "已关闭" : "Closed")
    : !latest ? (zh ? "待核实" : "Unverified")
    : latest.evidenceWithdrawn || newFigures.length ? (zh ? "待重新核实" : "Recheck required")
    : latest.status === "verified" && !latest.independent ? (zh ? "暂用，待独立核实" : "Provisional")
    : judgmentStatusLabel(latest.status, zh);
  return (
    <article tabIndex={-1} id={`source-${subject.key}`} data-review-key={subject.key} className="review-subject proof-focus" hidden={!active}>
      <div className="proof-eyebrow" data-proof-anchor="">
        <span><i className="proof-sign" aria-hidden="true"/>{subjectTitle(subject,zh)}</span>
        <span data-open={subject.open}>{statusText}</span>
      </div>
      <h2>{story.question}</h2>
      <ProofFigure story={story} zh={zh} openSource={openSource}/>
      <p className="proof-note">{story.observation}</p>
      <div className="proof-sources">
        {story.sources.map(item=><SourceLine key={item.src.claimId} item={item} zh={zh} expanded={full===item.src.claimId}
          onRead={()=>openSource(item)} onExpand={()=>setFull(old=>old===item.src.claimId?null:item.src.claimId)}>
          {markedFigure(item.src.quote,item.src.value)}
        </SourceLine>)}
      </div>
      {subject.latest && <div className="analyst-note">{noteSummary(subject.latest, zh)}</div>}
      {newFigures.length ? <div style={{ fontSize: 13, marginTop: 4 }}><b>{zh ? "这条记录之后又有新数字：" : "New figures since this record: "}</b>{newFigures.join("、")}{zh ? "。需要重新核实。" : ". Verify again."}</div> : null}
      <div className="proof-actions">
        <div className="proof-next">
          <span>{zh?"核查材料":"Records to check"}</span>
          <strong>{subject.latest?.nextStep || story.next}</strong>
        </div>
        <div className="proof-cta">
          <button type="button" className="proof-edit" aria-expanded={open} onClick={()=>setOpen(!open)}>
            <PenLine size={15}/>{open?(zh?"收起记录":"Close record"):(zh?"记录核实进展":"Record progress")}
          </button>
          {linked ? <button type="button" className="proof-link linked-request" onClick={() => onFocusRequest(linked.itemKey)} title={zh?linked.titleZh:linked.titleEn}>
            <FilePlus2 size={15}/>{zh?"查看补件":"Request"}<span>{zh?(REQUEST_STATUS_ZH[linked.status] ?? linked.status):linked.status.replaceAll("_"," ")}</span>
          </button> : <button type="button" className="proof-link" onClick={()=>document.getElementById("request-log")?.scrollIntoView({block:"start"})}>
            <FilePlus2 size={15}/>{zh?"前往补件清单":"Go to requests"}
          </button>}
          {onMemo && <button type="button" className="proof-to-memo" onClick={onMemo}>{zh?"查看简报依据":"View in memo"}<ArrowRight size={15}/></button>}
        </div>
        {subject.latest?.priceImpact === "revisit_price" && onOpenTool ? (
          <button type="button" className="cite-chip" style={{ marginLeft: 6 }} onClick={() => onOpenTool("valuation")}>
            {zh ? "需重看出价 → 进入估值与敏感性" : "Price needs another look → Valuation"}
          </button>
        ) : null}
      </div>
      {subject.history.length > 1 ? (
        <details style={{ ...small, marginTop: 4 }}>
          <summary>{zh ? `更早的记录（${subject.history.length - 1}）` : `Earlier records (${subject.history.length - 1})`}</summary>
          <ul style={{ margin: "4px 0", paddingLeft: 18 }}>{subject.history.slice(1).map((n) => <li key={n.id}>{noteSummary(n, zh)}</li>)}</ul>
        </details>
      ) : null}
      {open ? (
        <form
          className="proof-editor" style={{ display: "grid", gap: 14, marginTop: 16 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSave || busy) return;
            void act(async () => {
              await api.ddRecordJudgment(dealId, {
                subjectKey: subject.key, status: form.status, finding: form.finding.trim(), icImpact: form.icImpact, priceImpact: form.priceImpact, author: effectiveAuthor,
                ...(verified ? { verifiedValue: form.verifiedValue.trim(), evidenceIds } : {}),
                ...(form.nextStep.trim() ? { nextStep: form.nextStep.trim() } : {}),
                ...(drlItemId ? { drlItemId } : {}),
              });
              setOpen(false);
            }, zh ? "已记录核实进展，原始数据与上会条件未变" : "Recorded. Original figures and the gate are unchanged.");
          }}
        >
          <label className="field-label"><span>{zh ? "核实状态" : "Verification"}</span>
            <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as JudgmentStatus })}>
              {(["unverified", "in_progress", "verified"] as const).map((s) => <option key={s} value={s}>{judgmentStatusLabel(s, zh)}</option>)}
            </select>
          </label>
          <label className="field-label"><span>{zh ? "核实到哪一步（看了什么、发现什么）" : "What was checked and found"}</span>
            <textarea rows={2} value={form.finding} onChange={(e) => setForm({ ...form, finding: e.target.value })} />
          </label>
          {verified ? (
            <>
              <label className="field-label"><span>{zh ? "采用的数值" : "Figure to use"}</span>
                <input value={form.verifiedValue} onChange={(e) => setForm({ ...form, verifiedValue: e.target.value })} />
              </label>
              <div style={small}>{zh ? "依据（至少勾选一条原文）。只勾创始人材料时，会记为“暂用值”，不算独立核实：" : "Evidence (tick at least one). Founder documents alone make the figure provisional:"}</div>
              {subject.sources.filter((s) => s.evidenceId).map((s) => (
                <label key={s.evidenceId} style={{ fontSize: 12 }}>
                  <input type="checkbox" checked={form.evidenceIds.includes(s.evidenceId!)}
                    onChange={(e) => setForm({ ...form, evidenceIds: e.target.checked ? [...form.evidenceIds, s.evidenceId!] : form.evidenceIds.filter((id) => id !== s.evidenceId) })} />
                  {" "}{formatFigure(s.value, zh)} · {sourceLabel(s.materialTitle, s.location, zh)}
                </label>
              ))}
              {received.map((e) => (
                <label key={e.evidenceId} style={{ fontSize: 12 }}>
                  <input type="checkbox" checked={form.evidenceIds.includes(e.evidenceId)}
                    onChange={(ev) => setForm({ ...form, evidenceIds: ev.target.checked ? [...form.evidenceIds, e.evidenceId] : form.evidenceIds.filter((id) => id !== e.evidenceId) })} />
                  {" "}{zh ? "补件资料" : "Received"} · {sourceLabel(e.materialTitle, e.location, zh)} · “{focusQuote(e.quote, null, 80)}”
                </label>
              ))}
            </>
          ) : <div style={small}>{zh ? "还没对账或核实时不能填写数值，原口径保持不变。" : "No figure can be entered until verified; the original figures stand."}</div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <label className="field-label"><span>{zh ? "对上会的影响" : "Effect on IC"}</span>
              <select value={form.icImpact} onChange={(e) => setForm({ ...form, icImpact: e.target.value as JudgmentIcImpact })}>
                {(["defer_ic", "proceed_with_conditions", "no_change"] as const).map((s) => <option key={s} value={s}>{icImpactLabel(s, zh)}</option>)}
              </select>
            </label>
            <label className="field-label"><span>{zh ? "对出价的影响" : "Effect on price"}</span>
              <select value={form.priceImpact} onChange={(e) => setForm({ ...form, priceImpact: e.target.value as JudgmentPriceImpact })}>
                {(["no_change", "revisit_price"] as const).map((s) => <option key={s} value={s}>{priceImpactLabel(s, zh)}</option>)}
              </select>
            </label>
          </div>
          <label className="field-label"><span>{zh ? "下一步补件（未核实时必填，或选一条补件清单）" : "Next request (required unless verified)"}</span>
            <input value={form.nextStep} onChange={(e) => setForm({ ...form, nextStep: e.target.value })} />
          </label>
          <select aria-label={zh ? "关联补件" : "Link request"} value={drlItemId} onChange={(e) => setForm({ ...form, drlItemId: e.target.value })}>
            <option value="">{zh ? "（可选）关联补件清单中的一项" : "(optional) link a DRL item"}</option>
            {openRequests.map((r) => <option key={r.id} value={r.id}>{zh ? r.titleZh : r.titleEn}</option>)}
          </select>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <span style={small}>{zh ? `记录人：${effectiveAuthor}` : `Recorded by: ${effectiveAuthor}`}</span>
            <button type="submit" className="btn-primary" disabled={busy || !canSave}>{zh ? "保存记录" : "Save record"}</button>
          </div>
          {!canSave ? <div style={small}>{zh ? `缺：${[!form.finding.trim() && "核实发现", verified && !form.verifiedValue.trim() && "采用的数值", verified && !evidenceIds.length && "至少一条原文依据", !verified && !form.nextStep.trim() && !drlItemId && "下一步补件"].filter(Boolean).join("、")}` : "Fill in the remaining required fields to save."}</div> : null}
        </form>
      ) : null}
    </article>
  );
}
