import { samplePath, publicSite } from "../sample";
import { useCallback, useEffect, useRef, useState } from "react";
import { useActor } from "../actor";
import { ApiRequestError, vcApi, type DdWorkflowDto, type DraftFieldDto, type DraftFieldKey, type DraftMultipleBasis, type DraftScenarioDto, type DraftValueKind, type ValuationDraftDto } from "../api";
import { releaseCondition } from "../judgment-display";
import { sourceLabel } from "../text";

const FIELD_LABEL: Record<DraftFieldKey, [string, string]> = {
  arr: ["ARR", "ARR"], multiple: ["估值倍数", "Multiple"], netCash: ["净现金", "Net cash"], preMoney: ["投前估值（要价）", "Pre-money ask"], postMoney: ["投后估值", "Post-money"],
  roundSize: ["整轮募资", "Total raise"], investment: ["本基金拟投", "Fund cheque"],
};
const KIND_LABEL: Record<DraftValueKind, [string, string]> = {
  verified: ["已核实", "Verified"], reconciled: ["对账后暂用，待独立核实", "Provisional"], confirmed: ["人工确认", "Confirmed"],
  assumption: ["假设", "Assumption"], stated: ["材料原值，未确认", "As stated, unconfirmed"],
};
const BASIS_LABEL: Record<DraftMultipleBasis, [string, string]> = { ev: ["EV/ARR", "EV/ARR"], equity: ["投前/ARR", "Pre-money/ARR"] };
const CURRENCY_ZH: Record<string, string> = { CNY: "人民币", USD: "美元", SGD: "新元", EUR: "欧元", GBP: "英镑" };
const small = { fontSize: 12, color: "var(--muted)" } as const;
const cell = { padding: "8px", borderBottom: "1px solid var(--border)", verticalAlign: "top", fontSize: 13, textAlign: "left" } as const;
const row = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } as const;

function money(amount: number, currency: string | null, zh: boolean): string {
  const trim = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const unit = currency ? (zh ? CURRENCY_ZH[currency] ?? currency : currency) : (zh ? "（没写币种）" : "(no currency)");
  return zh ? `${Math.abs(amount) >= 10_000 ? `${trim(amount / 10_000)} 万` : trim(amount)}${unit}` : `${Math.abs(amount) >= 1e6 ? `${trim(amount / 1e6)}M` : trim(amount)} ${unit}`;
}
const show = (key: DraftFieldKey, v: { amount: number; currency: string | null; basis?: DraftMultipleBasis | null }, zh: boolean) => (key === "multiple" ? `${v.amount}x ${v.basis ? BASIS_LABEL[v.basis][zh ? 0 : 1] : zh ? "（口径没写）" : "(basis not stated)"}` : money(v.amount, v.currency, zh));

/** How the value in use should be read; a figure the report itself assumes is never shown as a fact. */
function kindLabel(f: DraftFieldDto, zh: boolean): string {
  const v = f.effective!;
  if (v.kind === "stated" && f.candidates.some((c) => c.amount === v.amount && c.nature === "assumption")) return zh ? "报告里的假设，未采用" : "Assumed in the report, not adopted";
  return KIND_LABEL[v.kind][zh ? 0 : 1];
}

/** The three things a reader needs first: which ARR, what is assumed, and whether the result can carry a decision. */
function ResultReading({ arr, multiple, netCash, fxRate, preMoney, blockers, zh }: {
  arr: { amount: number; currency: string | null; kind: DraftValueKind } | null; multiple: { amount: number; basis?: DraftMultipleBasis | null; kind: DraftValueKind } | null;
  netCash: { amount: number; currency: string | null; kind: DraftValueKind } | null; fxRate: number | null; preMoney: { kind: DraftValueKind } | null; blockers: string[]; zh: boolean;
}) {
  const i = zh ? 0 : 1;
  const unconfirmed = (kind: DraftValueKind) => (kind === "stated" ? (zh ? "（报告披露，待确认）" : " (from the report, unconfirmed)") : "");
  const assumed = [
    ...(multiple?.kind === "assumption" || multiple?.kind === "stated" ? [show("multiple", { ...multiple, currency: null }, zh) + unconfirmed(multiple.kind)] : []),
    ...(netCash && (netCash.kind === "assumption" || netCash.kind === "stated") ? [`${FIELD_LABEL.netCash[i]} ${money(netCash.amount, netCash.currency, zh)}${unconfirmed(netCash.kind)}`] : []),
    ...(fxRate ? [zh ? `汇率 ${fxRate}` : `FX ${fxRate}`] : []),
    ...(preMoney?.kind === "assumption" ? [FIELD_LABEL.preMoney[i]] : []),
    ...(arr?.kind === "assumption" ? ["ARR"] : []),
  ];
  const limits = [...(arr && arr.kind !== "verified" ? [zh ? "ARR 还没有独立核实" : "the ARR is not independently verified"] : []), ...(netCash?.kind === "confirmed" ? [zh ? "净现金取自材料、没有独立核实" : "net cash comes from a document and is not independently verified"] : []), ...(assumed.length ? [zh ? "上面的假设没有核实" : "the assumptions are untested"] : [])];
  const use = blockers.length
    ? (zh ? "补齐下列依据后再判断估值。" : "Resolve the missing inputs before using the valuation.")
    : limits.length
      ? (zh ? `${limits.join("，")}。暂限内部讨论。` : `Not for pricing or approval: ${limits.join("; ")}. Use it to discuss the offer and what to check next.`)
      : (zh ? "可用于定价讨论，上会前仍需复核项目风险。" : "It can inform pricing; the risk gate still decides on IC.");
  const status = blockers.length
    ? (zh ? `待补 ${blockers.length} 项` : `${blockers.length} missing`)
    : limits.length
      ? (zh ? "仅供讨论" : "Discussion only")
      : (zh ? "可用于定价讨论" : "Ready for pricing");
  return (
    <div className="vl-reading">
      <div>
        <strong>{status}</strong>
        <span>ARR {arr ? money(arr.amount,arr.currency,zh)+" · "+KIND_LABEL[arr.kind][i] : (zh?"待定":"pending")}</span>
        <details>
          <summary>{zh?"口径说明":"Details"}</summary>
          <p>{use}</p>
        </details>
      </div>
      {assumed.length>0 && <p>{zh?"假设 · ":"Assumptions · "}{assumed.join(zh?"、":", ")}</p>}
      {!!blockers.length&&<ul>{blockers.map((b,index)=><li key={index}>{b}</li>)}</ul>}
    </div>
  );
}

/** "504 万", "8M" or a plain number; anything else is refused rather than guessed. */
function parseAmount(text: string): number | null {
  const m = /^\s*(-?\d[\d,]*(?:\.\d+)?)\s*(万|亿|m|k|x|倍)?\s*$/i.exec(text);
  if (!m) return null;
  const scale = { 万: 1e4, 亿: 1e8, m: 1e6, k: 1e3 }[(m[2] ?? "").toLowerCase()] ?? 1;
  return Number(m[1]!.replace(/,/g, "")) * scale;
}

function explain(e: unknown, zh: boolean): string {
  const text = e instanceof Error ? e.message : String(e);
  const map: Record<string, [string, string]> = {
    vc_draft_report_type: ["只支持能读出文字的 PDF，或固定模板的 Excel。文件已存到「证据」，但没有带进估值草稿", "Only text PDFs and the fixed Excel template are supported. The file is kept as evidence but not used here"],
    vc_draft_template_required: ["这份 Excel 不是固定模板。请下载模板，把数值填进去再导入。文件已存到「证据」", "This workbook is not the fixed template. Download it, fill it in and import again"],
    vc_draft_report_unreadable: ["读不出文字，可能是扫描件。请换成可复制文字的 PDF，或改用模板", "No readable text; it may be a scan. Use a text PDF or the template"],
    vc_draft_arr_settled_in_dd: ["ARR 有冲突，请先到「尽调」对账，这里会直接读取结论", "ARR is contested. Settle it under DD; the draft reads that record"],
    vc_draft_value_invalid: ["数值或币种不对。金额可写 504万、8M；汇率填 1 美元兑多少人民币", "Check the amount and currency"],
    vc_draft_author_required: ["请先填写确认人", "Enter who is confirming"],
    vc_draft_not_ready: ["资料还不够，不能带进上会", "The draft is not ready to carry over"],
  };
  const hit = Object.keys(map).find((k) => text.includes(k));
  return hit ? map[hit]![zh ? 0 : 1] : text;
}

interface Props {
  dealId: string; zh: boolean;
  /** Changes whenever the deal is reloaded, e.g. after a passage was withdrawn in the drawer. */
  version?: unknown;
  onInspectEvidence?: ((id: string) => void) | undefined;
  onOpenDd?: (() => void) | undefined;
  onMaterialsChanged?: (() => void) | undefined;
  onChanged: () => void;
}

/** One draft, two ways to fill it: an outside valuation, or the deal's own documents. Both go through the same model. */
export function ValuationDraftPanel({ dealId, zh, version, onInspectEvidence, onOpenDd, onMaterialsChanged, onChanged }: Props) {
  const [actor] = useActor(zh);
  const [data, setData] = useState<ValuationDraftDto | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setData(await vcApi.valuationDraft(dealId)); setUnavailable(false); }
    catch (e) { if (e instanceof ApiRequestError && e.kind === "missing") setUnavailable(true); else setMessage(explain(e, zh)); }
  }, [dealId, zh]);
  useEffect(() => { void load(); }, [load, version]);

  const act = async (fn: () => Promise<ValuationDraftDto>, done?: string) => {
    setBusy(true); setMessage(null);
    try { setData(await fn()); if (done) setMessage(done); onChanged(); }
    catch (e) { setMessage(explain(e, zh)); }
    finally { setBusy(false); }
  };
  const importReport = (file: File) => act(async () => {
    const { id } = await vcApi.uploadMaterial(dealId, file);
    await vcApi.analyzeClaims(dealId);
    onMaterialsChanged?.();
    return vcApi.valuationDraftSource(dealId, { materialId: id });
  }, zh ? `已读取「${file.name}」。数值先放在原值一栏，还没有人确认。` : `Read "${file.name}". Values are listed as stated, not confirmed.`);

  if (publicSite) return <section className="vl-draft">
    <a className="btn-secondary" download href="/cases/valuation-template.xlsx">{zh ? "下载估值模板" : "Download valuation template"}</a>
    <p className="muted-copy">{zh ? "可在模型中调整假设。材料导入和审批请使用本地完整版。" : "Edit assumptions in the model. Import and approval are available in the full workspace."}</p>
  </section>;
  if (unavailable) {
    return <section className="panel" style={{ padding: 18, ...small }}>{zh ? "估值草稿需要重启后端才能使用。" : "Restart the backend to use the valuation draft."}</section>;
  }
  const started = Boolean(data && (data.reports.length || data.project));
  const of = (key: DraftFieldKey) => data!.fields.find((f) => f.key === key)!.effective;
  const foreignCurrency = data
    ? (data.fields.map((f) => f.effective?.currency ?? f.candidates[0]?.currency).find((c) => c && c !== "USD") ?? "CNY")
    : "CNY";
  const foreignLabelZh = CURRENCY_ZH[foreignCurrency] ?? foreignCurrency;
  const set = (field: DraftFieldKey | "fxRate", input: { action: "confirm" | "assume" | "clear"; amount?: number; currency?: string | null; basis?: DraftMultipleBasis | null; candidateId?: string }) =>
    act(() => vcApi.valuationDraftField(dealId, field, { ...input, author: actor }));

  return (
    <section className="vl-draft" aria-label={zh ? "估值草稿" : "Valuation draft"}>
      <div className="vl-draft-head">
        <h3>{started?(zh?"核对取值":"Review inputs"):(zh?"选择估值依据":"Choose a source")}</h3>
        <span>{zh?"确认人":"Reviewer"} · {actor}</span>
      </div>
      <div className="vl-draft-tools" data-started={started}>
        <div>
          <button type="button" className={started ? "btn-secondary" : "btn-primary"} disabled={busy || data?.project} onClick={() => void act(() => vcApi.valuationDraftSource(dealId, { project: true }), zh ? "已从项目材料取数" : "Filled from deal documents")}>
            {data?.project ? (zh ? "已读取项目材料" : "Deal docs loaded") : (zh ? "从项目材料取数" : "Pull from deal docs")}
          </button>
          {!started&&<p>{zh?"从商业计划书和财报提取收入与交易金额，按原文逐项确认。跨币种时可在表内补充汇率。":"Check revenue and deal terms against source documents. Add exchange rates in the worksheet as needed."}</p>}
        </div>
        <div>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}>{zh ? "导入外部估值 / 模板" : "Import report / template"}</button>
          <a href={samplePath("/v1/vc/valuation-template.xlsx")} download>{zh ? "下载模板" : "Template"}</a>
          <input ref={fileInput} type="file" accept=".pdf,.xlsx" hidden aria-label={zh ? "选择估值文件" : "Choose valuation file"} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void importReport(file); }} />
          {!started&&<p>{zh?"支持可复制文字的 PDF 和按模板填写的 Excel。导入后需确认采用的数值。":"Use a text PDF or the Excel template. Review the imported values before adopting them."}</p>}
        </div>
      </div>
      {message ? <div className="status-toast" role="status" style={{ marginTop: 10 }}>{message}</div> : null}

      {data && started ? (
        <>
          {data.reports.length ? <div style={{ ...small, marginTop: 10 }}>{zh ? "已导入报告：" : "Imported reports: "}{data.reports.map((r) => r.title).join("、")}</div> : null}
          <ResultReading zh={zh} arr={of("arr")} multiple={of("multiple")} netCash={of("multiple")?.basis === "ev" ? of("netCash") : null} fxRate={data.fxRate?.amount ?? null} preMoney={of("preMoney")} blockers={data.missing} />
          <div className="vl-draft-grid" role="region" aria-label={zh?"估值依据明细":"Input details"} tabIndex={0}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
              <thead><tr>{(zh ? ["字段", "材料或报告原值", "人工确认值", "模型假设", "现在采用"] : ["Field", "As stated", "Confirmed", "Assumption", "In use"]).map((h) => <th key={h} style={{ ...cell, ...small, fontWeight: 600 }}>{h}</th>)}</tr></thead>
              <tbody>
                {data.fields.map((f) => <FieldRow key={f.key} field={f} zh={zh} disabled={busy} set={set} onInspectEvidence={onInspectEvidence} onOpenDd={onOpenDd} />)}
                <tr className="vl-fx">
                  <td style={cell}><b>{zh ? "汇率" : "FX rate"}</b></td><td style={{ ...cell, ...small }} colSpan={2}>{zh ? "跨币种时填写" : "Required only across currencies"}</td>
                  <td style={cell}><ValueEntry zh={zh} disabled={busy} label={zh ? `1 美元 = 多少${foreignLabelZh}` : `${foreignCurrency} per USD`} onSubmit={(amount) => set("fxRate", { action: "assume", amount })} /></td>
                  <td style={cell}>{data.fxRate ? <>{zh ? `1 美元 = ${data.fxRate.amount} ${foreignLabelZh}` : `${data.fxRate.amount} ${foreignCurrency}/USD`}<div style={small}>{zh ? "假设" : "Assumption"} · {data.fxRate.author}</div></> : <span style={small}>{zh ? "空" : "Blank"}</span>}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {data.scenarios.length ? <ScenarioTable data={data} zh={zh} onInspectEvidence={onInspectEvidence} /> : null}
          {data.warnings.map((w) => <div key={w} style={{ fontSize: 13, marginTop: 6 }}>{w}</div>)}
          <div style={{ ...row, marginTop: 12 }}>
            <button type="button" className="btn-primary" disabled={busy || !data.ready} onClick={() => void act(() => vcApi.valuationDraftApprove(dealId, actor), zh ? "已同步到上会页" : "Carried into IC view")}>{zh ? "确认并带进上会判断" : "Confirm and carry into IC"}</button>
            <span style={small}>
              {data.approval
                ? data.approval.stale
                  ? (zh ? "输入已变动，请重新确认后同步上会。" : "Inputs changed; re-confirm to update IC.")
                  : (zh ? `已由 ${data.approval.author} 同步至上会页，项目风险状态不变。` : `Carried to IC by ${data.approval.author} (risk gate unchanged).`)
                : (zh ? "仅在草稿区生效，确认后同步至上会页。" : "Draft only until confirmed for IC.")}
            </span>
          </div>
        </>
      ) : null}
    </section>
  );
}

function FieldRow({ field: f, zh, disabled, set, onInspectEvidence, onOpenDd }: {
  field: DraftFieldDto; zh: boolean; disabled: boolean; onInspectEvidence: Props["onInspectEvidence"]; onOpenDd: Props["onOpenDd"];
  set: (field: DraftFieldKey, input: { action: "confirm" | "assume" | "clear"; amount?: number; currency?: string | null; basis?: DraftMultipleBasis | null; candidateId?: string }) => Promise<void>;
}) {
  const contestedArr = f.key === "arr" && f.conflict;
  const [currency, setCurrency] = useState(f.candidates.find((c) => c.currency)?.currency ?? (f.key === "arr" ? "CNY" : "USD"));
  const [basis, setBasis] = useState<DraftMultipleBasis | "">("");
  const gone = zh ? " · 引用的原文已作废，不再采用，请重新确认" : " · the cited passage was withdrawn; no longer used";
  const picked = f.key === "multiple" ? { basis: basis || null } : { currency };
  return (
    <tr>
      <td style={cell}><b>{FIELD_LABEL[f.key][zh ? 0 : 1]}</b>{f.key === "netCash" ? <div style={small}>{zh ? "本轮到账前的现金 − 有息负债。只有倍数是 EV/ARR 时才需要" : "Cash before this round less debt; needed only for EV/ARR"}</div> : null}{f.conflict ? <div className="vl-warning" style={{ marginTop: 4 }}>{zh ? "有冲突" : "Conflict"}</div> : null}</td>
      <td style={cell}>
        {f.candidates.length === 0 ? <span style={small}>{zh ? "未披露" : "Not stated"}</span> : f.candidates.map((c) => (
          <div key={c.id} style={{ marginBottom: 6 }}>
            <span title={c.quote}>{show(f.key, c, zh)}{c.period ? <span style={small}> · {c.period}</span> : null}{c.nature === "assumption" ? <span style={small}>{zh ? " · 报告假设" : " · assumed in the report"}</span> : null}</span>{" "}
            {c.evidenceId ? <button type="button" className="cite-chip" onClick={() => onInspectEvidence?.(c.evidenceId!)}>{sourceLabel(c.materialTitle, c.location)}</button> : <span style={small}>{c.materialTitle}</span>}{" "}
            {c.lead ? <span style={small}>{zh ? "未核实线索，不能采用" : "Unverified lead"}</span>
              : contestedArr ? null : <button type="button" className="btn-secondary" style={{ padding: "2px 8px", fontSize: 12 }} disabled={disabled} onClick={() => void set(f.key, { action: "confirm", candidateId: c.id, ...picked })}>{zh ? "采用" : "Use"}</button>}
          </div>
        ))}
        {contestedArr && !f.effective ? <button type="button" className="btn-secondary" onClick={onOpenDd}>{zh ? "核查 ARR 差异" : "Settle under DD"}</button> : null}
      </td>
      <td style={cell}>
        {f.effective?.kind === "reconciled" || f.effective?.kind === "verified"
          ? <>{show(f.key, f.effective, zh)}<div style={small}>{zh ? `来自尽调记录 · ${f.effective.author ?? "—"}` : `From the DD record · ${f.effective.author ?? "—"}`}</div></>
          : f.confirmed ? <>{show(f.key, f.confirmed, zh)}<div style={small}>{f.confirmed.author}{f.withdrawn ? gone : f.confirmationStale ? (zh ? " · 有新数值，需重新确认" : " · new figures, confirm again") : ""}</div></> : <span style={small}>{zh ? "空" : "Blank"}</span>}
      </td>
      <td style={cell}>
        {f.assumed ? <div>{show(f.key, f.assumed, zh)}<span style={small}> · {f.assumed.author}{f.withdrawn ? gone : ""}</span></div> : null}
        {contestedArr ? <span style={small}>{zh ? "有冲突时不能用假设代替" : "Not while contested"}</span> : (
          <div style={row}>
            {f.key === "multiple" ? <select aria-label={zh ? "倍数口径" : "Multiple basis"} value={basis} onChange={(e) => setBasis(e.target.value as DraftMultipleBasis | "")} disabled={disabled}>
              <option value="">{zh ? "先选口径" : "Choose basis"}</option><option value="ev">{zh ? "EV/ARR → 企业价值" : "EV/ARR → enterprise value"}</option><option value="equity">{zh ? "投前/ARR → 投前估值" : "Pre-money/ARR → pre-money"}</option>
            </select> : <select aria-label={zh ? "币种" : "Currency"} value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={disabled}>{Object.keys(CURRENCY_ZH).map((k) => <option key={k}>{k}</option>)}</select>}
            <ValueEntry zh={zh} disabled={disabled} label={`${FIELD_LABEL[f.key][zh ? 0 : 1]}${zh ? "假设" : " assumption"}`} onSubmit={(amount) => set(f.key, { action: "assume", amount, ...picked })} />
            {f.assumed || f.confirmed ? <button type="button" className="btn-secondary" style={{ padding: "2px 8px", fontSize: 12 }} disabled={disabled} onClick={() => void set(f.key, { action: "clear" })}>{zh ? "清除" : "Clear"}</button> : null}
          </div>
        )}
      </td>
      <td style={cell}>{f.effective ? <><b>{show(f.key, f.effective, zh)}</b><div style={small}>{kindLabel(f, zh)}</div></> : <span style={small}>{zh ? "空" : "Blank"}</span>}</td>
    </tr>
  );
}

function ValueEntry({ zh, disabled, label, onSubmit }: { zh: boolean; disabled: boolean; label: string; onSubmit: (amount: number) => Promise<void> }) {
  const [text, setText] = useState("");
  const amount = parseAmount(text);
  return (
    <span style={{ ...row, gap: 4 }}>
      <input aria-label={label} placeholder={label} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} style={{ width: 130 }} />
      <button type="button" className="btn-secondary" style={{ padding: "2px 8px", fontSize: 12 }} disabled={disabled || amount == null} onClick={() => { void onSubmit(amount!).then(() => setText("")); }}>{zh ? "填入" : "Set"}</button>
    </span>
  );
}

function ScenarioTable({ data, zh, onInspectEvidence }: { data: ValuationDraftDto; zh: boolean; onInspectEvidence: Props["onInspectEvidence"] }) {
  const multipleField = data.fields.find((f) => f.key === "multiple")!;
  const multiple = multipleField.effective!;
  const pre = data.fields.find((f) => f.key === "preMoney")!.effective;
  const cash = data.fields.find((f) => f.key === "netCash")!.effective;
  const sorted = [...data.scenarios].sort((a, b) => b.amount - a.amount);
  return (
    <div style={{ marginTop: 16, overflowX: "auto" }}>
      <h4 style={{ margin: "0 0 4px", fontSize: 14 }}>{zh ? `草稿情景：同一个倍数 ${show("multiple", multiple, zh)}（${kindLabel(multipleField, zh)}），只换 ARR` : `Draft scenarios: the same ${show("multiple", multiple, zh)} (${kindLabel(multipleField, zh)}), only the ARR changes`}</h4>
      {multiple.basis ? <div style={{ ...small, marginBottom: 6 }}>{multiple.basis === "ev"
        ? (zh ? "EV/ARR 算出的是企业价值。投前要价是股权价值，所以先加上净现金再比较。" : "EV/ARR gives enterprise value; net cash is added before comparing with the pre-money ask.")
        : (zh ? "投前/ARR 算出的直接是投前估值（股权价值），和要价是同一种价值。" : "Pre-money/ARR gives equity value directly, the same kind of value as the ask.")}</div> : null}
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 680 }}>
        <thead><tr>{(zh ? ["ARR", "来源", "算出的投前估值", pre ? `对比投前要价 ${money(pre.amount, pre.currency, zh)}` : "对比投前要价", `要价折合 ${multiple.basis ? BASIS_LABEL[multiple.basis][0] : "倍数"}`] : ["ARR", "Source", "Implied pre-money", "Versus ask", `Ask as ${multiple.basis ? BASIS_LABEL[multiple.basis][1] : "a multiple"}`]).map((h) => <th key={h} style={{ ...cell, ...small, fontWeight: 600 }}>{h}</th>)}</tr></thead>
        <tbody>{sorted.map((s) => (
          <tr key={`${s.amount}${s.currency}`} style={s.adopted ? { fontWeight: 600 } : undefined}>
            <td style={cell}>{money(s.amount, s.currency, zh)}{s.adopted ? <div style={small}>{zh ? "现在采用" : "In use"}</div> : null}</td>
            <td style={cell}>{s.citations.map((c) => <button key={c.label} type="button" className="cite-chip" onClick={() => c.evidenceId && onInspectEvidence?.(c.evidenceId)}>{c.label}</button>)}</td>
            <td style={cell}>{s.value == null ? <span style={small}>{zh ? "还不能换算" : "Not comparable yet"}</span> : money(s.value, s.currency, zh)}
              {multiple.basis !== "equity" ? <div style={small}>{multiple.basis === "ev" ? (zh ? "企业价值 " : "Enterprise value ") : (zh ? "ARR × 倍数 = " : "ARR × multiple = ")}{money(s.product, s.currency, zh)}{s.value != null ? `${s.value < s.product ? " − " : " + "}${zh ? "净现金 " : "net cash "}${money(Math.abs(s.value - s.product), s.currency, zh)}${cash && s.value < s.product ? (zh ? "（净负债）" : " (net debt)") : ""}` : multiple.basis === "ev" ? (zh ? "，缺净现金或汇率" : "; net cash or FX missing") : (zh ? "，口径没选" : "; basis not chosen")}</div> : null}{s.valueInAskCurrency != null && s.currency !== pre?.currency ? <div style={small}>≈ {money(s.valueInAskCurrency, pre!.currency, zh)}</div> : null}</td>
            <td style={cell}>{s.versusAskPct == null ? <span style={small}>{!pre ? (zh ? "缺投前估值" : "No ask") : s.value == null ? (zh ? "不是同一种价值，不比较" : "Not the same kind of value") : (zh ? "缺汇率" : "No FX rate")}</span> : `${s.versusAskPct > 0 ? "+" : ""}${s.versusAskPct}%`}</td>
            <td style={cell}>{s.askMultiple == null ? "—" : `${s.askMultiple}x`}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

/** IC page: original figure → new basis → effect on value → what opens the gate. Only a result someone confirmed appears. */
export function JudgmentChange({ data, zh, dealId }: { data: DdWorkflowDto; zh: boolean; dealId: string }) {
  const [draft, setDraft] = useState<ValuationDraftDto | null>(null);
  useEffect(() => { vcApi.valuationDraft(dealId).then(setDraft, () => setDraft(null)); }, [dealId, data]);
  if (!draft || (!draft.reports.length && !draft.project)) return null;
  const title = <h4 style={{ margin: "0 0 8px", fontSize: 14 }}>{zh ? "什么改变了判断" : "What changed the judgment"}</h4>;
  const a = draft.approval;
  if (!a || a.stale) {
    return <section className="panel" style={{ padding: 18, marginBottom: 16 }}>{title}<p style={{ ...small, margin: 0 }}>{a
      ? (zh ? "估值草稿的数据变了，上次确认的结果已过期。请到「估值」重新确认。" : "The valuation draft changed since it was confirmed.")
      : (zh ? "估值草稿还没确认，这里不显示数字。请到「估值」确认后再带进来。" : "The valuation draft is not confirmed yet.")}</p></section>;
  }
  const used = a.scenarios.find((s) => s.adopted)!;
  const before = a.scenarios.filter((s) => !s.adopted).sort((x, y) => y.amount - x.amount);
  const note = (data.judgment ?? []).find((j) => j.metricKey === "arr" && j.latest && !j.latest.evidenceWithdrawn)?.latest ?? null;
  const ask = (s: DraftScenarioDto) => (s.askMultiple == null ? "—" : `${s.askMultiple}x`);
  const basis = BASIS_LABEL[a.basis][zh ? 0 : 1];
  const drop = (s: DraftScenarioDto) => `${Math.round((used.value! / s.value! - 1) * 1000) / 10}%`;
  const priced = before.filter((s) => s.value != null && s.value > 0);
  const steps: Array<[string, React.ReactNode]> = [
    [zh ? "原数字" : "Original", before.length ? before.map((s) => `${money(s.amount, s.currency, zh)}（${s.citations.map((c) => c.label).join("；") || "—"}）`).join(" / ") : (zh ? "没有其他说法" : "None")],
    [zh ? "新依据" : "New basis", `${money(used.amount, used.currency, zh)} · ${KIND_LABEL[a.arr.kind][zh ? 0 : 1]}${note ? `。${note.finding}（${note.author}）` : ""}`],
    [zh ? "估值影响" : "Effect on value", <>
      {priced.map((s) => <div key={s.amount}>{zh ? `ARR 从 ${money(s.amount, s.currency, zh)} 改成 ${money(used.amount, used.currency, zh)}：按同一个 ${a.multiple}x ${basis}，算出的投前估值从 ${money(s.value!, s.currency, zh)} 变为 ${money(used.value!, used.currency, zh)}（${drop(s)}）；现在的要价折合 ${basis} 从 ${ask(s)} 变成 ${ask(used)}。` : `Implied pre-money ${money(s.value!, s.currency, zh)} → ${money(used.value!, used.currency, zh)} (${drop(s)}); the ask moves from ${ask(s)} to ${ask(used)} ${basis}.`}</div>)}
      {a.netCash ? <div style={small}>{zh ? `投前估值 = 企业价值 ${money(used.product, used.currency, zh)} + 净现金 ${money(a.netCash.amount, a.netCash.currency, zh)}（${KIND_LABEL[a.netCash.kind][0]}）。` : `Pre-money = enterprise value ${money(used.product, used.currency, zh)} + net cash ${money(a.netCash.amount, a.netCash.currency, zh)} (${KIND_LABEL[a.netCash.kind][1]}).`}</div> : null}
    </>],
    [zh ? "放行条件" : "To open the gate", data.riskGate.gate === "blocked" ? releaseCondition(note, zh) : (zh ? "风险闸门目前没有阻断。" : "The risk gate is not blocking.")],
  ];
  return (
    <section className="panel" style={{ padding: 18, marginBottom: 16 }}>
      {title}
      <div style={{ marginBottom: 12 }}><ResultReading zh={zh} arr={a.arr} multiple={{ amount: a.multiple, basis: a.basis, kind: a.multipleKind }} netCash={a.netCash} fxRate={a.fxRate} preMoney={a.preMoney} blockers={[]} /></div>
      <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "8px 14px", fontSize: 13, lineHeight: 1.6 }}>
        {steps.map(([label, body]) => [<dt key={`${label}t`} style={{ fontWeight: 600 }}>{label}</dt>, <dd key={label} style={{ margin: 0 }}>{body}</dd>])}
      </dl>
      <div style={{ ...small, marginTop: 8 }}>{zh ? `估值由 ${a.author} 确认带入，不等于风险闸门已放行。` : `Confirmed by ${a.author}; this does not open the risk gate.`}</div>
    </section>
  );
}
