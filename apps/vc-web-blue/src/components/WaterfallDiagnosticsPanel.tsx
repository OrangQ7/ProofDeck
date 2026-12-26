import { AlertTriangle, ArrowRight, ArrowUpRight, Check, ChevronDown, FileSearch, Loader2, RefreshCw, Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  vcApi,
  type DealDiagnosticsReportDto,
  termEvidenceFields,
  type EvidenceItem,
  type JudgmentSubjectDto,
  type WaterfallInputDto,
  type WaterfallResponseDto,
  type WaterfallOutputDto,
} from "../api";
import type { Locale } from "../i18n";
import { currencyUnit, fmtMoneyM, percentValue } from "../transaction-display";
import { LoadFailure } from "./LoadFailure";
import { describeDilution, switchDilutionMode, waterfallTermsLabel } from "../waterfall-scenario";
import { sourceLabel } from "../text";
import { evidenceStory } from "../evidence-story";
import { noteSummary, subjectTitle } from "../judgment-display";

interface WaterfallDiagnosticsPanelProps {
  onBack: () => void;
  evidence: EvidenceItem[];
  onOpenValuation: () => void;
  onOpenReview?: () => void;
  judgments?: JudgmentSubjectDto[];
  dealId: string;
  locale: Locale;
  onInspectEvidence: (evidenceId: string) => void;
  onDiagnosticsLoaded?: (diag: DealDiagnosticsReportDto) => void;
}

export function WaterfallDiagnosticsPanel({
  dealId,
  locale,
  onBack,
  evidence,
  onOpenValuation,
  onOpenReview,
  judgments,
  onInspectEvidence,
  onDiagnosticsLoaded,
}: WaterfallDiagnosticsPanelProps) {
  const [diag, setDiag] = useState<DealDiagnosticsReportDto | null>(null);
  const [draft, setDraft] = useState<WaterfallInputDto | null>(null);
  const [output, setOutput] = useState<WaterfallOutputDto | null>(null);
  const [saved, setSaved] = useState<WaterfallResponseDto | null>(null);
  const [hypotheticalMode, setHypotheticalMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const zh = locale === "zh";
  const onDiagnosticsLoadedRef = useRef(onDiagnosticsLoaded);
  onDiagnosticsLoadedRef.current = onDiagnosticsLoaded;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setError(null);
    try {
      const [dRes, wRes] = await Promise.all([
        vcApi.diagnostics(dealId),
        vcApi.waterfall(dealId),
      ]);
      setDiag(dRes);
      onDiagnosticsLoadedRef.current?.(dRes);
      setDraft(wRes.input);
      setOutput(wRes.output);
      setSaved(wRes);
      setUpdatedAt(Date.now());
    } catch (error) {
      setLoadError({ error });
    } finally {
      setLoading(false);
    }
  }, [dealId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!draft || !saved || loading || saving) return;
    setSaving(true);
    setSavedToast(false);
    setError(null);
    try {
      const res = await vcApi.saveWaterfall(dealId, draft, saved.version);
      setSaved(res);
      setDraft(res.input);
      setOutput(res.output);
      setUpdatedAt(Date.now());
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (loadError && (!diag || !draft || !output)) {
    return <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} />;
  }
  if (!diag || !draft || !output) {
    return (
      <div className="panel" style={{ padding: 28, textAlign: "center", color: "var(--muted)" }}>
        <Loader2 size={18} className="spin" style={{ marginBottom: 6 }} />
        <div>{zh ? "正在加载交易结构与退出瀑布模型…" : "Loading deal structure & exit waterfall…"}</div>
      </div>
    );
  }

  const cur = currencyUnit(output.currency);
  const fmtM = (n: number | null | undefined) => fmtMoneyM(n, output.currency);
  const savedStatus = saved?.input.termsStatus;
  const showWaterfallModel = Boolean(saved?.persisted) || hypotheticalMode;
  const dirty = JSON.stringify(saved?.input) !== JSON.stringify(draft);
  const sources = evidence.filter((item) => !item.disabledAt && !item.publicLead && item.evidenceType !== "analyst_note");
  const validConversion = !draft.safeNote || (draft.safeNote.amount > 0 &&
    (draft.safeNote.valuationCap === null || draft.safeNote.valuationCap > 0) &&
    (draft.safeNote.capBasis !== "post_money" || (draft.safeNote.valuationCap ?? 0) > draft.safeNote.amount));
  const minCap = draft.liquidationMultiple + draft.annualDividendPct * draft.holdingYears;
  const termsIssue = !(draft.esopPoolPct >= 0 && draft.esopPoolPct <= .4)
    ? (zh ? "期权池比例需在 0–40% 之间。" : "The option pool must be 0–40%.")
    : draft.priorLiquidationStack < 0
      ? (zh ? "前轮优先额不能为负。" : "Prior preferences cannot be negative.")
      : draft.participating && draft.participationCapMultiple != null && draft.participationCapMultiple + 1e-10 < minCap
        ? (zh ? `参与上限不得低于优先清算倍数与累计股息之和 ${minCap}×。` : `The cap must cover the preference plus dividends (${minCap}×).`)
        : null;
  const readyToSave = validConversion && !termsIssue && (draft.termsStatus !== "verified" || termEvidenceFields.every((field) =>
    sources.some((item) => item.id === draft.termEvidence?.[field])));
  const sourceLabels = {
    seniority: zh ? "清算顺位与倍数" : "Liquidation seniority and multiple",
    conversion: zh ? "转换条款" : "Conversion terms",
    participation: zh ? "参与分配条款" : "Participation terms",
    cap: zh ? "参与上限或无上限约定" : "Participation cap or uncapped provision",
  };
  function updateDraft(next: WaterfallInputDto) {
    if (draft?.termsStatus === "verified") {
      setDraft({ ...next, termsStatus: "entered", termEvidence: {} });
      return;
    }
    setDraft(next);
  }

  const { preMoneyValuation: pre, investmentAmount: cheque } = draft;
  const round = draft.roundRaiseAmount ?? cheque;
  const allocated = Number.isFinite(round) && round > 0 && cheque >= 0 && cheque <= round;
  function leave(next:()=>void) {
    if(saving) return;
    if(!dirty || window.confirm(zh?"分配条款尚未保存。要放弃本次修改吗？":"Discard your unsaved term changes?")) next();
  }
  const editBaseline = (
    <button type="button" className="wf-link" disabled={saving} onClick={()=>leave(onOpenValuation)}>
      {zh ? "编辑估值基准" : "Edit in Valuation"} <ArrowUpRight size={14}/>
    </button>
  );
  const save = (position:"head"|"editor") => (
    <button type="button" className={position==="head"?"btn-primary wf-save":"btn-primary wf-apply"} onClick={() => void handleSave()}
      disabled={!showWaterfallModel || !readyToSave || loading || saving}>
      {saving ? <Loader2 size={14} className="spin"/> : savedToast && !dirty ? <Check size={14}/> : <Save size={14}/>}
      {savedToast && !dirty ? (zh ? "已保存并重算" : "Saved") : (zh ? "保存并重算" : "Save & recalculate")}
    </button>
  );
  const shareholderNames:Record<string,string> = {
    founders:"创始人", existing_investors:"原股东", safe_holders:"SAFE / 可转债持有人",
    esop:"期权池", new_investor:"本基金", other_current_investors:"同轮其他投资人", future_investors:"后续投资人"
  };

  return (
    <div className="model-sheet waterfall-sheet lens-returns finance-paper" data-dirty={dirty}>
      <header className="finance-head">
        <h2>{zh ? "条款与回报" : "Terms & returns"}</h2>
        <div className="wf-actions">
          {showWaterfallModel && <span role="status" className="wf-status">{waterfallTermsLabel(savedStatus, zh)}</span>}
          <button type="button" className="btn-secondary" onClick={() => leave(()=>void load())} disabled={loading || saving}>
            <RefreshCw size={13} />{zh ? "重置" : "Reload"}
          </button>
          {showWaterfallModel && save("head")}
        </div>
      </header>
      {loadError && <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} updatedAt={updatedAt} />}
      {error && <p role="alert" className="wf-warning"><AlertTriangle size={14}/> {error}</p>}

      {!showWaterfallModel ? (
        <div className="wf-intro model-waterfall">
          <section>
            <div className="wf-line">
              <span>{zh ? "本轮融资总额" : "Total round"}</span>{editBaseline}
            </div>
            <strong className="wf-numeral">{fmtM(round)}</strong>
            {allocated && <div className="wf-split" aria-hidden="true">
              <span style={{width: cheque / round * 100 + "%"}}/>
            </div>}
            <dl className="wf-funding">
              <div><dt><i className="wf-swatch"/>{zh ? "本基金拟投" : "Fund cheque"}</dt><dd>{fmtM(cheque)}</dd></div>
              {allocated && <div><dt><i className="wf-swatch wf-diff"/>{zh ? "其余募资" : "Remainder"}</dt><dd>{fmtM(round - cheque)}</dd></div>}
            </dl>
            <p className="wf-foot">{zh ? "试算投前估值 " : "Modeled pre-money "}{fmtM(pre)} · {zh ? "取自估值模型，待核实。" : "From the valuation model, pending confirmation."}</p>
          </section>
          <aside>
            <h3>{zh ? "退出时，基金能拿回多少？" : "What does the fund receive at exit?"}</h3>
            <p>{zh ? "尚未保存分配条款。可先用假设试算，再按协议核对清算顺位、转换条件和参与上限。" :
              "No terms saved. Model a scenario, then check priority, conversion and participation caps against the agreement."}</p>
            <button type="button" className="btn-primary wf-start" onClick={() => setHypotheticalMode(true)}>
              {zh ? "用假设条款试算" : "Open Hypothetical Term Modeling"}<ArrowRight size={16}/>
            </button>
          </aside>
        </div>
      ) : (
        <div className="model-waterfall">
          {dirty && <p role="status" className="wf-warning">{zh ? "条款有未保存的修改。下方分配仍按上次计算结果展示。" : "Unsaved edits. The figures below reflect the last calculation."}</p>}
          <PayoffCurve output={output} zh={zh} />
          {output.illusionAlerts.length>0 && <div className="wf-alerts">{output.illusionAlerts.map(a=>(
            <p key={a.code} data-severity={a.severity}>{explainTerm(a,saved,zh)}</p>
          ))}</div>}
          <section className="wf-baseline">
            <div className="wf-line"><h3>{zh?"交易基准":"Transaction inputs"}</h3>{editBaseline}</div>
            <dl className="wf-digits">
              <div><dt>{zh?"名义投前":"Pre-money"}</dt><dd>{fmtM(output.headlinePreMoney)}</dd></div>
              <div><dt>{zh?"整轮募资":"Round"}</dt><dd>{fmtM(round)}</dd></div>
              <div><dt>{zh?"本基金拟投":"Fund cheque"}</dt><dd>{fmtM(cheque)}</dd></div>
              <div><dt>{zh?"投后估值":"Post-money"}</dt><dd>{fmtM(output.headlinePostMoney)}</dd></div>
              <div><dt>{zh?"创始人实际投前":"Effective founder pre"}</dt><dd>{fmtM(output.effectivePreMoneyForFounders)}</dd></div>
            </dl>
            {round > cheque && <p className="wf-foot">{zh ? "同轮其他投资人的股比单列。其清算条款未建模，回报计入其他股东。" : "Co-investor stakes are shown separately. Their preferences are not modeled and their payouts are pooled with other holders."}</p>}
          </section>

          <div className="wf-edit-grid">
            <section className="wf-editor">
              <h3>{zh?"分配条款":"Distribution terms"}</h3>
              <fieldset className="model-terms" disabled={saving} style={{ border: 0, padding: 0, margin: "0 0 14px", minWidth: 0 }}>
                <label className="field-label">
                  <span>{zh ? "条款来源" : "Term status"}</span>
                  <select value={draft.termsStatus ?? "hypothetical"} onChange={(e) => setDraft({
                    ...draft, termsStatus: e.target.value as NonNullable<WaterfallInputDto["termsStatus"]>,
                  })}>
                    <option value="hypothetical">{waterfallTermsLabel("hypothetical", zh)}</option>
                    <option value="entered">{waterfallTermsLabel("entered", zh)}</option>
                    <option value="verified">{waterfallTermsLabel("verified", zh)}</option>
                  </select>
                </label>
                {draft.termsStatus === "verified" && (
                  <div>
                    <p>{zh ? "逐项核对当前模型的输入，选择支持它的原文。无需参与上限时，引用相应约定。" : "Check each model input against its source, including any provision that sets no participation cap."}</p>
                    {termEvidenceFields.map((field) => (
                      <div key={field} style={{ display: "flex", alignItems: "end", gap: 8 }}>
                        <label className="field-label" style={{ flex: 1 }}>
                          <span>{sourceLabels[field]}</span>
                          <select value={draft.termEvidence?.[field] ?? ""} onChange={(e) => setDraft({
                            ...draft, termEvidence: { ...draft.termEvidence, [field]: e.target.value },
                          })}>
                            <option value="">{zh ? "选择原文" : "Select source"}</option>
                            {sources.map((item) => <option key={item.id} value={item.id}>{item.materialTitle} · {item.locationValue}</option>)}
                          </select>
                        </label>
                        {draft.termEvidence?.[field] && (
                          <button type="button" className="btn-secondary" onClick={() => onInspectEvidence(draft.termEvidence![field]!)}>{zh ? "查看原文" : "View source"}</button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <label className="field-label">
                  <span>{zh ? "退出稀释情景" : "Exit dilution scenario"}</span>
                  <select value={draft.dilutionMode ?? "baseline"} onChange={(e) => {
                    const next = e.target.value as "baseline" | "local";
                    if (saved) setDraft(switchDilutionMode(draft, next, saved));
                  }}>
                    <option value="baseline">{zh ? "跟随估值基准" : "Follow valuation baseline"}</option>
                    <option value="local">{zh ? "仅调整本页稀释假设" : "Set dilution for this page"}</option>
                  </select>
                </label>
                {draft.dilutionMode === "local" && draft.futureRounds.map((round, index) => (
                  <label className="field-label" key={index}>
                    <span>{round.name} ({zh ? "稀释 %" : "dilution %"})</span>
                    <input type="number" min={0} max={70} step={0.1} value={percentValue(round.dilutionPct)}
                      onChange={(e) => setDraft({ ...draft, futureRounds: draft.futureRounds.map((item, i) =>
                        i === index ? { ...item, dilutionPct: Math.min(70, Math.max(0, Number(e.target.value))) / 100 } : item) })} />
                  </label>
                ))}
                {draft.dilutionMode === "local" && <button type="button" className="btn-secondary" onClick={() =>
                  setDraft({ ...draft, futureRounds: [...draft.futureRounds, { name: `Round ${draft.futureRounds.length + 1}`, dilutionPct: 0 }] })
                }>{zh ? "添加稀释轮次" : "Add dilution round"}</button>}
              </fieldset>
              <fieldset className="wf-inputs" disabled={saving} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, border: 0, margin: 0, padding: 0, minWidth: 0 }}>
                <label className="field-label">
                  <span>{zh ? "ESOP 期权池 (%)" : "ESOP Pool (%)"}</span>
                  <input
                    type="number"
                    min={0} max={40} step="any"
                    value={percentValue(draft.esopPoolPct)}
                    onChange={(e) => updateDraft({ ...draft, esopPoolPct: Number(e.target.value) / 100 })}
                  />
                </label>
                <label className="field-label">
                  <span>{zh ? "ESOP 稀释归属" : "ESOP Timing"}</span>
                  <select
                    value={draft.esopTiming}
                    onChange={(e) => updateDraft({ ...draft, esopTiming: e.target.value as "pre_money" | "post_money" })}
                  >
                    <option value="pre_money">{zh ? "投前预留期权池" : "Pre-Money (Founder Dilutes)"}</option>
                    <option value="post_money">{zh ? "投后同比例稀释" : "Post-Money (Pro-Rata)"}</option>
                  </select>
                </label>
                <label className="field-label">
                  <span>{zh ? "清算优先倍数 (×)" : "Liquidation Pref (x)"}</span>
                  <select
                    value={draft.liquidationMultiple}
                    onChange={(e) => updateDraft({ ...draft, liquidationMultiple: Number(e.target.value) })}
                  >
                    <option value={1}>1.0×</option>
                    <option value={1.5}>1.5×</option>
                    <option value={2}>2.0×</option>
                    <option value={3}>3.0×</option>
                  </select>
                </label>
                <label className="field-label">
                  <span>{zh ? "优先股类型" : "Preferred Type"}</span>
                  <select
                    value={draft.participating ? "participating" : "convertible"}
                    onChange={(e) => updateDraft({ ...draft, participating: e.target.value === "participating" })}
                  >
                    <option value="convertible">{zh ? "非参与型优先股" : "Convertible (Non-Participating)"}</option>
                    <option value="participating">{zh ? "双重参与优先股" : "Participating (Double Dip)"}</option>
                  </select>
                </label>
                {draft.participating && (
                  <label className="field-label">
                    <span>{zh ? "参与上限倍数 (空=无上限)" : "Participation Cap (x, blank=uncapped)"}</span>
                    <input
                      type="number"
                      step="0.5"
                      placeholder={zh?"无上限":"Uncapped"}
                      value={draft.participationCapMultiple ?? ""}
                      onChange={(e) =>
                        updateDraft({
                          ...draft,
                          participationCapMultiple: e.target.value === "" ? null : Number(e.target.value),
                        })
                      }
                    />
                  </label>
                )}
                <label className="field-label">
                  <span>{zh ? "SAFE / 可转债转换" : "SAFE / note conversion"}</span>
                  <select value={draft.safeNote ? "modeled" : "none"} onChange={(e) => updateDraft({
                    ...draft, safeNote: e.target.value === "none" ? null : { amount: 0, valuationCap: null, discountPct: 0 },
                  })}>
                    <option value="none">{zh ? "本情景无转换" : "No conversion in this scenario"}</option>
                    <option value="modeled">{zh ? "录入转换参数" : "Enter conversion terms"}</option>
                  </select>
                </label>
                {draft.safeNote && (
                  <>
                    <label className="field-label">
                      <span>{zh ? `转换本金 (${cur}M)` : `Principal (${cur}M)`}</span>
                      <input type="number" min={0} step={0.01} value={draft.safeNote.amount} onChange={(e) =>
                        updateDraft({ ...draft, safeNote: { ...draft.safeNote!, amount: Math.max(0, Number(e.target.value)) } })} />
                    </label>
                    <label className="field-label">
                      <span>{zh ? "转换上限口径" : "Valuation cap basis"}</span>
                      <select value={draft.safeNote.capBasis ?? "pre_money"} onChange={(e) =>
                        updateDraft({ ...draft, safeNote: { ...draft.safeNote!, capBasis: e.target.value as "pre_money" | "post_money" } })}>
                        <option value="pre_money">{zh ? "投前" : "Pre-money"}</option>
                        <option value="post_money">{zh ? "投后" : "Post-money"}</option>
                      </select>
                    </label>
                    <label className="field-label">
                      <span>{zh ? `转换估值上限 (${cur}M)` : `Valuation cap (${cur}M)`}</span>
                      <input type="number" min={0} step={0.01} value={draft.safeNote.valuationCap ?? ""} onChange={(e) =>
                        updateDraft({ ...draft, safeNote: { ...draft.safeNote!, valuationCap: e.target.value === "" ? null : e.target.valueAsNumber } })} />
                    </label>
                    <label className="field-label">
                      <span>{zh ? "转换折扣 (%)" : "Conversion discount (%)"}</span>
                      <input type="number" min={0} max={60} step={0.1} value={percentValue(draft.safeNote.discountPct)} onChange={(e) =>
                        updateDraft({ ...draft, safeNote: { ...draft.safeNote!, discountPct: Math.min(60, Math.max(0, Number(e.target.value))) / 100 } })} />
                    </label>
                  </>
                )}
                {!validConversion && <small role="status">{zh ? "转换本金及已填上限需大于零，投后上限需高于本金。" : "Use a positive principal and a positive cap if entered. A post-money cap must exceed principal."}</small>}
                <label className="field-label">
                  <span>{zh ? "清算顺位" : "Liquidation seniority"}</span>
                  <select disabled={saving} value={draft.seniority} onChange={(e) => updateDraft({
                    ...draft, seniority: e.target.value as WaterfallInputDto["seniority"],
                  })}>
                    <option value="pari_passu">{zh ? "同等顺位" : "Pari passu"}</option>
                    <option value="senior">{zh ? "优先于前轮" : "Senior to prior stack"}</option>
                  </select>
                </label>
                <label className="field-label">
                  <span>{zh ? `前轮清算优先额 (${cur}M)` : `Prior Liq. Stack (${cur}M)`}</span>
                  <input
                    type="number"
                    step="1"
                    min={0} value={draft.priorLiquidationStack}
                    onChange={(e) => updateDraft({ ...draft, priorLiquidationStack: Number(e.target.value) })}
                  />
                </label>
              </fieldset>
              {!readyToSave && draft.termsStatus==="verified" && termEvidenceFields.some(field=>!sources.some(item=>item.id===draft.termEvidence?.[field])) &&
                <p className="wf-warning" role="status">{zh?"补全四项条款原文后，才能保存为已核验。":"Link a source for each of the four terms before saving as verified."}</p>}
              {termsIssue && <p className="wf-warning" role="alert">{termsIssue}</p>}
              <div className="wf-actions">{save("editor")}{error && <span role="alert">{error}</span>}</div>
            </section>
            <section className="wf-ownership">
              <h3>{zh?"股权稀释":"Ownership & dilution"}</h3>
              <p className="wf-stake">{zh ? "基金持股" : "Fund ownership"} <b>{output.newInvestorPostRoundPct}%</b> <ArrowRight size={15}/> <b>{output.newInvestorFinalExitPct}%</b></p>
              {saved?.scenario && <p className="wf-foot">{describeDilution(saved, zh)}</p>}
              <table className="data-table" style={{ width: "100%", fontSize: 12, marginBottom: 12 }}>
                <thead>
                  <tr>
                    <th>{zh ? "股东" : "Stakeholder"}</th>
                    <th style={{ textAlign: "right" }}>{zh ? "本轮前" : "Pre"}</th>
                    <th style={{ textAlign: "right" }}>{zh ? "本轮后" : "Post"}</th>
                    <th style={{ textAlign: "right" }}>{zh ? "退出时" : "At Exit"}</th>
                  </tr>
                </thead>
                <tbody>
                  {output.capTable.map((row) => (
                    <tr key={row.key} className={row.key === "new_investor" ? "model-fund-row" : undefined}>
                      <td style={{ fontWeight: row.key === "new_investor" || row.key === "founders" ? 600 : 400 }}>{zh ? (shareholderNames[row.key] ?? row.label) : row.label}</td>
                      <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{row.preRoundPct}%</td>
                      <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{row.postRoundPct}%</td>
                      <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{row.finalExitPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {output.roundByRoundDilution.length>0 && <>
                <h4>{zh?"逐轮稀释后持股":"Ownership by round"}</h4>
                <table className="data-table">
                  <thead><tr><th>{zh?"轮次":"Round"}</th><th>{zh?"创始人":"Founders"}</th><th>{zh?"本基金":"Fund"}</th></tr></thead>
                  <tbody>{output.roundByRoundDilution.map((r,i)=>(
                    <tr key={i}><td>{r.roundName}</td><td>{r.founderPct}%</td><td>{r.newInvestorPct}%</td></tr>
                  ))}</tbody>
                </table>
              </>}
            </section>
          </div>
        </div>
      )}
      <SourceChecks diag={diag} zh={zh} inspect={onInspectEvidence} judgments={judgments}
        review={onOpenReview && !saving ? ()=>leave(onOpenReview) : undefined}/>
    </div>
  );
}

/** Select a backend sample by index. Threshold labels are exact and are never relabelled as sampled exits. */
function PayoffCurve({output,zh}:{output:WaterfallOutputDto;zh:boolean}) {
  const {curve,thresholds:t} = output;
  const [index,select] = useState(()=> Math.floor(curve.length/2));
  const money = (amount:number)=>fmtMoneyM(amount,output.currency);
  const p = curve[Math.min(index,curve.length-1)];
  if (!p) return <p>{zh?"暂时没有可展示的退出情景。":"No exit samples available."}</p>;
  const maxX = Math.max(...curve.map(sample=>sample.exitValue),1);
  const maxY = Math.max(...curve.map(sample=>Math.max(sample.founderPayoff,sample.newInvestorPayoff)),1);
  const x = (amount:number)=>100*amount/maxX;
  const y = (amount:number)=>100-98*amount/maxY;
  const points = (key:"founderPayoff"|"newInvestorPayoff")=>curve.map(q=>x(q.exitValue)+","+y(q[key])).join(" ");
  const regimes:Record<string,string> = {
    preference_waterfall:zh?"优先清算":"Preference",
    participating_double_dip:zh?"参与分配":"Participating",
    capped_participating:zh?"已达参与上限":"Participation cap reached",
    converted_to_common:zh?"转为普通股":"Converted to common"
  };
  const thresholds = [
    {name:zh?"优先清算金额":"Preference amount",value:t.preferenceThreshold,exit:false},
    {name:zh?"转股门槛":"Conversion exit",value:t.conversionThreshold,exit:true},
    {name:zh?"触及参与上限":"Participation cap hit",value:t.capHitThreshold,exit:true},
    {name:zh?"转普通股门槛":"Switch to common",value:t.commonSwitchThreshold,exit:true}
  ];
  return (
    <section className="wf-simulation">
      <div>
        <div className="wf-line">
          <span>{zh?"假设退出金额":"Exit scenario"}</span>
          <span className="wf-helper">{zh?"拖动竖线查看分配":"Drag the cursor to explore"}</span>
        </div>
        <strong className="wf-numeral wf-exit-value">{money(p.exitValue)}</strong>
        <div className="wf-chart-key">
          <span><i/>{zh?"本基金":"Fund"}</span>
          <span><i/>{zh?"创始人":"Founders"}</span>
        </div>
        <div className="wf-curve">
          {[0,.5,1].map(f=><span key={f} className="wf-ytick" style={{top:y(f*maxY)+"%"}}>{money(f*maxY)}</span>)}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {[0,.25,.5,.75,1].map(f=><line key={f} x1={0} x2={100} y1={y(maxY*f)} y2={y(maxY*f)} stroke="var(--pd-rule)" vectorEffect="non-scaling-stroke"/>)}
            {thresholds.map(({name,value,exit})=>exit && value!=null && value>0 && value<=maxX &&
              <line key={name} x1={x(value)} x2={x(value)} y1={0} y2={100} stroke="#9eb1d8" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>)}
            <polyline points={points("founderPayoff")} stroke="var(--pd-ink)" strokeDasharray="5 4" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke"/>
            <polyline points={points("newInvestorPayoff")} stroke="var(--pd-blue)" strokeWidth="3" fill="none" vectorEffect="non-scaling-stroke"/>
          </svg>
          <span className="wf-cursor" style={{left:x(p.exitValue)+"%"}}>
            <i style={{top:y(p.founderPayoff)+"%"}}/>
            <i style={{top:y(p.newInvestorPayoff)+"%"}}/>
          </span>
          <input type="range" min={0} max={curve.length-1} step={1} value={Math.min(index,curve.length-1)}
            aria-label={zh?"假设退出金额":"Exit scenario"}
            aria-valuetext={money(p.exitValue)+(zh?"，基金回报 ":", fund proceeds ")+money(p.newInvestorPayoff)+", "+p.newInvestorMoic+"×"}
            onChange={event=>select(Number(event.target.value))}/>
          <div className="wf-xaxis"><span>0</span><span>{money(maxX*.5)}</span><span>{money(maxX)}</span></div>
        </div>
      </div>
      <aside>
        <div className="wf-line"><span>{zh?"基金回报倍数":"Fund MOIC"}</span><span className="wf-regime">{regimes[p.regime]??p.regime}</span></div>
        <strong className="wf-numeral wf-moic">{p.newInvestorMoic.toFixed(2)}×</strong>
        <dl className="wf-payouts">
          <div><dt>{zh?"本基金收回":"Fund proceeds"}</dt><dd>{money(p.newInvestorPayoff)}</dd></div>
          <div><dt>{zh?"创始人":"Founders"}</dt><dd>{money(p.founderPayoff)}</dd></div>
          <div><dt>{zh?"其余股东":"Other holders"}</dt><dd>{money(p.otherCommonAndPriorPayoff)}</dd></div>
        </dl>
        <dl className="wf-thresholds">
          {thresholds.map(({name,value})=>value!=null&&<div key={name}><dt>{name}</dt><dd>{money(value)}</dd></div>)}
        </dl>
      </aside>
    </section>
  );
}

/** Explain only results from the last completed run, even when edits are pending. */
function explainTerm(a:WaterfallOutputDto["illusionAlerts"][number], result:WaterfallResponseDto | null, zh:boolean) {
  if(!zh || !result) return <><strong>{a.title}</strong> {a.detail}</>;
  const {input,output}=result;
  const t=output.thresholds;
  const money=(n:number|null)=>fmtMoneyM(n,output.currency);
  switch(a.code){
    case "option_pool_shuffle":
      return <><strong>投前预留期权池</strong> 创始人持股减少 {output.optionPoolShuffleFounderCostPct} 个百分点，实际投前估值由 {money(output.headlinePreMoney)} 降至 {money(output.effectivePreMoneyForFounders)}。</>;
    case "liq_pref_above_1x":
      return <><strong>{input.liquidationMultiple}× 清算优先权</strong> 本基金可优先于普通股获得 {money(t.preferenceThreshold)}，实际分配取决于退出金额与清算顺位。</>;
    case "uncapped_double_dip":
      return <><strong>参与分配无上限</strong> 本基金先按 {money(t.preferenceThreshold)} 优先清算，随后还可按 {output.newInvestorFinalExitPct}% 的股比参与剩余分配。</>;
    case "capped_double_dip":
      return <><strong>参与上限 {input.participationCapMultiple}×</strong> 退出价达 {money(t.capHitThreshold)} 时触及上限，达 {money(t.commonSwitchThreshold)} 时转为普通股。</>;
    case "liquidation_stack_overhang":
      return <><strong>前轮清算优先额 {money(input.priorLiquidationStack)}</strong> {input.seniority==="senior"?"本轮优先于前轮。":"本轮与前轮享有同等顺位。"}</>;
    default: return <><strong>{a.title}</strong> {a.detail}</>;
  }
}

function SourceChecks({diag,zh,inspect,judgments,review}:{
  diag:DealDiagnosticsReportDto;zh:boolean;inspect:(id:string)=>void;judgments?:JudgmentSubjectDto[];review?:()=>void;
}){
  const cash=diag.cashValley;
  const cashLabel={
    covered:zh?"现金充足":"Covered", tight:zh?"跑道偏紧":"Tight runway",
    underfunded:zh?"资金缺口":"Funding gap", insufficient_data:zh?"待补月度现金流":"Forecast needed"
  };
  function cite(ref:typeof cash.evidence[number]){
    return <button type="button" key={ref.evidenceId} className="wf-link" onClick={()=>inspect(ref.evidenceId)}>
      <FileSearch size={14}/>{sourceLabel(ref.materialTitle,ref.locationValue,zh)}
    </button>;
  }
  return (
    <section className="wf-checks model-diagnostics">
      <h3>{zh?"原文核查":"Document checks"}</h3>
      <details open={diag.termSheetFlags.length>0}>
        <summary>{zh?"优先权与保护条款":"Preference & protection clauses"}
          <span data-flag={diag.termSheetFlags.length>0}>{diag.termSheetFlags.length ? (zh?diag.termSheetFlags.length+" 项待核实":diag.termSheetFlags.length+" to review") : (zh?"未发现异常":"No flags")}</span>
          <ChevronDown size={15}/>
        </summary>
        {diag.termSheetFlags.length===0 && <p>{zh?"在现有材料中未找到超过 1 倍的清算优先权、双重参与或棘轮条款。":"No preference above 1×, double participation or ratchet clause found in the available documents."}</p>}
        {diag.termSheetFlags.map(f=><article key={f.id}>
          <b data-severity={f.severity}>{f.severity==="critical"&&(zh?"高风险 · ":"Critical · ")}{zh?f.titleZh:f.titleEn}</b>
          <p>{zh?f.explanationZh:f.explanationEn}</p>{cite(f.evidence)}
        </article>)}
      </details>
      <details open={diag.sanityChecks.length>0}>
        <summary>{zh?"数据一致性":"Consistency checks"}
          <span data-flag={diag.sanityChecks.length>0}>{diag.sanityChecks.length ? (zh?diag.sanityChecks.length+" 项待核实":diag.sanityChecks.length+" to review") : (zh?"未发现异常":"No flags")}</span>
          <ChevronDown size={15}/>
        </summary>
        {diag.sanityChecks.length===0 && <p>{zh?"未发现数字矛盾或明显偏离常规区间的指标。":"No conflicting figures or extreme outliers were detected."}</p>}
        {diag.sanityChecks.map(c=>{
          const subject=c.id.startsWith("sanity-impossible-conflict-")
            ? judgments?.find(s=>s.key==="conflict:"+c.id.slice("sanity-impossible-conflict-".length))
            : undefined;
          const story=subject && subject.sources.length>=2 ? evidenceStory(subject,zh) : null;
          if(subject && story) return (
            <article className="wf-crosscheck" key={c.id}>
              <b>{subjectTitle(subject,zh)}</b>
              <div>
                <div className="wf-sources">
                  {story.sources.map(item=><button key={item.src.claimId} type="button"
                    disabled={!item.src.evidenceId} className="wf-link"
                    onClick={()=>item.src.evidenceId&&inspect(item.src.evidenceId)}>
                    <span>{item.label||item.file}</span>
                    <strong>{item.number} {item.unit}</strong>
                    {item.src.evidenceId&&<ArrowUpRight size={13}/>}
                  </button>)}
                </div>
                {subject.latest && <p>{noteSummary(subject.latest,zh)}</p>}
                <details className="wf-check-reason">
                  <summary>{zh?"查看核查说明":"View check notes"} <ChevronDown size={13}/></summary>
                  <p>{zh?c.detailZh:c.detailEn}</p>
                </details>
              </div>
            </article>
          );
          return <article key={c.id}>
            <b>{zh?c.titleZh:c.titleEn}<small>{zh?({impossible:"数值矛盾",implausible:"显著偏离",improbable:"存疑"})[c.tier]:c.tier}</small></b>
            <p>{zh?c.detailZh:c.detailEn}</p>{c.evidence&&cite(c.evidence)}
          </article>;
        })}
        {!!diag.sanityChecks.length && review && <button className="wf-link wf-review" type="button" onClick={review}>
          {zh?"核对冲突与补件":"Review discrepancies"} <ArrowRight size={14}/>
        </button>}
      </details>
      <details open={cash.status==="underfunded"||cash.conflatesProfitWithCash||diag.privateCleanupFlags.length>0}>
        <summary>{zh?"现金流与财务调整":"Cash flow & adjustments"}
          <span data-flag={cash.status==="underfunded"||cash.status==="tight"}>{cashLabel[cash.status]}</span><ChevronDown size={15}/>
        </summary>
        <p>{zh?cash.summaryZh:cash.summaryEn}</p>{cash.evidence.map(cite)}
        {cash.conflatesProfitWithCash && <p className="wf-warning">{zh?"利润表盈亏平衡不代表现金流转正，需核对应收与存货占用。":"Check the impact of receivables and inventory on operating cash flow separately from P&L break-even."}</p>}
        {diag.privateCleanupFlags.map(c=><article key={c.id}>
          <b data-severity={c.severity}>{zh?c.titleZh:c.titleEn}</b>
          <p>{zh?c.detailZh:c.detailEn}</p>{c.evidence&&cite(c.evidence)}
        </article>)}
      </details>
    </section>
  );
}
