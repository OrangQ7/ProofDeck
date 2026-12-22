import { confirmPdfVisionIfNeeded } from "../privacy";
import { validateMaterials } from "../material-import";
import { inDemo } from "../case-mode";
import { useCallback, useEffect, useRef, useState } from "react";
import { useActor } from "../actor";
import { ApiRequestError, vcApi, type DdWorkflowDto, type DraftFieldDto, type DraftFieldKey, type DraftMultipleBasis, type DraftScenarioDto, type DraftValueKind, type ValuationDraftDto } from "../api";
import { ratioNotes } from "../memo-review";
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

// Draft notices are currently returned as Chinese text by the service.
const DRAFT_NOTICES_EN: Record<string, string> = {
  "ARR 与同月 MRR 年化值口径待核实，请核对原文": "Check the reported ARR against annualized MRR for the same month",
  "ARR 金额、期间或币种待核实": "Verify the ARR amount, period and currency",
  "ARR 有冲突：先到「尽调」对账，再回来复算": "Reconcile the conflicting ARR figures under Conflicts & requests first",
  "缺 ARR": "Enter ARR",
  "ARR 没写币种，请人工确认": "Confirm the currency for ARR",
  "ARR 还没有人确认": "Confirm ARR",
  "材料里的估值倍数不一致，请选一个": "Choose one of the conflicting multiples",
  "缺估值倍数：请填假设，系统不猜": "Enter a valuation multiple",
  "估值倍数还没有人确认": "Confirm the valuation multiple",
  "没说明估值倍数是 EV/ARR（算出企业价值）还是投前/ARR（算出投前估值），请选口径": "Choose EV/ARR or pre-money/ARR",
  "净现金不一致，请选一个": "Choose one of the conflicting net cash figures",
  "缺净现金：EV/ARR 算出的是企业价值，要加上净现金才能和投前估值比较": "Enter net cash to convert enterprise value to pre-money equity value",
  "净现金还没有人确认": "Confirm net cash",
  "净现金没写币种，请人工确认": "Confirm the currency for net cash",
  "投前未注明币种，请人工确认": "Confirm the currency for the pre-money ask",
  "投前估值不一致，请选一个": "Choose one of the conflicting pre-money figures",
  "缺投前估值": "Enter the pre-money ask",
  "投前估值还没有人确认": "Confirm the pre-money ask",
  "多个期间的 ARR 金额相同，请选择对应期间的原文": "Several periods have the same ARR. Choose the source for the relevant period",
  "旧汇率未注明币种，已停用，请重新填写。": "The previous exchange rate had no currency. Enter a new rate and select its currency.",
  "投前 + 整轮募资 ≠ 投后，请核对是否漏了其他投资人或口径不同": "The pre-money ask plus the full raise differs from the post-money value. Check the other investors and valuation basis.",
};

function draftNotice(text: string): string {
  const currencies = [...new Set(text.match(/\b[A-Z]{3}\b/g))].filter(c => c !== "ARR");
  if (text.startsWith("一次只支持一种外币与美元互换")) return `Only USD and one other currency are supported together. Current currencies are ${currencies.join(", ")}`;
  if (text.startsWith("缺汇率")) return `Enter the exchange rate for ${currencies.join(" and ")}`;
  return DRAFT_NOTICES_EN[text] ?? text;
}

function draftCitation(text: string, zh: boolean): string {
  return zh ? text : text.replace(/第\s*(\d+)\s*页/g, "p.$1").replace(/第\s*(\d+)\s*段/g, "¶$1");
}

function money(amount: number, currency: string | null, zh: boolean): string {
  const trim = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });
  if (!zh && currency === "GBP") {
    const n = Math.abs(amount);
    const display = n >= 1e6 && n % 10_000 === 0 ? `${trim(n / 1e6)}M` : trim(n);
    return `${amount < 0 ? "−" : ""}£${display}`;
  }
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
function ResultReading({ arr, multiple, netCash, fxRate, fxCurrency, preMoney, blockers, zh }: {
  arr: { amount: number; currency: string | null; kind: DraftValueKind } | null; multiple: { amount: number; basis?: DraftMultipleBasis | null; kind: DraftValueKind } | null;
  netCash: { amount: number; currency: string | null; kind: DraftValueKind } | null; fxRate: number | null; fxCurrency?: string | null; preMoney: { kind: DraftValueKind } | null; blockers: string[]; zh: boolean;
}) {
  const i = zh ? 0 : 1;
  const unconfirmed = (kind: DraftValueKind) => (kind === "stated" ? (zh ? "（报告里的，没人确认）" : " (from the report, unconfirmed)") : "");
  const assumed = [
    ...(multiple?.kind === "assumption" || multiple?.kind === "stated" ? [show("multiple", { ...multiple, currency: null }, zh) + unconfirmed(multiple.kind)] : []),
    ...(netCash && (netCash.kind === "assumption" || netCash.kind === "stated") ? [`${FIELD_LABEL.netCash[i]} ${money(netCash.amount, netCash.currency, zh)}${unconfirmed(netCash.kind)}`] : []),
    ...(fxRate ? [zh ? `汇率 1 美元 = ${fxRate} ${fxCurrency ?? "?"}` : `FX ${fxRate} ${fxCurrency ?? "?"}/USD`] : []),
    ...(preMoney?.kind === "assumption" ? [FIELD_LABEL.preMoney[i]] : []),
    ...(arr?.kind === "assumption" ? ["ARR"] : []),
  ];
  const limits = [...(arr && arr.kind !== "verified" ? [zh ? "ARR 还没有独立核实" : "ARR has not been independently verified"] : []), ...(netCash?.kind === "confirmed" ? [zh ? "净现金取自材料、没有独立核实" : "net cash comes from a document and is not independently verified"] : []), ...(assumed.length ? [zh ? "上面的假设没有核实" : "the assumptions are untested"] : [])];
  const use = blockers.length
    ? (zh ? "还不能。下面的缺口补齐前，没有可用的估值结果。" : "Not yet. There is no usable result until the gaps below are filled.")
    : limits.length
      ? (zh ? `不能直接拿去定价或放行：${limits.join("，")}。可以用来讨论出价、决定先查什么。` : `Use this draft for discussion only. ${limits.map(line => line.charAt(0).toUpperCase() + line.slice(1)).join(". ")}.`)
      : (zh ? "可以作为定价讨论的依据；能不能上会仍看风险闸门。" : "This draft can inform pricing. IC review still depends on the risk checks.");
  const pill = blockers.length
    ? { cls: "pill-reject", text: zh ? `缺口待补（${blockers.length}）` : `Gaps (${blockers.length})` }
    : limits.length
      ? { cls: "pill-watch", text: zh ? "未核实 · 仅作讨论" : "Unverified · discussion only" }
      : { cls: "pill-proceed", text: zh ? "可用于定价讨论" : "Ready for pricing discussion" };
  return (
    <div style={{ margin: "12px 0 0", padding: "10px 14px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface-2, #F6F8FA)", display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <div style={{ ...row, justifyContent: "space-between" }}>
        <div style={row}>
          <span className={`pill ${pill.cls}`}>{pill.text}</span>
          <span>
            <b>{zh ? "ARR：" : "ARR: "}</b>
            {arr ? `${money(arr.amount, arr.currency, zh)}${zh ? "（" : " ("}${KIND_LABEL[arr.kind][i]}${zh ? "）" : ")"}` : (zh ? "未定" : "Unset")}
          </span>
          {assumed.length > 0 ? <span style={small}>{zh ? `· 假设：${assumed.join("、")}` : `· Assumed: ${assumed.join(", ")}`}</span> : null}
        </div>
        <details style={small}>
          <summary style={{ cursor: "pointer" }}>{zh ? "口径说明" : "Details"}</summary>
          <div style={{ marginTop: 4 }}>{use}</div>
        </details>
      </div>
      {blockers.length ? <div style={{ fontSize: 12, color: "var(--danger, #9E2B28)" }}><b>{zh ? "还缺：" : "To complete the draft: "}</b>{blockers.join(zh ? "；" : " · ")}</div> : null}
    </div>
  );
}

/** "504 万", "8M" or a plain number; anything else is refused rather than guessed. */
function parseAmount(text: string, currency?: string): number | null {
  const raw = currency === "GBP" ? text.trim().replace(/^([+-]?)(?:£|GBP)\s*/i, "$1") : text.trim();
  const m = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(万|亿|m|k|x|倍)?$/i.exec(raw);
  if (!m) return null;
  const scale = { 万: 1e4, 亿: 1e8, m: 1e6, k: 1e3 }[(m[2] ?? "").toLowerCase()] ?? 1;
  const amount = Number(m[1]!.replace(/,/g, "")) * scale;
  return Number.isFinite(amount) ? amount : null;
}

function explain(e: unknown, zh: boolean): string {
  const text = e instanceof Error ? e.message : String(e);
  const map: Record<string, [string, string]> = {
    vc_draft_report_type: ["只支持能读出文字的 PDF，或固定模板的 Excel。文件已存到「证据」，但没有带进估值草稿", "Only text PDFs and the fixed Excel template are supported. The file is kept as evidence but not used here"],
    vc_draft_template_required: ["这份 Excel 不是固定模板。请下载模板，把数值填进去再导入。文件已存到「证据」", "This workbook is not the fixed template. Download it, fill it in and import again"],
    vc_draft_report_unreadable: ["读不出文字，可能是扫描件。请换成可复制文字的 PDF，或改用模板", "No readable text; it may be a scan. Use a text PDF or the template"],
    vc_draft_arr_settled_in_dd: ["ARR 有冲突，请先到「尽调」对账，这里会直接读取结论", "ARR is contested. Settle it under DD; the draft reads that record"],
    vc_draft_value_invalid: ["数值或币种不对。金额可写 504万、8M；汇率填 1 美元兑多少所选币种", "Check the amount and currency"],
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
  const [selectedFx, setSelectedFx] = useState("");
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
  const importReport = async (file: File) => {
    const issue = validateMaterials([file], zh);
    if (issue) { setMessage(issue); return; }
    if (!(await confirmPdfVisionIfNeeded([file], zh ? "zh" : "en"))) return;
    await act(async () => {
      const item = await vcApi.uploadMaterial(dealId, file);
      try {
        if (item.processingStatus !== "ready") throw new Error("vc_draft_report_unreadable");
        await vcApi.analyzeClaims(dealId);
        return await vcApi.valuationDraftSource(dealId, { materialId: item.id });
      } finally { onMaterialsChanged?.(); }
    }, zh ? "已读取材料，请在原值一栏核对数字。" : "File read. Review the reported figures before confirming.");
  };

  if (unavailable) {
    return <section className="panel" style={{ padding: 18, ...small }}>{zh ? "估值草稿需要重启后端才能使用。" : "Restart the backend to use the valuation draft."}</section>;
  }
  const started = Boolean(data && (data.reports.length || data.project));
  const of = (key: DraftFieldKey) => data!.fields.find((f) => f.key === key)!.effective;
  const preferred = [data?.metricCurrency, data?.modelCurrency, ...(data?.fields.map((f) => f.effective?.currency ?? f.candidates[0]?.currency) ?? [])]
    .find((c) => c && c !== "USD" && (c in CURRENCY_ZH || c === "RMB"));
  const foreignCurrency = selectedFx || data?.fxRate?.currency || (preferred === "RMB" ? "CNY" : preferred) || (zh ? "CNY" : "GBP");
  const foreignLabelZh = CURRENCY_ZH[foreignCurrency] ?? foreignCurrency;
  const set = (field: DraftFieldKey | "fxRate", input: { action: "confirm" | "assume" | "clear"; amount?: number; currency?: string | null; basis?: DraftMultipleBasis | null; candidateId?: string }) =>
    act(() => vcApi.valuationDraftField(dealId, field, { ...input, author: actor }));

  return (
    <section className="panel" style={{ padding: 20 }} aria-label={zh ? "估值草稿" : "Valuation draft"}>
      <div style={{ ...row, justifyContent: "space-between" }}>
        <div>
          <div style={row}>
            <h3 style={{ margin: 0, fontSize: 15 }}>{zh ? "第 1 步：从材料取数" : "Step 1: Check figures from deal documents"}</h3>
            <span className="pill pill-neutral" style={{ fontSize: 11 }}>{zh ? `当前确认人：${actor}` : `Reviewer: ${actor}`}</span>
          </div>
          <div style={{ ...small, marginTop: 4 }}>{zh ? "可从 BP 和财报取数，确认草稿后用于上会页。下方多模型试算单独保存，共用这里填写的汇率。" : "Confirm the figures to include them in the investment committee (IC) review. Only the exchange rate is shared with the model below."}</div>
        </div>
        <div style={row}>
          <button type="button" className={started ? "btn-secondary" : "btn-primary"} disabled={busy || data?.project} onClick={() => void act(() => vcApi.valuationDraftSource(dealId, { project: true }), zh ? "已从项目材料取数" : "Filled from deal documents")}>
            {data?.project ? (zh ? "已读取项目材料" : "Deal docs loaded") : (zh ? "从项目材料取数" : "Pull from deal docs")}
          </button>
          {!inDemo && <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}>{zh ? "导入外部估值 / 模板" : "Import report / template"}</button>
          <a href="/v1/vc/valuation-template.xlsx" download style={{ ...small, textDecoration: "underline" }}>{zh ? "下载模板" : "Template"}</a>
          <input ref={fileInput} type="file" accept=".pdf,.xlsx" hidden aria-label={zh ? "选择估值文件" : "Choose valuation file"} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void importReport(file); }} />
          </>}
        </div>
      </div>
      {message ? <div className="status-toast" role="status" style={{ marginTop: 10 }}>{message}</div> : null}

      {data && started ? (
        <>
          {data.reports.length ? <div style={{ ...small, marginTop: 10 }}>{zh ? "已导入报告：" : "Imported reports: "}{data.reports.map((r) => r.title).join(zh ? "、" : ", ")}</div> : null}
          <ResultReading zh={zh} arr={of("arr")} multiple={of("multiple")} netCash={of("multiple")?.basis === "ev" ? of("netCash") : null} fxRate={data.fxRate?.amount ?? null} fxCurrency={data.fxRate?.currency} preMoney={of("preMoney")} blockers={zh ? data.missing : data.missing.map(draftNotice)} />
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
              <thead><tr>{(zh ? ["字段", "材料或报告原值", "人工确认值", "模型假设", "现在采用"] : ["Field", "As stated", "Confirmed", "Assumption", "In use"]).map((h) => <th key={h} style={{ ...cell, ...small, fontWeight: 600 }}>{h}</th>)}</tr></thead>
              <tbody>
                {data.fields.map((f) => <FieldRow key={f.key} field={f} modelCurrency={data.modelCurrency} zh={zh} disabled={busy} set={set} onInspectEvidence={onInspectEvidence} onOpenDd={onOpenDd} />)}
                <tr>
                  <td style={cell}><b>{zh ? "汇率" : "FX rate"}</b></td><td style={{ ...cell, ...small }} colSpan={2}>{zh ? "跨币种时填写，系统不猜测" : "Only for conversions to or from USD. Leave blank for a single currency."}</td>
                  <td style={cell}>
                    <select aria-label={zh ? "美元兑换币种" : "FX currency per USD"} value={foreignCurrency} onChange={(e) => setSelectedFx(e.target.value)} disabled={busy}>
                      {Object.keys(CURRENCY_ZH).filter((c) => c !== "USD").map((c) => <option key={c}>{c}</option>)}
                    </select>
                    <ValueEntry key={foreignCurrency} zh={zh} disabled={busy} label={zh ? `1 美元 = 多少${foreignLabelZh}` : `${foreignCurrency} per USD`} onSubmit={(amount) => set("fxRate", { action: "assume", amount, currency: foreignCurrency })} /></td>
                  <td style={cell}>{data.fxRate ? <>{zh ? `1 美元 = ${data.fxRate.amount} ${data.fxRate.currency ?? "?"}` : `${data.fxRate.amount} ${data.fxRate.currency ?? "?"}/USD`}<div style={small}>{zh ? "假设" : "Assumption"} · {data.fxRate.author}</div><button type="button" disabled={busy} className="btn-secondary" onClick={() => void set("fxRate", { action: "clear" })}>{zh ? "清除" : "Clear"}</button></> : <span style={small}>{zh ? "空" : "Blank"}</span>}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {data.askRatios?.length && of("preMoney") && of("multiple")?.basis !== "equity" ? (
            <div style={{ marginTop: 16, overflowX: "auto" }}>
              <h4 style={{ margin: "0 0 4px", fontSize: 14 }}>{zh ? "投前报价 / ARR · 分口径试算" : "Pre-money ask / ARR by source"}</h4>
              <div style={small}>
                {zh ? "按同一投前股权报价" : "At a fixed pre-money equity ask of"} {money(of("preMoney")!.amount, of("preMoney")!.currency, zh)}
                {" · "}{kindLabel(data.fields.find((f) => f.key === "preMoney")!, zh)}
                {zh ? "。仅比较不同 ARR 口径下的报价倍数，不代表已确认收入或估值结论。" : ". A sensitivity comparison only. Revenue and valuation remain subject to review."}
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6 }}>
                <thead><tr>{(zh ? ["若采用此 ARR", "期间及原文", "投前报价 / ARR"] : ["Assumed ARR", "Period and source", "Pre-money / ARR"]).map((h) =>
                  <th key={h} style={{ ...cell, ...small }}>{h}</th>)}</tr></thead>
                <tbody>{[...data.askRatios].sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount).map((r) => (
                  <tr key={`${r.currency}:${r.amount}:${r.period}`}>
                    <td style={cell}>{money(r.amount, r.currency, zh)}</td>
                    <td style={cell}>{r.period ?? "—"}{" "}{r.citations.length ? r.citations.map((c) =>
                      <button type="button" className="cite-chip" key={c.evidenceId ?? c.label} onClick={() => c.evidenceId && onInspectEvidence?.(c.evidenceId)}>{draftCitation(c.label, zh)}</button>)
                      : kindLabel(data.fields.find((f) => f.key === "arr")!, zh)}</td>
                    <td style={cell}><strong>{r.ratio === 0 ? "<0.05" : r.ratio.toFixed(1)}×</strong></td>
                  </tr>
                ))}</tbody>
              </table>
              {ratioNotes(data, zh, true).map(line =>
                <p key={line} style={{ ...small, margin: "8px 0" }}>{line}</p>)}
            </div>
          ) : null}
          {data.scenarios.length ? <ScenarioTable data={data} zh={zh} onInspectEvidence={onInspectEvidence} /> : null}
          {data.warnings.map((w) => <div key={w} style={{ fontSize: 13, marginTop: 6 }}>{zh ? w : draftNotice(w)}</div>)}
          <div style={{ ...row, marginTop: 12 }}>
            <button type="button" className="btn-primary" disabled={busy || !data.ready} onClick={() => void act(() => vcApi.valuationDraftApprove(dealId, actor), zh ? "已同步到上会页" : "Carried into IC view")}>{zh ? "确认并带进上会判断" : "Confirm and carry into IC"}</button>
            <span style={small}>
              {data.approval
                ? data.approval.stale
                  ? (zh ? "输入已变动，请重新确认后同步上会。" : "Inputs changed; re-confirm to update IC.")
                  : (zh ? `已由 ${data.approval.author} 同步到上会（不影响风险闸门）。` : `Carried to IC by ${data.approval.author} (risk gate unchanged).`)
                : (zh ? "仅在草稿区生效，确认后同步至上会页。" : "Draft only until confirmed for IC.")}
            </span>
          </div>
        </>
      ) : null}
    </section>
  );
}

function FieldRow({ field: f, modelCurrency, zh, disabled, set, onInspectEvidence, onOpenDd }: {
  field: DraftFieldDto; modelCurrency: string | undefined; zh: boolean; disabled: boolean; onInspectEvidence: Props["onInspectEvidence"]; onOpenDd: Props["onOpenDd"];
  set: (field: DraftFieldKey, input: { action: "confirm" | "assume" | "clear"; amount?: number; currency?: string | null; basis?: DraftMultipleBasis | null; candidateId?: string }) => Promise<void>;
}) {
  const contestedArr = f.key === "arr" && f.conflict;
  const [currency, setCurrency] = useState(f.assumed?.currency ?? f.effective?.currency ?? f.candidates.find((c) => c.currency)?.currency ?? (f.candidates.length === 0 && modelCurrency === "GBP" ? "GBP" : ""));
  const [basis, setBasis] = useState<DraftMultipleBasis | "">("");
  const gone = zh ? " · 引用的原文已作废，不再采用，请重新确认" : " · the cited passage was withdrawn; no longer used";
  const picked = f.key === "multiple" ? { basis: basis || null } : { currency };
  return (
    <tr>
      <td style={cell}><b>{FIELD_LABEL[f.key][zh ? 0 : 1]}</b>{f.key === "netCash" ? <div style={small}>{zh ? "本轮到账前的现金 − 有息负债。只有倍数是 EV/ARR 时才需要" : "Cash before this round less debt; needed only for EV/ARR"}</div> : null}{f.conflict ? <div className="badge-unverified" style={{ marginTop: 4 }}>{zh ? "有冲突" : "Conflict"}</div> : null}</td>
      <td style={cell}>
        {f.candidates.length === 0 ? <span style={small}>{zh ? "材料里没有，留空" : "Not stated"}</span> : f.candidates.map((c) => (
          <div key={c.id} style={{ marginBottom: 6 }}>
            <span title={c.quote}>{show(f.key, c, zh)}{c.period ? <span style={small}> · {c.period}</span> : null}{c.nature === "assumption" ? <span style={small}>{zh ? " · 报告自称假设" : " · assumed in the report"}</span> : null}</span>{" "}
            {c.evidenceId ? <button type="button" className="cite-chip" onClick={() => onInspectEvidence?.(c.evidenceId!)}>{sourceLabel(c.materialTitle, draftCitation(c.location, zh), zh)}</button> : <span style={small}>{!zh && c.origin === "deal" ? "Deal settings" : c.materialTitle}</span>}{" "}
            {c.lead ? <span style={small}>{zh ? "未核实线索，不能采用" : "Unverified lead"}</span>
              : c.historical ? <span style={small}>{zh ? "历史数据，仅供对照" : "Historical only"}</span>
              : contestedArr ? null : <button type="button" className="btn-secondary" style={{ padding: "2px 8px", fontSize: 12 }} disabled={disabled} onClick={() => void set(f.key, { action: "confirm", candidateId: c.id, ...picked })}>{zh ? "采用" : "Use"}</button>}
          </div>
        ))}
        {contestedArr && !f.effective ? <button type="button" className="btn-secondary" onClick={onOpenDd}>{zh ? "去尽调对账" : "Reconcile under Conflicts & requests"}</button> : null}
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
            </select> : <select aria-label={zh ? "币种" : "Currency"} value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={disabled}><option value="">{zh ? "选择币种" : "Choose currency"}</option>{Object.keys(CURRENCY_ZH).map((k) => <option key={k}>{k}</option>)}</select>}
            <ValueEntry zh={zh} currency={f.key === "multiple" ? undefined : currency} disabled={disabled} label={`${FIELD_LABEL[f.key][zh ? 0 : 1]}${zh ? "假设" : " assumption"}`} onSubmit={(amount) => set(f.key, { action: "assume", amount, ...picked })} />
            {f.assumed || f.confirmed ? <button type="button" className="btn-secondary" style={{ padding: "2px 8px", fontSize: 12 }} disabled={disabled} onClick={() => void set(f.key, { action: "clear" })}>{zh ? "清除" : "Clear"}</button> : null}
          </div>
        )}
      </td>
      <td style={cell}>{f.effective ? <><b>{show(f.key, f.effective, zh)}</b><div style={small}>{kindLabel(f, zh)}</div></> : <span style={small}>{zh ? "空" : "Blank"}</span>}</td>
    </tr>
  );
}

function ValueEntry({ zh, disabled, label, onSubmit, currency }: { zh: boolean; currency?: string | undefined; disabled: boolean; label: string; onSubmit: (amount: number) => Promise<void> }) {
  const [text, setText] = useState("");
  const amount = parseAmount(text, currency);
  const invalid = text.trim() !== "" && amount == null;
  return (
    <span style={{ ...row, gap: 4 }}>
      <input aria-label={label} placeholder={label} aria-invalid={invalid} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} style={{ width: 130 }} />
      <button type="button" className="btn-secondary" style={{ padding: "2px 8px", fontSize: 12 }} disabled={disabled || amount == null} onClick={() => { void onSubmit(amount!).then(() => setText("")); }}>{zh ? "填入" : "Set"}</button>
      {invalid && <span role="alert" style={small}>{zh ? "请核对格式和币种" : currency !== undefined ? "Check the currency and enter an amount such as 1.2M or 1,200,000." : "Enter a number such as 1.2."}</span>}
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
          <tr key={`${s.amount}:${s.currency}:${s.period}`} style={s.adopted ? { fontWeight: 600 } : undefined}>
            <td style={cell}>{money(s.amount, s.currency, zh)}{s.period && <div style={small}>{s.period}</div>}{s.adopted ? <div style={small}>{zh ? "现在采用" : "In use"}</div> : null}</td>
            <td style={cell}>{s.citations.map((c) => <button key={c.evidenceId ?? c.label} type="button" className="cite-chip" onClick={() => c.evidenceId && onInspectEvidence?.(c.evidenceId)}>{draftCitation(c.label, zh)}</button>)}</td>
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
  const title = <h4 style={{ margin: "0 0 8px", fontSize: 14 }}>{zh ? "什么改变了判断" : "What changed the assessment?"}</h4>;
  const a = draft.approval;
  if (!a || a.stale) {
    return <section className="panel" style={{ padding: 18, marginBottom: 16 }}>{title}<p style={{ ...small, margin: 0 }}>{a
      ? (zh ? "估值草稿的数据变了，上次确认的结果已过期。请到「估值」重新确认。" : "The valuation draft changed since it was confirmed.")
      : (zh ? "估值草稿还没确认，这里不显示数字。请到「估值」确认后再带进来。" : "The valuation draft is not confirmed yet.")}</p></section>;
  }
  const used = a.scenarios.find((s) => s.adopted);
  if (!used || a.scenarios.filter(s => s.adopted).length !== 1) return <p role="alert">{zh ? "估值草稿缺少唯一采用情景，请重新确认。" : "Confirm a single scenario before IC review."}</p>;
  const before = a.scenarios.filter((s) => !s.adopted && s.period === used.period && s.currency === used.currency).sort((x, y) => y.amount - x.amount);
  const note = (data.judgment ?? []).find((j) => j.metricKey === "arr" && j.latest && !j.latest.evidenceWithdrawn)?.latest ?? null;
  const ask = (s: DraftScenarioDto) => (s.askMultiple == null ? "—" : `${s.askMultiple}x`);
  const basis = BASIS_LABEL[a.basis][zh ? 0 : 1];
  const drop = (s: DraftScenarioDto) => `${Math.round((used.valueInAskCurrency! / s.valueInAskCurrency! - 1) * 1000) / 10}%`;
  const priced = before.filter((s) => used.valueInAskCurrency != null && s.valueInAskCurrency != null && s.valueInAskCurrency > 0);
  const steps: Array<[string, React.ReactNode]> = [
    [zh ? "原数字" : "Original", before.length ? before.map((s) => `${money(s.amount, s.currency, zh)}${zh ? "（" : " ("}${s.citations.map((c) => draftCitation(c.label, zh)).join(zh ? "；" : ", ") || "—"}${zh ? "）" : ")"}`).join(" / ") : (zh ? "没有其他说法" : "None")],
    [zh ? "新依据" : "New basis", `${money(used.amount, used.currency, zh)} · ${KIND_LABEL[a.arr.kind][zh ? 0 : 1]}${note ? zh ? `。${note.finding}（${note.author}）` : `. ${note.finding} (${note.author})` : ""}`],
    [zh ? "估值影响" : "Effect on value", <>
      {priced.map((s) => <div key={`${s.amount}:${s.currency}`}>{zh ? `ARR 从 ${money(s.amount, s.currency, zh)} 改成 ${money(used.amount, used.currency, zh)}：按同一个 ${a.multiple}x ${basis}，算出的投前估值从 ${money(s.value!, s.currency, zh)} 变为 ${money(used.value!, used.currency, zh)}（${drop(s)}）；现在的要价折合 ${basis} 从 ${ask(s)} 变成 ${ask(used)}。` : `Implied pre-money ${money(s.value!, s.currency, zh)} → ${money(used.value!, used.currency, zh)} (${drop(s)}); the ask moves from ${ask(s)} to ${ask(used)} ${basis}.`}</div>)}
      {a.netCash ? <div style={small}>{zh ? `投前估值 = 企业价值 ${money(used.product, used.currency, zh)} + 净现金 ${money(a.netCash.amount, a.netCash.currency, zh)}（${KIND_LABEL[a.netCash.kind][0]}）。` : `Pre-money = enterprise value ${money(used.product, used.currency, zh)} + net cash ${money(a.netCash.amount, a.netCash.currency, zh)} (${KIND_LABEL[a.netCash.kind][1]}).`}</div> : null}
    </>],
    [zh ? "放行条件" : "To open the gate", data.riskGate.gate === "blocked" ? releaseCondition(note, zh) : (zh ? "风险闸门目前没有阻断。" : "The risk gate is not blocking.")],
  ];
  return (
    <section className="panel" style={{ padding: 18, marginBottom: 16 }}>
      {title}
      <div style={{ marginBottom: 12 }}><ResultReading zh={zh} arr={a.arr} multiple={{ amount: a.multiple, basis: a.basis, kind: a.multipleKind }} netCash={a.netCash} fxRate={a.fxRate} fxCurrency={a.fxCurrency} preMoney={a.preMoney} blockers={[]} /></div>
      <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "8px 14px", fontSize: 13, lineHeight: 1.6 }}>
        {steps.map(([label, body]) => [<dt key={`${label}t`} style={{ fontWeight: 600 }}>{label}</dt>, <dd key={label} style={{ margin: 0 }}>{body}</dd>])}
      </dl>
      <div style={{ ...small, marginTop: 8 }}>{zh ? `估值由 ${a.author} 确认带入，不等于风险闸门已放行。` : `Confirmed by ${a.author}; this does not open the risk gate.`}</div>
    </section>
  );
}
