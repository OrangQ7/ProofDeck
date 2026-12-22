import { AlertTriangle, Check, Loader2, RefreshCw, Save, TrendingUp } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  ApiRequestError,
  vcApi,
  type ValuationInputDto,
  type ValuationOutputDto,
} from "../api";
import type { Locale } from "../i18n";
import { inDemo } from "../case-mode";
import { LoadFailure } from "./LoadFailure";
import { ValuationDraftPanel } from "./ValuationDraftPanel";
import { arrBasisLabel, groundedRange, groundedTransaction, sourceLabel, transactionGrounded, trialReasons, valuationGrounding } from "../transaction-display";
import { cleanCitation, dimensionLabel } from "../text";

interface ValuationPanelProps {
  onBack: () => void;
  version?: unknown;
  onInspectEvidence?: (id: string) => void;
  dealId: string;
  locale: Locale;
  onUpdated?: (output: ValuationOutputDto) => void;
  onOpenDd?: () => void;
  /** A report was uploaded here, so the deal's materials and conflicts changed. */
  onMaterialsChanged?: () => void;
}

export interface ValuationPanelHandle {
  leave: (navigate: () => void) => void;
}

interface ValuationDraft {
  input: ValuationInputDto;
  peersText: string;
  basedOn: string;
  version?: string;
}

function readDraft(key: string): ValuationDraft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as ValuationDraft | null;
    return value?.input?.vcm && value.input.comps && Array.isArray(value.input.scenarios)
      && typeof value.peersText === "string" ? value : null;
  } catch {
    return null;
  }
}

export const ValuationPanel = forwardRef<ValuationPanelHandle, ValuationPanelProps>(function ValuationPanel(
  { dealId, locale, version, onBack, onUpdated, onInspectEvidence, onOpenDd, onMaterialsChanged }, ref,
) {
  const [draft, setDraft] = useState<ValuationInputDto | null>(null);
  const [output, setOutput] = useState<ValuationOutputDto | null>(null);
  const [peersText, setPeersText] = useState("");
  const [savedInput, setSavedInput] = useState<ValuationInputDto | null>(null);
  const [pendingNavigation, setPendingNavigation] = useState<{ navigate: () => void } | null>(null);
  const [draftStorageError, setDraftStorageError] = useState(false);
  const draftKey = `proofdeck:valuation-draft:v2:${dealId}`;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState("");
  const [stale, setStale] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [showAllMethods, setShowAllMethods] = useState(false);
  const [showTrialChart, setShowTrialChart] = useState(false);

  const zh = locale === "zh";
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  const requestId = useRef(0);
  const load = useCallback(async (discard = false) => {
    const request = ++requestId.current;
    setLoading(true);
    setLoadError(null);
    setError(null);
    try {
      const res = await vcApi.valuation(dealId);
      if (request !== requestId.current) return;
      const stored = discard ? null : readDraft(draftKey);
      const restored = stored?.basedOn === JSON.stringify(res.input) && (!stored.version || stored.version === res.version) ? stored : null;
      setBaseline(res.version);
      setStale(false);
      if (stored && !restored) setError(zh ? "项目数据已变化，未套用过期草稿。请核对最新输入。" : "Deal data changed. Review current inputs before editing.");
      setShowTrialChart(false);
      setSavedInput(res.input);
      setDraft(restored?.input ?? res.input);
      setOutput(res.output);
      setPeersText(restored?.peersText ?? res.input.comps.peerMultiples.join(", "));
      onUpdatedRef.current?.(res.output);
      setUpdatedAt(Date.now());
    } catch (error) {
      if (request === requestId.current) setLoadError({ error });
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [dealId, draftKey, zh]);

  useEffect(() => {
    void load();
    return () => { requestId.current++; };
  }, [load, version]);

  const dirty = Boolean(savedInput && draft && (
    JSON.stringify(savedInput) !== JSON.stringify(draft) || peersText !== savedInput.comps.peerMultiples.join(", ")
  ));

  useEffect(() => {
    if (!savedInput || !draft) return;
    try {
      if (dirty) sessionStorage.setItem(draftKey, JSON.stringify({ input: draft, peersText, basedOn: JSON.stringify(savedInput), version:baseline }));
      else sessionStorage.removeItem(draftKey);
      setDraftStorageError(false);
    } catch {
      setDraftStorageError(dirty);
    }
  }, [draft, draftKey, dirty, peersText, savedInput, baseline]);

  useImperativeHandle(ref, () => ({
    leave(navigate) {
      if (dirty || saving) setPendingNavigation({ navigate });
      else navigate();
    },
  }), [dirty, saving]);

  const discardDraft = () => {
    if (!savedInput) return;
    setDraft(savedInput);
    setPeersText(savedInput.comps.peerMultiples.join(", "));
    try { sessionStorage.removeItem(draftKey); } catch { /* Storage can be disabled. */ }
  };

  const handleSave = async () => {
    if (!draft || loading || saving || stale) return false;
    const request = requestId.current;
    const payload = draft;
    setSavedToast(false);
    setSaving(true);
    setError(null);
    try {
      const parsedPeers = peersText.trim().split(/[,，\s]+/).map(Number);
      if (parsedPeers.length < 2 || parsedPeers.some((n) => !Number.isFinite(n) || n <= 0)) {
        setError(zh ? "请至少输入两个有效的可比倍数。" : "Enter at least two valid peer multiples.");
        return false;
      }
      if (payload.scenarios.some((sc) => sc.probability < 0 || sc.probability > 1 || sc.exitValue < 0 || sc.exitYears < 1)
        || Math.abs(payload.scenarios.reduce((sum, sc) => sum + sc.probability, 0) - 1) > 1e-8) {
        setError(zh ? "请核对各情景的概率、退出金额与年限。各项概率应为 0–100%，合计 100%。" : "Check scenario exits and years. Probabilities must be 0–100% and total 100%.");
        return false;
      }
      const finalPayload: ValuationInputDto = {
        ...payload,
        comps: {
          ...payload.comps,
          peerMultiples: parsedPeers.length >= 2 ? parsedPeers : payload.comps.peerMultiples,
        },
      };
      const totalRaise = finalPayload.roundRaiseAmount ?? finalPayload.investmentAmount;
      if (finalPayload.askingPreMoney <= 0 || finalPayload.investmentAmount <= 0 || totalRaise < finalPayload.investmentAmount) {
        setError(zh ? "投前与本基金拟投需大于 0，整轮募资不能小于本基金拟投。" : "Pre-money and fund cheque must be positive. Total round raise must cover the cheque.");
        return false;
      }
      if (!baseline) throw new Error("vc_valuation_stale");
      const res = await vcApi.saveValuation(dealId, finalPayload, baseline);
      if (request !== requestId.current) return false;
      setBaseline(res.version);
      try { sessionStorage.removeItem(draftKey); } catch { /* Storage can be disabled. */ }
      setSavedInput(res.input);
      setUpdatedAt(Date.now());
      setDraft(res.input);
      setOutput(res.output);
      setPeersText(res.input.comps.peerMultiples.join(", "));
      onUpdated?.(res.output);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const code = e instanceof ApiRequestError && e.code || message;
      if (request !== requestId.current) return false;
      if (code.includes("vc_valuation_stale")) {
        setStale(true);
        setError(zh ? "估值或原文已变化。本页输入已保留，尚未保存。请记录需要保留的修改，重新载入后核对。" : "Valuation or evidence changed. Your edits are still here and were not saved. Note the changes you want to keep before reloading.");
      } else if (code.includes("vc_valuation_currency_invalid")) setError(zh ? "基金币种已变更或暂不支持，请刷新并核对基金设置。" : "Currency changed or unsupported. Refresh and check fund settings.");
      else if (code.includes("vc_valuation_reconcile_required")) setError(zh ? "请先在尽调解决收入冲突或在草稿补齐汇率。" : "Reconcile the revenue or enter the exchange rate before editing.");
      else if (code.includes("vc_valuation_inputs_invalid")) setError(zh ? "请检查估值参数。失败率为 0–95%，稀释率为 0–90%，折价为 0–70%，倍数至少 0.5。" : "Check the model inputs. Failure 0–95%, dilution 0–90%, discount 0–70%, exit multiple ≥ 0.5.");
      else setError(message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  if (loadError && (!draft || !output)) {
    return <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} />;
  }
  if (!draft || !output) {
    return (
      <div className="panel" style={{ padding: 28, textAlign: "center", color: "var(--muted)" }}>
        <Loader2 size={18} className="spin" style={{ marginBottom: 6 }} />
        <div>{zh ? "正在加载 VC 估值体检模型…" : "Loading VC valuation model…"}</div>
      </div>
    );
  }

  if (!["CNY", "RMB", "USD", "GBP", "EUR", "SGD"].includes(output.currency)) {
    return <div className="banner-warn" role="alert">{zh ? "基金币种缺失或暂不支持，请在基金设置核对。已暂停估值。" : "Check the unsupported or missing fund currency in settings. Valuation paused."}</div>;
  }
  const currencySymbols: Record<string, string> = { GBP: "£", EUR: "€", USD: "$", CNY: "¥", RMB: "¥", SGD: "S$" };
  const cur = currencySymbols[output.currency] ?? output.currency + " ";
  const revenueBasis = draft.arrBasis?.metric === "revenue";
  const grounding = valuationGrounding(output, zh);
  const hasTransaction = transactionGrounded(output);
  const showAsk = grounding.range && hasTransaction;
  const blockedMetric = draft.arrBasis?.kind === "unverified_conflict" || draft.arrBasis?.kind === "fx_missing";
  const draftProbability = draft.scenarios.reduce((sum, sc) => sum + sc.probability, 0);
  const fmtM = (n: number) => `${cur}${n.toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 6 })}M`;
  const renderSource = (field: "askingPreMoney" | "roundRaiseAmount" | "investmentAmount") => {
    const source = savedInput?.transactionSources?.[field];
    const changed = draft[field] !== savedInput?.[field];
    return (
      <small className="muted-copy">
        {changed ? (zh ? "未保存的分析师输入" : "Unsaved analyst input") : sourceLabel(source, zh)}
        {!changed && source?.evidenceId && onInspectEvidence ? (
          <button type="button" className="cite-chip" onClick={() => onInspectEvidence(source.evidenceId!)}>{cleanCitation(source.citation)}</button>
        ) : null}
      </small>
    );
  };

  const trial = trialReasons(output, zh);
  const verdictMeta = trial.length
    ? { label: zh ? "仅试算，不判断贵贱" : "Trial only, no price call", cls: "pill-neutral" }
    : output.consensus.verdict === "cheap"
      ? { label: zh ? "偏低" : "Cheap / Attractive", cls: "pill-proceed" }
      : output.consensus.verdict === "expensive"
        ? { label: zh ? "偏贵" : "Expensive", cls: "pill-reject" }
        : output.consensus.verdict === "fair"
          ? { label: zh ? "公允区间" : "Fair Value", cls: "pill-watch" }
          : { label: zh ? "数据不足" : "Insufficient Data", cls: "pill-neutral" };

  // SVG Football Field Chart geometry
  const activeBands = output.footballField.filter((b) => b.enabled);
  const maxVal = Math.max(
    showAsk ? output.askingPreMoney * 1.25 : 0,
    grounding.range ? output.consensus.high * 1.25 : 0,
    ...activeBands.map((b) => b.high * 1.15),
    10,
  );
  const chartW = 680;
  const labelW = 155;
  const rightPad = 76;
  const plotW = chartW - labelW - rightPad;
  const rowH = 44;
  const topPad = 28;
  const chartH = topPad + activeBands.length * rowH + 34;
  const xOf = (val: number) => labelW + (Math.max(0, Math.min(maxVal, val)) / maxVal) * plotW;

  const bandColors: Record<string, string> = {
    scorecard: "#2B4C9B",
    vcm: "#2B4C9B",
    scenarios: "#2B4C9B",
    comps: "#A8670E",
  };

  const methodLabels: Record<string, string> = zh
    ? {
        scorecard: "Scorecard 评分桥接",
        vcm: "VC Method 倒推法",
        scenarios: "4 情景概率加权",
        comps: "可比中位数 / IQR",
      }
    : {
        scorecard: "Scorecard Bridge",
        vcm: "VC Method (VCM)",
        scenarios: "4-Scenario Expected",
        comps: "Comps Median / IQR",
      };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {loadError && <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} updatedAt={updatedAt} />}
      {error && (
        <div className="banner-alert" role="alert">
          <AlertTriangle size={14} /> {error}
          {stale && <button type="button" className="btn-secondary" disabled={loading || saving} onClick={() => void load(true)}>
            {zh ? "放弃草稿并重新载入" : "Discard draft and reload"}
          </button>}
        </div>
      )}

      {dirty && (
        <div className="status-toast" role="status">
          {zh ? "估值草稿未保存 · 结果基于上次保存或加载" : "Unsaved valuation draft · results show the last saved or loaded calculation"}
          {draftStorageError && <div>{zh ? "浏览器无法缓存草稿。离开前请保存。" : "The browser cannot retain this draft. Save it before leaving."}</div>}
        </div>
      )}
      {pendingNavigation && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal-panel" role="dialog" aria-modal="true" aria-label={zh ? "处理估值草稿" : "Handle valuation draft"}>
            <div className="modal-body">
              <h3>{zh ? "离开前处理估值草稿" : "Handle the valuation draft before leaving"}</h3>
              {error && <p role="alert">{error}</p>}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button autoFocus type="button" className="btn-primary" disabled={saving || loading || stale} onClick={async () => {
                  if (!dirty || await handleSave()) pendingNavigation.navigate();
                }}>{zh ? "保存并离开" : "Save and leave"}</button>
                <button type="button" className="btn-secondary" disabled={saving || draftStorageError} onClick={pendingNavigation.navigate}>{zh ? "保留草稿并离开" : "Keep draft and leave"}</button>
                <button type="button" className="btn-secondary" disabled={saving} onClick={() => {
                  discardDraft();
                  pendingNavigation.navigate();
                }}>{zh ? "放弃草稿并离开" : "Discard draft and leave"}</button>
                <button type="button" className="btn-secondary" disabled={saving} onClick={() => setPendingNavigation(null)}>{zh ? "继续编辑" : "Keep editing"}</button>
              </div>
            </div>
          </section>
        </div>
      )}
      {/* Pinned Scenario, Default-Assumption & Save-Status Bar */}
      <section
        className="panel"
        aria-label={zh ? "估值情景与默认假设状态" : "Valuation scenario and assumption status"}
        style={{
          padding: "12px 18px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          background: "var(--navy-50, #EEF2F9)",
          borderColor: "var(--navy-100, #DCE3F1)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12.5 }}>
          <span className={`pill ${trial.length ? "pill-watch" : "pill-proceed"}`}>
            {trial.length
              ? (zh ? `${trial.length} 项默认/未核实假设` : `${trial.length} default/unverified`)
              : (zh ? "模型参数已填写" : "Model inputs supplied")}
          </span>
          <span className="tabular" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>
            {hasTransaction
              ? (zh
                ? `币种 ${cur} · 入场股比 ${output.reverseAsk.ownershipAtAskPct}%`
                : `${output.currency} · Entry ownership ${output.reverseAsk.ownershipAtAskPct}%`)
              : (zh ? `币种 ${cur} · 交易条件待核对` : `${output.currency} · Review transaction terms`)}
          </span>
          <span style={{ color: "var(--ink-muted)" }}>
            {dirty
              ? (zh ? "· 草稿未保存，结果沿用上次参数" : "· Unsaved draft. Results use saved inputs")
              : (zh ? "· 已保存" : (savedToast ? "· Saved" : "· No unsaved changes"))}
          </span>
        </div>
        <div className="ws-tabs" role="tablist" style={{ margin: 0 }}>
          <button
            type="button"
            role="tab"
            aria-selected={!showAllMethods}
            className={`ws-tab ${!showAllMethods ? "is-active" : ""}`}
            style={{ fontSize: 12, padding: "5px 12px" }}
            onClick={() => setShowAllMethods(false)}
          >
            {zh ? "主结论与报价对照" : "Summary & ask"}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={showAllMethods}
            className={`ws-tab ${showAllMethods ? "is-active" : ""}`}
            style={{ fontSize: 12, padding: "5px 12px" }}
            onClick={() => setShowAllMethods(true)}
          >
            {zh ? "展开 4 套方法参数" : "All 4 model inputs"}
          </button>
        </div>
      </section>

      <ValuationDraftPanel key={dealId} dealId={dealId} zh={zh} version={version} onInspectEvidence={onInspectEvidence} onOpenDd={onOpenDd} onMaterialsChanged={onMaterialsChanged} onChanged={() => void load()} />
      {savedInput?.modelWarning && <div className="banner-warn" role="alert">{savedInput.modelWarning === "oversized_cheque"
        ? (zh ? "拟投金额超过披露的整轮融资额。当前金额仅为试算上限，请调低拟投金额，或在项目中更正原始拟投金额。" : "Cheque exceeds the disclosed financing. The displayed cap is illustrative. Reduce the cheque or correct it in the project.")
        : savedInput.modelWarning === "currency_changed"
        ? (zh ? "基金币种已变更或历史币种缺失，原模型金额未沿用。请重新核对本轮条款和全部金额。" : "The fund currency changed or was missing. Saved amounts were excluded. Recheck the round and model inputs.")
        : (zh ? "历史模型参数无效，已切回试算输入。请核对后再保存。" : "Invalid saved assumptions were excluded. Review the trial inputs before saving.")}</div>}
      <fieldset disabled={saving || loading} style={{ display: "flex", flexDirection: "column", gap: 16, border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      {hasTransaction && savedInput && !savedInput.modelWarning && (
        <section className="panel transaction-bridge">
          <div className="bridge-head">
            <h3>{zh ? "本轮持股与退出门槛" : "Entry ownership and exit hurdle"}</h3>
            <small>{zh ? "同价增资试算 · 百万" : "Primary round · figures in millions of"} {output.currency}</small>
          </div>
          {grounding.arr && output.currentArr != null && output.currentArr>0 && savedInput.arrBasis && ["verified","reconciled","company_stated"].includes(savedInput.arrBasis.kind) && ["arr","mrr"].includes(savedInput.arrBasis.metric || "") ?
          <div className="price-math"><span>{zh?"投前股权报价":"Pre-money ask"} / {savedInput.arrBasis.metric === "mrr" ? "(MRR × 12)" : "ARR"}</span><strong>{(output.askingPreMoney/output.currentArr).toFixed(1)}×</strong>
            <span>{fmtM(output.askingPreMoney)} ÷ {fmtM(output.currentArr)}</span>
            <small>{arrBasisLabel(savedInput.arrBasis,zh)}</small></div>:null}
          <div className="bridge-cols">
            <div>
              <small>{zh ? "投前股权报价" : "Pre-money ask"}</small>
              <strong>{fmtM(output.askingPreMoney)}</strong>
              <p>{zh ? "整轮增资 " : "New money "}{fmtM(output.askingPostMoney - output.askingPreMoney)}</p>
            </div>
            <div>
              <small>{zh ? "投后股权价值" : "Post-money equity"}</small>
              <strong>{fmtM(output.askingPostMoney)}</strong>
              <p>{zh ? "其中本基金拟投 " : "Fund cheque "}{fmtM(output.investmentAmount)}</p>
            </div>
            <div>
              <small>{zh ? "本基金入场股比" : "Fund ownership"}</small>
              <strong>{output.reverseAsk.ownershipAtAskPct}%</strong>
              <p>{zh ? "假设后续累计稀释 " : "Assumed future dilution "}{Number((savedInput.vcm.expectedFutureDilution * 100).toFixed(6))}%</p>
            </div>
            <div>
              <small>{zh ? "估值基准退出股比" : "Baseline exit stake"}</small>
              <strong>{output.reverseAsk.dilutedOwnershipAtExitPct}%</strong>
              <p>{zh ? "目标毛回报 " : "Gross MOIC target "}{output.reverseAsk.targetMoic}×</p>
            </div>
          </div>
          <div className="bridge-track" role="img" aria-label={zh ? "投后股权结构，按同价增资计算" : "Post-money ownership, same price"}>
            <i style={{background:"#193a68",width:output.askingPreMoney / output.askingPostMoney * 100+"%"}}/>
            <i style={{background:"#9db7cc",flex:1}}/>
            <i style={{background:"#007566",width:output.investmentAmount / output.askingPostMoney * 100+"%"}}/>
          </div>
          <div className="bridge-key">
            <span>{zh ? "原股东" : "Existing shareholders"}</span><span>{zh ? "其他新投资人" : "Other new investors"}</span><span>{zh ? "本基金" : "This fund"}</span>
          </div>
          <div className="bridge-bottom">
            <div>{zh ? "达到目标所需退出股权价值" : "Required exit equity value"}<small>{zh ? "按比例分配，未计优先权、费用与税费。属于情景试算。" : "Pro rata, before preferences, fees and taxes. Scenario only."}</small></div>
            <strong>{fmtM(output.reverseAsk.requiredExitValue)}</strong>
          </div>
        </section>
      )}
      {/* Top Football Field Summary Card */}
      <div className="panel" style={{ padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <TrendingUp size={16} />
              <h3 style={{ margin: 0, fontSize: 15 }}>
                {zh ? "第 2 步：多模型估值区间（投前）" : "Step 2: Valuation range across models (pre-money)"}
              </h3>
              <span className={`pill ${trial.length ? "pill-watch" : verdictMeta.cls}`} title={trial.length ? trial.join(zh ? "；" : ", ") : undefined}>
                {trial.length ? (zh ? "沙盘试算 · 含未核实/默认假设" : "Sandbox · trial assumptions") : verdictMeta.label}
              </span>
              {showAsk && !trial.length && output.consensus.askingDeltaPct != null && (
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  {zh ? "较中位数 " : "vs Mid "}
                  <strong style={{ color: output.consensus.askingDeltaPct > 15 ? "var(--danger)" : output.consensus.askingDeltaPct < -10 ? "var(--success)" : "var(--ink)" }}>
                    {output.consensus.askingDeltaPct > 0 ? "+" : ""}
                    {output.consensus.askingDeltaPct}%
                  </strong>
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
              {groundedTransaction(output, zh)}
            </div>
            {grounding.range && <div style={{ fontSize: 13, marginTop: 6 }}>
              {groundedRange(output, zh)}
              {trial.length > 0 && <div className="muted-copy">{trial.join(zh ? "；" : "; ")}</div>}
            </div>}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn-secondary" onClick={discardDraft} disabled={loading || saving || !dirty}>
              <RefreshCw size={13} />
              {zh ? "重置草稿" : "Reset draft"}
            </button>
            <button type="button" className="btn-primary" onClick={() => void handleSave()} disabled={saving || loading || stale}>
              {saving ? <Loader2 size={13} className="spin" /> : savedToast ? <Check size={13} /> : <Save size={13} />}
              {savedToast ? (zh ? "已保存并重算" : "Saved") : (zh ? "保存假设并重算" : "Recalculate & Save")}
            </button>
          </div>
        </div>

        {/* SVG Football Field (gated when ungrounded so default assumptions never masquerade as conclusions) */}
        {!grounding.range && (
          <div style={{ padding: "18px 16px", borderRadius: 10, background: "var(--surface-2, var(--bg-subtle))", border: "1px solid var(--border)", fontSize: 12.5, lineHeight: 1.6, color: "var(--ink-secondary)" }}>
            <div style={{ fontWeight: 600, color: "var(--ink-primary)", marginBottom: 6 }}>
              {zh ? "依据不足，暂不合成投前估值" : "Insufficient evidence for a pre-money range"}
            </div>
            <ul style={{ margin: "0 0 10px", paddingLeft: 18 }}>
              {grounding.missing.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
            <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: "5px 10px" }}
              aria-expanded={showTrialChart} onClick={() => setShowTrialChart((shown) => !shown)}>
              {showTrialChart ? (zh ? "收起试算" : "Hide trial") : (zh ? "展开默认假设沙盘（仅供参考）" : "Preview default sandbox (trial only)")}
            </button>
          </div>
        )}
        {(grounding.range || showTrialChart) && (
        <div style={{ overflowX: "auto" }}>
          <svg viewBox={`0 0 ${chartW} ${chartH}`} style={{ width: "100%", maxWidth: chartW, height: "auto", display: "block" }}>
            {/* Consensus shaded vertical band */}
            {grounding.range && output.consensus.high > output.consensus.low && (
              <rect
                x={xOf(output.consensus.low)}
                y={topPad - 6}
                width={Math.max(2, xOf(output.consensus.high) - xOf(output.consensus.low))}
                height={activeBands.length * rowH + 10}
                fill="rgba(20, 48, 107, 0.06)"
                rx={4}
              />
            )}

            {/* Vertical gridlines & axis ticks */}
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const v = maxVal * t;
              const x = xOf(v);
              return (
                <g key={t}>
                  <line x1={x} y1={topPad - 4} x2={x} y2={topPad + activeBands.length * rowH + 4} stroke="var(--border)" strokeDasharray="2 3" />
                  <text x={x} y={topPad + activeBands.length * rowH + 20} textAnchor="middle" fontSize={10} fill="var(--muted)">
                    {fmtM(v)}
                  </text>
                </g>
              );
            })}

            {/* Method horizontal range bars */}
            {activeBands.map((band, idx) => {
              const y = topPad + idx * rowH + 10;
              const x1 = xOf(band.low);
              const x2 = Math.max(x1 + 4, xOf(band.high));
              const xm = xOf(band.mid);
              const askX = xOf(output.askingPreMoney);
              const color = bandColors[band.method] ?? "#2B4C9B";
              const rightCollidesAsk = askX >= x2 - 4 && askX <= x2 + 54;
              const placeLeft = rightCollidesAsk && x1 - labelW > 52;
              const labelX = placeLeft ? x1 - 6 : x2 + 6;
              return (
                <g key={band.method}>
                  <text x={labelW - 10} y={y + 11} textAnchor="end" fontSize={11.5} fontWeight={600} fill="var(--ink)">
                    {methodLabels[band.method] ?? band.label}
                  </text>
                  <text x={labelW - 10} y={y + 24} textAnchor="end" fontSize={9.5} fill="var(--muted)">
                    {fmtM(band.low)} – {fmtM(band.high)}
                  </text>
                  <rect x={x1} y={y + 2} width={x2 - x1} height={16} rx={4} fill={color} fillOpacity={0.22} stroke={color} strokeWidth={1.5} />
                  <circle cx={xm} cy={y + 10} r={4} fill={color} />
                  <text
                    x={labelX}
                    y={y + 13}
                    textAnchor={placeLeft ? "end" : "start"}
                    fontSize={10.5}
                    fontWeight={600}
                    fill={color}
                    stroke="#ffffff"
                    strokeWidth={3}
                    paintOrder="stroke"
                  >
                    {fmtM(band.mid)}
                  </text>
                </g>
              );
            })}

            {/* Founder Asking Valuation vertical anchor line (only when grounded in materials or analyst input) */}
            {showAsk ? (
            <g>
              <line
                x1={xOf(output.askingPreMoney)}
                y1={topPad - 10}
                x2={xOf(output.askingPreMoney)}
                y2={topPad + activeBands.length * rowH + 6}
                stroke="#B4322F"
                strokeWidth={2}
                strokeDasharray="4 3"
              />
              <rect
                x={Math.min(chartW - 110, Math.max(labelW, xOf(output.askingPreMoney) - 52))}
                y={2}
                width={104}
                height={18}
                rx={9}
                fill="#B4322F"
              />
              <text
                x={Math.min(chartW - 58, Math.max(labelW + 52, xOf(output.askingPreMoney)))}
                y={14}
                textAnchor="middle"
                fontSize={10}
                fontWeight={600}
                fill="#ffffff"
              >
                {zh ? `要价 ${fmtM(output.askingPreMoney)}` : `Ask ${fmtM(output.askingPreMoney)}`}
              </text>
            </g>
            ) : null}
          </svg>
        </div>
        )}

        {/* Reverse-Engineered Asking Price Callout Strip (only when pre-money ask is grounded) */}
        {hasTransaction ? (
        <div
          style={{
            marginTop: 14,
            padding: "12px 14px",
            borderRadius: 8,
            background: "var(--surface-2, #F6F8FA)",
            border: "1px solid var(--border)",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "按要价入场股比" : "Ownership @ Ask"}</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{output.reverseAsk.ownershipAtAskPct}%</div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>
              {zh ? `估值基准退出股比 ${output.reverseAsk.dilutedOwnershipAtExitPct}%` : `Baseline exit ownership ${output.reverseAsk.dilutedOwnershipAtExitPct}%`}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>
              {zh ? `达成 ${output.reverseAsk.targetMoic}x MOIC 所需退出估值` : `Required Exit for ${output.reverseAsk.targetMoic}x MOIC`}
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#B4322F" }}>{fmtM(output.reverseAsk.requiredExitValue)}</div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>
              {zh ? "反推创始人要价门槛" : "Reverse-engineered hurdle"}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "所需退出年营收 / ARR" : revenueBasis ? "Required exit revenue" : "Required exit ARR"}</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>
              {output.reverseAsk.requiredExitRevenue != null ? fmtM(output.reverseAsk.requiredExitRevenue) : "—"}
            </div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>
              {zh ? `按 ${savedInput?.vcm.exitMultiple}x 退出倍数` : `at ${savedInput?.vcm.exitMultiple}x exit multiple`}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "隐含复合年增速" : "Implied Revenue CAGR"}</div>
            <div
              style={{
                fontSize: 15,
                fontWeight: 700,
                color: (output.reverseAsk.impliedAnnualGrowthPct ?? 0) > 120 ? "var(--danger)" : "var(--ink)",
              }}
            >
              {grounding.arr && output.reverseAsk.impliedAnnualGrowthPct != null ? `${output.reverseAsk.impliedAnnualGrowthPct.toFixed(1)}%${zh ? "/年" : " / yr"}` : "—"}
            </div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>
              {zh ? `未来 ${savedInput?.vcm.exitYears} 年持续增速` : `over ${savedInput?.vcm.exitYears} yrs`}
            </div>
          </div>
          {/* Power law: one winner must be able to return the whole fund. */}
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "返还整只基金所需退出估值" : "Exit needed to return the fund"}</div>
            {output.returnTheFund ? (
              <>
                <div style={{ fontSize: 15, fontWeight: 700, color: output.returnTheFund.returnsFundAtExpectedExit ? "#1A6A4E" : "#94590B" }}>{fmtM(output.returnTheFund.requiredExitValue)}</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>
                  {output.returnTheFund.fundMultipleAtExpectedExit != null
                    ? (zh ? `按预期退出值可返还基金 ${output.returnTheFund.fundMultipleAtExpectedExit}x` : `Returns ${output.returnTheFund.fundMultipleAtExpectedExit}x the fund at expected exit`)
                    : (zh ? `基金规模 ${fmtM(output.returnTheFund.fundSize)}` : `Fund size ${fmtM(output.returnTheFund.fundSize)}`)}
                </div>
              </>
            ) : (
              <div style={{ fontSize: 12, color: "var(--muted)" }}>{zh ? "在「基金设置」填写基金总规模后显示" : inDemo ? "No fund size set for this example" : "Set fund size in Fund Settings"}</div>
            )}
          </div>
        </div>
        ) : (
          <div className="muted-copy" style={{ marginTop: 10 }}>
            {zh ? "待投前报价、整轮募资和本基金拟投金额齐备后，再显示入场股比与退出门槛。" : "Entry ownership and exit hurdles require the pre-money ask, full round amount and fund cheque."}
          </div>
        )}
      </div>

      {/* 2-Column Interactive Model Parameters (expandable on demand) */}
      {showAllMethods ? (
      <div className="panel-reveal" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
        {/* Card 1: Deal Anchor & Scorecard Valuation Bridge */}
        <div className="panel" style={{ padding: 18 }}>
          <h4 style={{ margin: "0 0 12px 0", fontSize: 14 }}>
            {zh ? "交易锚点与评分卡估值" : "Deal anchor & scorecard"}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
            <label className="field-label">
              <span>{zh ? `投前估值 (${cur}M)` : `Asking Pre-Money (${cur}M)`}</span>
              <input
                type="number"
                step="0.5"
                value={draft.askingPreMoney}
                onChange={(e) => setDraft({ ...draft, askingPreMoney: Number(e.target.value) })}
              />
              {renderSource("askingPreMoney")}
            </label>
            <label className="field-label">
              <span>{zh ? `整轮募资 (${cur}M)` : `Total round raise (${cur}M)`}</span>
              <input type="number" min={0} step={0.1} value={draft.roundRaiseAmount ?? draft.investmentAmount}
                onChange={(e) => setDraft({ ...draft, roundRaiseAmount: Number(e.target.value) })} />
              {renderSource("roundRaiseAmount")}
            </label>
            <label className="field-label">
              <span>{zh ? `本基金拟投 (${cur}M)` : `Fund cheque (${cur}M)`}</span>
              <input
                type="number"
                step="0.2"
                value={draft.investmentAmount}
                onChange={(e) => setDraft({ ...draft, investmentAmount: Number(e.target.value) })}
              />
              {renderSource("investmentAmount")}
            </label>
            <label className="field-label">
              <span>{zh ? `阶段投前基准（默认值仅作假设）(${cur}M)` : `Stage benchmark (default is illustrative) (${cur}M)`}</span>
              <input
                type="number"
                step="0.5"
                value={draft.stageMedianPreMoney}
                onChange={(e) => setDraft({ ...draft, stageMedianPreMoney: Number(e.target.value) })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "当前" : "Current"} {revenueBasis ? (zh ? "全年营收" : "full-year revenue") : draft.arrBasis?.metric === "mrr" ? "MRR × 12" : "ARR"} ({cur}M)</span>
              <input
                type="number"
                step="0.1"
                disabled={blockedMetric}
                value={blockedMetric ? "" : draft.currentArr ?? ""}
                onChange={(e) => {
                  const currentArr = e.target.value === "" ? null : Number(e.target.value);
                  const comps = draft.comps.metricBasis === "ltm" ? { ...draft.comps, metricValue: currentArr } : draft.comps;
                  setDraft({ ...draft, currentArr, comps });
                }}
              />
              <small className="muted-copy">{draft.currentArr !== savedInput?.currentArr ? (zh ? "未保存的分析师输入" : "Unsaved analyst input") : arrBasisLabel(draft.arrBasis, zh)}</small>
            </label>
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
            {zh
              ? `Scorecard 综合系数 ${Number(output.scorecard.overallMultiplier.toFixed(6))}x × 阶段中位 ${fmtM(output.scorecard.stageMedianPreMoney)} = `
              : `Scorecard Factor ${Number(output.scorecard.overallMultiplier.toFixed(6))}x × Stage Median ${fmtM(output.scorecard.stageMedianPreMoney)} = `}
            <strong style={{ color: "var(--ink)" }}>{fmtM(output.scorecard.impliedPreMoneyMid)}</strong>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {output.scorecard.dimensions.map((d) => (
              <div key={d.dimensionKey} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                <span style={{ width: 112, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {dimensionLabel(d.dimensionKey ?? d.label, zh)}
                </span>
                <div style={{ flex: 1, height: 7, borderRadius: 4, background: "var(--border)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.min(100, d.score)}%`, height: "100%", background: d.score >= 70 ? "#14306B" : d.score >= 50 ? "#5D78B5" : "#A8670E" }} />
                </div>
                <span style={{ width: 68, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  {d.score} ({Number(d.multiplier.toFixed(6))}x)
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Card 2: VC Method (VCM) */}
        <div className="panel" style={{ padding: 18 }}>
          <h4 style={{ margin: "0 0 12px 0", fontSize: 14 }}>
            {zh ? "VC 法：失败率折现与稀释倒推" : "VC method"}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
            <label className="field-label">
              <span>{zh ? `退出年预期 ARR (${cur}M)` : `Projected exit ${revenueBasis ? "revenue" : "ARR"} (${cur}M)`}</span>
              <input
                type="number"
                step="1"
                value={draft.vcm.projectedExitMetric}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, projectedExitMetric: Number(e.target.value) } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "退出股权价值 / 退出指标 (倍)" : "Exit Equity / Metric (x)"}</span>
              <input
                type="number"
                step="0.5"
                value={draft.vcm.exitMultiple}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, exitMultiple: Number(e.target.value) } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "退出年限 T (年)" : "Years to Exit (T)"}</span>
              <input
                type="number"
                min="1"
                max="12"
                value={draft.vcm.exitYears}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, exitYears: Number(e.target.value) } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "基础折现率 d (%)" : "Base IRR d (%)"}</span>
              <input
                type="number"
                step="1"
                value={Number((draft.vcm.baseDiscountRate * 100).toFixed(6))}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, baseDiscountRate: Number(e.target.value) / 100 } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "年化失败率 z (%)" : "Annual Failure Rate z (%)"}</span>
              <input
                type="number"
                step="1"
                value={Number((draft.vcm.annualFailureRate * 100).toFixed(6))}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, annualFailureRate: Number(e.target.value) / 100 } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "后续累计稀释 (%)" : "Future Dilution (%)"}</span>
              <input
                type="number"
                step="2"
                value={Number((draft.vcm.expectedFutureDilution * 100).toFixed(6))}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, expectedFutureDilution: Number(e.target.value) / 100 } })}
              />
            </label>
          </div>
          <div style={{ fontSize: 12, padding: "10px 12px", borderRadius: 6, background: "var(--surface-2, #F6F8FA)", border: "1px solid var(--border)", lineHeight: 1.6 }}>
            <div>
              {zh ? "失败率调整折现率 ρ = (d+z)/(1-z)：" : "Failure-adjusted ρ = (d+z)/(1-z): "}
              <strong>{output.vcm.failureAdjustedDiscountRate}%</strong> · Target CCM: <strong>{output.vcm.targetCcm}x</strong>
            </div>
              {output.vcm.impliedPreMoney == null ? (
                <div role="alert">{zh ? "本轮融资不可行。折现后的投后估值未超过整轮融资额，请复核退出假设、稀释和融资额。" : "Infeasible round. Discounted post-money value does not exceed the total raise. Review exit assumptions, dilution and funding."}</div>
              ) : <div>
                {zh ? "隐含投后估值：" : "Implied Post-Money: "}<strong>{fmtM(output.vcm.impliedPostMoney)}</strong> ·{" "}
              {zh ? "隐含投前：" : "Pre-Money: "}<strong>{fmtM(output.vcm.impliedPreMoney)}</strong>
              {output.vcm.requiredOwnershipPct != null ? ` (${zh ? "需持股" : "Req."} ${Number(output.vcm.requiredOwnershipPct.toFixed(6))}%)` : ""}
              </div>}
            </div>
          </div>

        {/* Card 3: 4-Scenario Probability-Weighted Valuation */}
        <div className="panel" style={{ padding: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h4 style={{ margin: 0, fontSize: 14 }}>
              {zh ? "四情景概率加权" : "Four-scenario probability-weighted"}
            </h4>
            <span style={{ fontSize: 12, color: Math.abs(draftProbability - 1) > 1e-8 ? "var(--danger)" : "var(--muted)" }}>
              ΣP = {Number((draftProbability * 100).toFixed(4))}%
            </span>
          </div>
          <table className="data-table" style={{ width: "100%", fontSize: 12 }}>
            <thead>
              <tr>
                <th>{zh ? "情景" : "Scenario"}</th>
                <th>{zh ? "概率%" : "Prob%"}</th>
                <th>{zh ? `退出股权价值(${cur}M)` : `Exit equity (${cur}M)`}</th>
                <th>{zh ? "年限" : "Yrs"}</th>
                <th>{zh ? "PV贡献" : "PV"}</th>
              </tr>
            </thead>
            <tbody>
              {draft.scenarios.map((sc, idx) => {
                const resItem = output.scenarios.breakdown[idx];
                return (
                  <tr key={sc.key}>
                    <td style={{ fontWeight: 600 }}>{zh ? ({ home_run: "高回报退出", quick_win: "快速退出", long_slug: "长期持有", big_flop: "投资失败" }[sc.key] ?? sc.label) : sc.label}</td>
                    <td>
                      <input
                        type="number"
                        style={{ width: 52 }}
                        value={Number((sc.probability * 100).toFixed(6))}
                        onChange={(e) => {
                          const next = [...draft.scenarios];
                          next[idx] = { ...sc, probability: Number(e.target.value) / 100 };
                          setDraft({ ...draft, scenarios: next });
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        style={{ width: 68 }}
                        value={sc.exitValue}
                        onChange={(e) => {
                          const next = [...draft.scenarios];
                          next[idx] = { ...sc, exitValue: Number(e.target.value) };
                          setDraft({ ...draft, scenarios: next });
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        style={{ width: 44 }}
                        value={sc.exitYears}
                        onChange={(e) => {
                          const next = [...draft.scenarios];
                          next[idx] = { ...sc, exitYears: Number(e.target.value) };
                          setDraft({ ...draft, scenarios: next });
                        }}
                      />
                    </td>
                    <td style={{ fontVariantNumeric: "tabular-nums" }}>{fmtM(resItem?.discountedContribution ?? 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 10 }}>
            {output.scenarios.impliedPreMoney == null
              ? <span role="alert">{zh ? "情景加权投后估值未超过融资额，无法给出正的投前估值。" : "Scenario PV does not cover a positive pre-money value after funding."}</span>
              : zh
              ? `期望退出估值 ${fmtM(output.scenarios.expectedExitValue)} → 隐含投前 ${fmtM(output.scenarios.impliedPreMoney)}（以 ${Math.round((savedInput?.scenarioDiscountRate ?? 0) * 100)}% 无失败重复折现率折现）`
              : `Expected Exit ${fmtM(output.scenarios.expectedExitValue)} → Implied Pre-Money ${fmtM(output.scenarios.impliedPreMoney)} (discounted at ${Math.round((savedInput?.scenarioDiscountRate ?? 0) * 100)}%)`}
          </div>
        </div>

        {/* Card 4: ICM / ECM Median & IQR Comps */}
        <div className="panel" style={{ padding: 18 }}>
          <h4 style={{ margin: "0 0 12px 0", fontSize: 14 }}>
            {zh ? "可比公司倍数（中位数与四分位）" : "Comparable multiples (median & IQR)"}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
            <label className="field-label" style={{ gridColumn: "1 / -1" }}>
              <span>{zh ? "可比公司倍数（逗号分隔，自动用中位数/IQR 防离群值）" : "Peer Multiples (comma-separated, Median/IQR)"}</span>
              <input type="text" value={peersText} onChange={(e) => setPeersText(e.target.value)} />
              {output.peersAssumed ? <small className="muted-copy">{zh ? "模型默认倍数，不是这家公司的可比公司；请替换" : "Model defaults, not this company's comparables"}</small> : null}
            </label>
            <label className="field-label">
              <span>{zh ? `目标指标值 (${cur}M ${draft.comps.metricLabel})` : `Metric Value (${cur}M ${draft.comps.metricLabel})`}</span>
              <input
                type="number"
                step="0.1"
                disabled={blockedMetric || !draft.currentArr}
                value={blockedMetric || !draft.currentArr ? "" : draft.comps.metricValue ?? ""}
                placeholder={draft.comps.metricBasis === "forward" ? (zh ? "请填写预测值" : "Enter a forecast") : undefined}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, metricValue: e.target.value === "" ? null : Number(e.target.value), forecastEntered: draft.comps.metricBasis === "forward" && e.target.value !== "" } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? `融资前净现金（现金减债务，${cur}M）` : `Pre-round net cash (cash less debt, ${cur}M)`}</span>
              <input type="number" step="any" value={draft.comps.preRoundNetCash ?? ""}
                placeholder={zh ? "未知留空，净负债填负数" : "Blank if unknown. Negative for net debt"}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, preRoundNetCash: e.target.value === "" ? null : e.target.valueAsNumber } })} />
            </label>
            <label className="field-label">
              <span>{zh ? "流动性/核心人折价 (%)" : "Illiquidity / Key-Person Disc. (%)"}</span>
              <input
                type="number"
                step="5"
                value={Number((draft.comps.illiquidityDiscountPct * 100).toFixed(6))}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, illiquidityDiscountPct: Number(e.target.value) / 100 } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "公司指标口径" : "Company Metric Basis"}</span>
              <select
                value={draft.comps.metricBasis}
                onChange={(e) => {
                  const metricBasis = e.target.value as "ltm" | "forward";
                  setDraft({ ...draft, comps: { ...draft.comps, metricBasis, metricValue: metricBasis === "ltm" ? draft.currentArr : null, forecastEntered: false } });
                }}
              >
                <option value="ltm">{zh ? "过去十二个月（LTM）" : "LTM (Historical)"}</option>
                <option value="forward">{zh ? "未来十二个月（NTM）" : "Forward (NTM)"}</option>
              </select>
            </label>
            <label className="field-label">
              <span>{zh ? "可比倍数口径" : "Peer Multiple Basis"}</span>
              <select
                value={draft.comps.multipleBasis}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, multipleBasis: e.target.value as "ltm" | "forward" } })}
              >
                <option value="ltm">{zh ? "历史倍数（LTM）" : "LTM Multiples"}</option>
                <option value="forward">{zh ? "预测倍数（NTM）" : "Forward Multiples"}</option>
              </select>
            </label>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginBottom: 10, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={draft.comps.isMaComps}
              onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, isMaComps: e.target.checked } })}
            />
            <span>
              {zh
                ? `可比样本为 M&A 并购交易（自动扣除 ${Number((draft.comps.minorityDiscountPct * 100).toFixed(6))}% 少数股权折价，剥离控制权溢价）`
                : `M&A Transaction Comps (apply ${Number((draft.comps.minorityDiscountPct * 100).toFixed(6))}% Minority Discount)`}
            </span>
          </label>

          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
            {zh ? "原始倍数：" : "Raw: "}P25 <strong>{output.comps.rawP25}x</strong> / {zh ? "中位数" : "Median"} <strong>{output.comps.rawMedian}x</strong> / P75 <strong>{output.comps.rawP75}x</strong> ({zh ? "均值" : "Mean"} {output.comps.rawMean}x) →{" "}
            {zh ? "折价后中位 " : "Effective Med "}<strong>{Number(output.comps.effectiveMedian.toFixed(6))}x</strong>
            {output.comps.enterpriseValueMid != null && <div>{savedInput?.comps.metricBasis === "forward" ? (zh ? "预测试算 · " : "Forecast only · ") : ""}{zh ? "企业价值中位数 " : "Median EV "}{fmtM(output.comps.enterpriseValueMid)}</div>}
            {output.comps.equityComparable ? <div>{zh ? "加融资前净现金后，投前股权价值中位数 " : "Median pre-money equity after net cash "}{fmtM(output.comps.impliedPreMoneyMid)}</div>
              : <div>{zh ? "请核对指标期间、可比倍数并填入净现金，暂不出投前股权价值。" : "Check peer periods, multiples and net cash before calculating pre-money equity."}</div>}
          </div>

          {output.comps.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 11.5, color: "#94590B", background: "#FBF1E1", border: "1px solid #F0D9AE", padding: "6px 8px", borderRadius: 6, marginTop: 6 }}>
              <AlertTriangle size={12} style={{ verticalAlign: "middle", marginRight: 5 }} />
              {!zh ? w : w.startsWith("Mean") ? "少数高倍数拉高了均值，采用中位数与四分位区间。"
                : w.startsWith("Metric") ? "收入金额、币种、期间或指标口径待核实，已暂停可比估值。"
                : w.startsWith("Basis") ? "目标指标与可比倍数的期间不一致，请统一历史或预测口径。"
                : "并购可比倍数已按少数股权折价调整。"}
            </div>
          ))}
        </div>
      </div>
      ) : (
        <div className="panel" style={{ padding: "14px 18px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
            {zh
              ? "已折叠 4 套估值模型参数表单（Scorecard、VC 法、4 情景加权、可比中位数），需要微调假设时可一键展开。"
              : "4 model parameter forms (Scorecard, VCM, 4-Scenario, Comps) are collapsed until needed."}
          </span>
          <button type="button" className="btn-secondary" style={{ fontSize: 12.5 }} onClick={() => setShowAllMethods(true)}>
            {zh ? "展开调整 4 套模型参数" : "Expand model inputs"}
          </button>
        </div>
      )}
      </fieldset>
    </div>
  );
});
