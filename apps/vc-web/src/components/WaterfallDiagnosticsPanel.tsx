import { AlertTriangle, Check, FileSearch, Layers, Loader2, RefreshCw, Save, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiRequestError,
  vcApi,
  type DealDiagnosticsReportDto,
  termEvidenceFields,
  type EvidenceItem,
  type WaterfallInputDto,
  type WaterfallResponseDto,
  type WaterfallOutputDto,
} from "../api";
import type { Locale } from "../i18n";
import { LoadFailure } from "./LoadFailure";
import { describeDilution, switchDilutionMode, waterfallTermsLabel } from "../waterfall-scenario";
import { sourceLabel } from "../text";
import { evaluateWaterfallModel, waterfallDilutionPct } from "../../../gateway/src/modules/vc-screening/waterfall-engine";

const errors: Record<string, [string, string]> = {
  vc_waterfall_stale: ["交易、条款或原文已变化。本页输入已保留，尚未保存。请记录需要保留的修改，重新载入后核对。", "The deal, terms or evidence changed. Your edits are still here and were not saved. Note the changes you want to keep before reloading."],
  vc_waterfall_term_evidence_required: ["请为每项条款选择有效原文，重新核对后再保存。", "Choose an active source for every term before saving."],
  vc_invalid_waterfall_transaction: ["请在估值页核对投前报价、整轮募资与本基金拟投金额。", "Check the pre-money, total raise and fund cheque in Valuation."],
  vc_waterfall_equity_exceeds_100: ["期权池和转换份额超过投前可分配股权，请降低期权池比例或改为投后预留。", "ESOP and conversion exceed available equity. Reduce the pool or switch to a post-money pool."],
  vc_invalid_waterfall_equity: ["期权池应在 0–40% 之间，原投资人占比应在 0–100% 之间。", "Pool must be 0–40% and existing ownership 0–100%."],
  vc_invalid_waterfall_safe: ["请检查正数转换本金、估值上限与 0–60% 的折扣。", "Check principal, cap and the 0–60% discount."],
  vc_invalid_waterfall_cap: ["参与上限不能低于清算倍数与累计股息之和。", "The cap cannot be lower than preference plus accrued dividends."],
  vc_invalid_waterfall_schedule: ["每轮稀释应在 0–70% 之间。", "Dilution must be 0–70% per round."],
  vc_invalid_waterfall_terms: ["请检查清算倍数、持有年限、股息和前轮清算金额。", "Check preference, holding years, dividends and prior claims."],
  vc_waterfall_currency_changed: ["交易币种已切换。请重新载入后核对金额。", "The deal currency changed. Reload and review amounts."],
};
const holderLabels: Record<string, string> = {
  founders: "创始人", existing_investors: "原投资人", safe_holders: "可转债 / SAFE", esop: "期权池",
  new_investor: "本基金", other_current_investors: "同轮其他投资人", future_investors: "后续轮投资人",
};

interface WaterfallDiagnosticsPanelProps {
  onBack: () => void;
  evidence: EvidenceItem[];
  onOpenValuation: () => void;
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
  onInspectEvidence,
  onDiagnosticsLoaded,
}: WaterfallDiagnosticsPanelProps) {
  const [diag, setDiag] = useState<DealDiagnosticsReportDto | null>(null);
  const [draft, setDraft] = useState<WaterfallInputDto | null>(null);
  const [savedOutput, setOutput] = useState<WaterfallOutputDto | null>(null);
  const [saved, setSaved] = useState<WaterfallResponseDto | null>(null);
  const [hypotheticalMode, setHypotheticalMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const zh = locale === "zh";
  const onDiagnosticsLoadedRef = useRef(onDiagnosticsLoaded);
  onDiagnosticsLoadedRef.current = onDiagnosticsLoaded;

  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    setLoadError(null);
    setError(null);
    try {
      const [dRes, wRes] = await Promise.all([
        vcApi.diagnostics(dealId),
        vcApi.waterfall(dealId),
      ]);
      if (current !== generation.current) return;
      setDiag(dRes);
      onDiagnosticsLoadedRef.current?.(dRes);
      setDraft(wRes.input);
      setOutput(wRes.output);
      setSaved(wRes);
      setStale(false);
      setUpdatedAt(Date.now());
    } catch (error) {
      if (current === generation.current) setLoadError({ error });
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [dealId]);

  useEffect(() => {
    setDraft(null);
    setSaved(null);
    setOutput(null);
    setDiag(null);
    setHypotheticalMode(false);
    setSaving(false);
    setSavedToast(false);
    void load();
    return () => { generation.current++; };
  }, [load]);

  const handleSave = async () => {
    if (!draft || loading || saving || stale) return;
    setSavedToast(false);
    const current = generation.current;
    setSaving(true);
    setError(null);
    try {
      if (!saved?.version) throw new Error("vc_waterfall_stale");
      const res = await vcApi.saveWaterfall(dealId, draft, saved.version);
      if (current !== generation.current) return;
      setSaved(res);
      setDraft(res.input);
      setOutput(res.output);
      setUpdatedAt(Date.now());
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
    } catch (e) {
      const errorCode = e instanceof ApiRequestError && e.code || (e instanceof Error ? e.message : String(e));
      if (current === generation.current) {
        const code = errorCode.includes("vc_waterfall_stale") ? "vc_waterfall_stale" : errorCode;
        setStale(code === "vc_waterfall_stale");
        setError(errors[code]?.[zh ? 0 : 1] ?? code);
      }
    } finally {
      if (current === generation.current) setSaving(false);
    }
  };

  if (loadError && (!diag || !draft || !savedOutput)) {
    return <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} />;
  }
  if (!diag || !draft || !savedOutput) {
    return (
      <div className="panel" style={{ padding: 28, textAlign: "center", color: "var(--muted)" }}>
        <Loader2 size={18} className="spin" style={{ marginBottom: 6 }} />
        <div>{zh ? "正在加载交易结构与退出瀑布模型…" : "Loading deal structure & exit waterfall…"}</div>
      </div>
    );
  }

  const showWaterfallModel = Boolean(saved?.persisted) || hypotheticalMode;
  const dirty = JSON.stringify(saved?.input) !== JSON.stringify(draft);
  const assumed = saved?.scenario.assumedFields ?? [];
  const recovery = saved?.scenario.recoveryReason;
  let output = savedOutput;
  let invalid = "";
  if (dirty) {
    try {
      output = evaluateWaterfallModel(draft);
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err);
      invalid = errors[code]?.[zh ? 0 : 1] ?? (zh ? "参数无效，暂时无法试算。" : "Invalid model inputs.");
    }
  }
  const cur = ({ CNY: "¥", USD: "$", GBP: "£", EUR: "€" } as Record<string, string>)[output.currency] ?? output.currency + " ";
  const fmtM = (n: number) => cur + Number(n.toFixed(6)) + "M";
  const axisMoney = (n: number) => cur + Number(n.toPrecision(4)) + "M";
  const sources = evidence.filter((item) => !item.disabledAt && !item.publicLead && item.evidenceType !== "analyst_note");
  const validConversion = !draft.safeNote || (draft.safeNote.amount > 0 &&
    (draft.safeNote.capBasis !== "post_money" || (draft.safeNote.valuationCap ?? 0) > draft.safeNote.amount));
  const readyToSave = !invalid && validConversion && (draft.termsStatus !== "verified" || termEvidenceFields.every((field) =>
    sources.some((item) => item.id === draft.termEvidence?.[field])));
  const sourceLabels = {
    seniority: zh ? "清算顺位与倍数" : "Liquidation seniority and multiple",
    conversion: zh ? "转换条款" : "Conversion terms",
    participation: zh ? "参与分配条款" : "Participation terms",
    cap: zh ? "参与上限或无上限约定" : "Participation cap or uncapped provision",
  };
  function updateDraft(next: WaterfallInputDto) {
    setSavedToast(false);
    if (draft?.termsStatus === "verified") {
      setDraft({ ...next, termsStatus: "entered", termEvidence: {} });
      return;
    }
    setDraft(next);
  }

  // SVG Exit Waterfall Payoff Curve geometry
  const W = 680;
  const H = 260;
  const padL = 56;
  const padR = 24;
  const padT = 45;
  const padB = 36;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxX = Math.max(...output.curve.map((p) => p.exitValue), 0.000001);
  const maxY = Math.max(
    ...output.curve.map((p) => Math.max(p.newInvestorPayoff, p.founderPayoff)),
    0.000001,
  );
  const xPos = (x: number) => padL + (Math.min(maxX, Math.max(0, x)) / maxX) * plotW;
  const yPos = (y: number) => padT + plotH - (Math.min(maxY, Math.max(0, y)) / maxY) * plotH;

  const invPath = output.curve
    .map((p, i) => `${i === 0 ? "M" : "L"}${xPos(p.exitValue).toFixed(1)},${yPos(p.newInvestorPayoff).toFixed(1)}`)
    .join(" ");
  const fndPath = output.curve
    .map((p, i) => `${i === 0 ? "M" : "L"}${xPos(p.exitValue).toFixed(1)},${yPos(p.founderPayoff).toFixed(1)}`)
    .join(" ");

  const prefPoint = output.thresholds.preferenceThreshold + (draft.seniority === "pari_passu" ? draft.priorLiquidationStack : 0);
  const markers: Array<{ label: string; value: number; color: string }> = [
    { label: `${zh ? "优先层" : "Pref."} ${fmtM(prefPoint)}`, value: prefPoint, color: "#B4322F" },
    ...(output.thresholds.conversionThreshold != null
      ? [{ label: `${zh ? "转股" : "Convert"} ${fmtM(output.thresholds.conversionThreshold)}`, value: output.thresholds.conversionThreshold, color: "#2B4C9B" }]
      : []),
    ...(output.thresholds.capHitThreshold != null
      ? [{ label: `${zh ? "封顶" : "Cap"} ${fmtM(output.thresholds.capHitThreshold)}`, value: output.thresholds.capHitThreshold, color: "#A8670E" }]
      : []),
    ...(output.thresholds.commonSwitchThreshold != null
      ? [{ label: `${zh ? "转股" : "Convert"} ${fmtM(output.thresholds.commonSwitchThreshold)}`, value: output.thresholds.commonSwitchThreshold, color: "#2B4C9B" }]
      : []),
  ].filter((m) => m.value > 0 && m.value <= maxX);

  if (draft.seniority === "senior" && draft.priorLiquidationStack > 0) {
    const total = prefPoint + draft.priorLiquidationStack;
    markers.push({ label: (zh ? "全部优先款 " : "Stack ") + fmtM(total), value: total, color: "#885827" });
  }

  const cashStatusBadge =
    diag.cashValley.status === "covered"
      ? { label: zh ? "试算跑道 ≥ 18 个月" : "Modeled runway ≥ 18 months", cls: "pill-proceed" }
      : diag.cashValley.status === "tight"
        ? { label: zh ? "试算跑道低于 18 个月" : "Modeled runway below 18 months", cls: "pill-watch" }
        : diag.cashValley.status === "underfunded"
          ? { label: zh ? "试算跑道低于 12 个月" : "Modeled runway below 12 months", cls: "pill-watch" }
          : { label: zh ? "待补月度现金流" : "Needs Cash Forecast", cls: "pill-neutral" };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0, maxWidth: "100%", overflowX: "hidden" }}>
      {loadError && <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} updatedAt={updatedAt} />}
      {error && (
        <div className="banner-alert" role="alert">
          <AlertTriangle size={14} /> {error}
        </div>
      )}

      {/* SECTION A: Institutional Diagnostics (Term Sheet Scanner + 3-Tier Sanity + Cash Valley + Cleanup) */}
      <div className="panel" style={{ padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldAlert size={16} />
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {zh ? "条款与叙事排雷" : "Institutional Diagnostics (Term Sheet · 3-Tier Sanity · Cash Valley)"}
            </h3>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span className={`pill ${diag.summaryCounts.termSheetCritical > 0 ? "pill-reject" : "pill-neutral"}`}>
              {zh ? `条款高危 ${diag.summaryCounts.termSheetCritical}` : `Toxic Terms ${diag.summaryCounts.termSheetCritical}`}
            </span>
            {!!diag.summaryCounts.reconcileCount && (
              <span className="pill pill-watch">{zh ? "待对账" : "To reconcile"} {diag.summaryCounts.reconcileCount}</span>
            )}
            <span className={`pill ${diag.summaryCounts.impossibleCount > 0 ? "pill-reject" : "pill-neutral"}`}>
              {zh ? `数值超界 ${diag.summaryCounts.impossibleCount}` : `Impossible ${diag.summaryCounts.impossibleCount}`}
            </span>
            <span className={`pill ${diag.summaryCounts.implausibleCount > 0 ? "pill-watch" : "pill-neutral"}`}>
              {zh ? `异常值 ${diag.summaryCounts.implausibleCount}` : `Implausible ${diag.summaryCounts.implausibleCount}`}
            </span>
            <span className={`pill ${cashStatusBadge.cls}`}>{cashStatusBadge.label}</span>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))", gap: 14 }}>
          {/* 1. Term Sheet Toxic Clause Scanner */}
          <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              {zh ? "条款陷阱与名义估值" : "Term Sheet 'Headline Valuation Illusion' Scanner"}
            </div>
            {diag.termSheetFlags.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                {zh
                  ? "当前一手材料中未检测到 >1x 清算优先权、双重参与（Double Dip）或棘轮条款；若已拿到 Term Sheet，建议上传后重新扫描。"
                  : "No >1x liquidation pref, double-dip participating preferred, or ratchet terms detected in primary files yet."}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {diag.termSheetFlags.map((f) => (
                  <div key={f.id} style={{ padding: 10, borderRadius: 6, background: f.severity === "critical" ? "#FBEAEA" : "#FBF1E1", border: `1px solid ${f.severity === "critical" ? "#F1C9C8" : "#F0D9AE"}` }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: f.severity === "critical" ? "#9E2B28" : "#94590B" }}>
                      {zh ? f.titleZh : f.titleEn}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink)", marginTop: 3 }}>{zh ? f.explanationZh : f.explanationEn}</div>
                    <button
                      type="button"
                      className="cite-chip"
                      style={{ marginTop: 6 }}
                      onClick={() => onInspectEvidence(f.evidence.evidenceId)}
                    >
                      <FileSearch size={11} />
                      {sourceLabel(f.evidence.materialTitle, f.evidence.locationValue)}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. 3-Tier Narrative Sanity Check */}
          <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              {zh ? "叙事可信度检查" : "3-Tier Narrative Sanity Check"}
            </div>
            {diag.sanityChecks.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                {zh ? "未触发硬性数学不可能或极端离群异常。" : "No hard mathematical impossibilities or extreme outlier flags triggered."}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {diag.sanityChecks.map((s) => (
                  <div key={s.id} style={{ padding: 10, borderRadius: 6, background: "var(--surface-2, #F6F8FA)", border: "1px solid var(--border)" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        className={`pill ${s.tier === "impossible" ? "pill-reject" : s.tier === "implausible" || s.tier === "reconcile" ? "pill-watch" : "pill-neutral"}`}
                      >
                        {zh ? ({ impossible: "数值超界", implausible: "异常值", improbable: "存疑", reconcile: "待对账" } as Record<string, string>)[s.tier] ?? s.tier : s.tier}
                      </span>
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>{zh ? s.titleZh : s.titleEn}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>{zh ? s.detailZh : s.detailEn}</div>
                    {s.evidence && (
                      <button
                        type="button"
                        className="cite-chip"
                        style={{ marginTop: 6 }}
                        onClick={() => onInspectEvidence(s.evidence!.evidenceId)}
                      >
                        <FileSearch size={11} />
                        {s.evidence.materialTitle} · {s.evidence.locationValue}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Hockey Stick Cash Valley & Private Financial Clean-up */}
          <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              {zh ? "现金谷底与财务清洗" : "Cash Valley & Private Financial Clean-up"}
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.55, marginBottom: 10 }}>
              {zh ? diag.cashValley.summaryZh : diag.cashValley.summaryEn}
            </div>
            {diag.cashValley.conflatesProfitWithCash && (
              <div style={{ fontSize: 11.5, color: "#94590B", background: "#FBF1E1", border: "1px solid #F0D9AE", padding: "6px 8px", borderRadius: 6, marginBottom: 8 }}>
                {zh
                  ? "提示：材料强调“利润表盈亏平衡”，但未区分经营性现金流与应收/存货占用，谨防账面盈利却现金断流。"
                  : "Warning: Deck cites P&L break-even without showing cash flow positive timing or working-capital drag."}
              </div>
            )}
            {diag.privateCleanupFlags.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                {diag.privateCleanupFlags.map((c) => (
                  <div key={c.id} style={{ fontSize: 11.5, padding: "7px 9px", borderRadius: 6, background: "var(--surface-2, #F6F8FA)", border: "1px solid var(--border)" }}>
                    <strong>{zh ? c.titleZh : c.titleEn}</strong>
                    <div style={{ color: "var(--muted)", marginTop: 2 }}>{zh ? c.detailZh : c.detailEn}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {recovery && <div className="banner-alert" role="status">
        {recovery === "currency_changed"
          ? zh ? "币种已变更，旧条款金额未套用。请核对后重新录入，保存将替换旧情景。" : "Currency changed. Old monetary terms were not reused. Saving replaces the previous scenario."
          : zh ? "已保存条款与当前交易不兼容。请核对后再保存，旧记录暂时保留。" : "Saved terms are incompatible with this transaction. Review before replacing the previous scenario."}
      </div>}
      {/* SECTION B: Interactive Exit Waterfall Chart + Cap Table Dilution Simulator */}
      <div className="panel" style={{ padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Layers size={16} />
              <h3 style={{ margin: 0, fontSize: 15 }}>
                {zh ? "优先股退出分配与多轮稀释" : "Preferred Stock Exit Waterfall & Multi-Round Dilution"}
              </h3>
            </div>
            {showWaterfallModel && !invalid ? <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
              {zh
                ? `名义投前 ${fmtM(output.headlinePreMoney)} · 扣除投前期权池后 ${fmtM(output.effectivePreMoneyForFounders)} · 本轮投后股比 ${output.newInvestorPostRoundPct}% → 退出稀释后 ${output.newInvestorFinalExitPct}%`
                : `Headline Pre ${fmtM(output.headlinePreMoney)} · Pre less pre-money ESOP ${fmtM(output.effectivePreMoneyForFounders)} · Investor ${output.newInvestorPostRoundPct}% Post → ${output.newInvestorFinalExitPct}% at Exit`}
            </div> : null}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn-secondary" onClick={() => void load()} disabled={loading || saving}>
              <RefreshCw size={13} />
              {stale ? (zh ? "放弃草稿并重新载入" : "Discard draft and reload") : (zh ? "重新载入" : "Reload")}
            </button>
            <button type="button" className="btn-primary" onClick={() => void handleSave()} disabled={!showWaterfallModel || !readyToSave || loading || saving || stale}>
              {saving ? <Loader2 size={13} className="spin" /> : savedToast ? <Check size={13} /> : <Save size={13} />}
              {savedToast ? (zh ? "已保存并重算" : "Saved") : (zh ? "保存当前情景并重算" : "Recalculate & Save")}
            </button>
          </div>
        </div>

        {/* Missing Terms Guardrail: never silently substitute defaults */}
        {!showWaterfallModel ? (
          <div style={{ padding: "20px 16px", border: "1px dashed var(--border)", borderRadius: 8, background: "var(--surface-sunken, #f8f9fb)", textAlign: "center", marginBottom: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              {zh ? "缺少优先顺位 / 转换条款，无法自动计算退出瀑布" : "Missing liquidation seniority / conversion terms — waterfall not computed"}
            </div>
            <p className="company-sub" style={{ fontSize: 12, maxWidth: 520, margin: "0 auto 12px" }}>
              {zh
                ? "当前没有保存的条款情景。开启后可用模板推演，也可录入并逐项核对真实条款。"
                : "No term scenario has been saved. Open the model to use assumptions or enter and verify actual terms."}
            </p>
            <button type="button" className="btn-secondary" onClick={() => setHypotheticalMode(true)}>
              {zh ? "用假设条款试算" : "Open Hypothetical Term Modeling"}
            </button>
          </div>
        ) : (
        <>
        <div className="status-toast" role="status">
          <strong>{draft.termsStatus === "verified" && dirty
            ? (zh ? "条款核验中 · 待保存" : "Review in progress · not yet saved")
            : waterfallTermsLabel(draft.termsStatus, zh)}</strong>
          {dirty && !invalid && <div>{zh ? "修改尚未保存，结果为当前输入的实时试算。" : "Live preview of unsaved inputs."}</div>}
          {invalid && <div role="alert">{invalid}</div>}
          {assumed.length > 0 && <div>{zh ? "以下交易金额仍是假设，结果仅供试算：" : "Simulation only. Assumed values: "}
            {assumed.map(field => ({ askingPreMoney: zh ? "投前" : "pre-money", roundRaiseAmount: zh ? "整轮" : "total round", investmentAmount: zh ? "拟投" : "cheque" })[field]).join(zh ? "、" : ", ")}
          </div>}
          {saved?.scenario && !invalid && <div>{describeDilution({
            ...saved, input: draft, output, scenario: { ...saved.scenario, activeDilutionPct: waterfallDilutionPct(draft.futureRounds) },
          }, zh)}</div>}
        </div>
        <div style={{ marginBottom: 12 }}>
          <div>{zh
            ? `共享交易基准 · 投前 ${fmtM(draft.preMoneyValuation)} · 整轮募资 ${fmtM(draft.roundRaiseAmount ?? draft.investmentAmount)} · 本基金拟投 ${fmtM(draft.investmentAmount)} · 投后 ${fmtM(output.headlinePostMoney)}`
            : `Shared transaction · Pre-money ${fmtM(draft.preMoneyValuation)} · Total round ${fmtM(draft.roundRaiseAmount ?? draft.investmentAmount)} · Fund cheque ${fmtM(draft.investmentAmount)} · Post-money ${fmtM(output.headlinePostMoney)}`}</div>
          <button type="button" className="btn-secondary" onClick={onOpenValuation}>{zh ? "在估值页编辑交易基准" : "Edit shared inputs in Valuation"}</button>
          {(draft.roundRaiseAmount ?? 0) > draft.investmentAmount && (
            <small className="muted-copy">{zh ? "同轮其他投资人的股比单列，其清算条款未建模，收益计入其他股东。" : "Other same-round ownership is shown separately. Their preferences are not modeled and payouts are pooled with other holders."}</small>
          )}
        </div>
        <fieldset disabled={saving || loading} style={{ border: 0, padding: 0, margin: "0 0 14px", minWidth: 0 }}>
          <label className="field-label">
            <span>{zh ? "条款身份" : "Term status"}</span>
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
              if (saved) setDraft(switchDilutionMode(draft, e.target.value as "baseline" | "local", saved));
            }}>
              <option value="baseline">{zh ? "跟随估值基准" : "Follow valuation baseline"}</option>
              <option value="local">{zh ? "使用瀑布局部情景" : "Use waterfall local scenario"}</option>
            </select>
          </label>
          {draft.dilutionMode === "local" && draft.futureRounds.map((round, index) => (
            <label className="field-label" key={index}>
              <span>{zh ? "后续第 " + (index + 1) + " 轮稀释 (%)" : round.name + " (dilution %)"}</span>
              <input type="number" min={0} max={70} step={0.1} value={Number((round.dilutionPct * 100).toFixed(3))}
                onChange={(e) => setDraft({ ...draft, futureRounds: draft.futureRounds.map((item, i) =>
                  i === index ? { ...item, dilutionPct: Number(e.target.value) / 100 } : item) })} />
              <button type="button" className="btn-secondary" onClick={() =>
                setDraft({ ...draft, futureRounds: draft.futureRounds.filter((_, i) => i !== index) })
              }>{zh ? "移除此轮" : "Remove round"}</button>
            </label>
          ))}
          {draft.dilutionMode === "local" && <button type="button" className="btn-secondary" onClick={() =>
            setDraft({ ...draft, futureRounds: [...draft.futureRounds, { name: `Round ${draft.futureRounds.length + 1}`, dilutionPct: 0 }] })
          }>{zh ? "添加稀释轮次" : "Add dilution round"}</button>}
        </fieldset>
        {/* Headline Valuation Illusion Alerts */}
        {!invalid && output.illusionAlerts.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
            {output.illusionAlerts.map((a) => (
              <div
                key={a.code}
                style={{
                  fontSize: 12,
                  padding: "8px 12px",
                  borderRadius: 6,
                  background: a.severity === "critical" ? "#FBEAEA" : "#FBF1E1",
                  border: `1px solid ${a.severity === "critical" ? "#F1C9C8" : "#F0D9AE"}`,
                  color: a.severity === "critical" ? "#8E2522" : "#7E4D0A",
                }}
              >
                <AlertTriangle size={13} style={{ verticalAlign: "middle", marginRight: 6 }} />
                {zh ? ({
                  liq_pref_above_1x: `本基金优先清算倍数为 ${draft.liquidationMultiple} 倍，含累计股息的优先款为 ${fmtM(output.thresholds.preferenceThreshold)}。`,
                  uncapped_double_dip: `参与分配无上限。优先款全部支付后，本基金按退出股比 ${output.newInvestorFinalExitPct}% 继续分配余额。`,
                  capped_double_dip: `参与分配在退出金额达到 ${fmtM(output.thresholds.capHitThreshold ?? 0)} 时封顶，超过 ${fmtM(output.thresholds.commonSwitchThreshold ?? 0)} 时转股收益更高。`,
                  option_pool_shuffle: `相较投后同比例预留，投前预留期权池使创始人少持有 ${output.optionPoolShuffleFounderCostPct} 个百分点。`,
                  liquidation_stack_overhang: `前轮清算款 ${fmtM(draft.priorLiquidationStack)}，全部优先款合计 ${fmtM(draft.priorLiquidationStack + output.thresholds.preferenceThreshold)}。`,
                } as Record<string, string>)[a.code] ?? a.detail : <><strong>{a.title}</strong> {a.detail}</>}
              </div>
            ))}
          </div>
        )}

        {/* SVG Payoff Curve */}
        {!invalid && <div style={{ overflowX: "auto", marginBottom: 16 }}>
          <p className="company-sub">{zh ? "横轴为可分配退出金额，纵轴为所得金额。前轮按固定优先款计算，本基金转股后按扣除前轮优先款的余额分配。后续轮仅模拟股权稀释。" : "Distributable exit value vs. proceeds. Earlier preferences are fixed claims paid before distributing common proceeds. Future rounds model dilution only."}</p>
          {draft.safeNote && <p className="company-sub">{zh ? "转换按投前口径简化试算，取估值上限与折后估值中的较低者。未计利息及其他特殊条款。" : "Simplified pre-money conversion at the lower of the cap and discounted valuation. Interest and other special terms are excluded."}</p>}
          <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", maxWidth: W, height: "auto", display: "block" }}>
            {/* Gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const yVal = maxY * t;
              const y = yPos(yVal);
              const xVal = maxX * t;
              const x = xPos(xVal);
              return (
                <g key={t}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--border)" strokeDasharray="2 3" />
                  <text x={padL - 8} y={y + 3} textAnchor="end" fontSize={10} fill="var(--muted)">
                    {axisMoney(yVal)}
                  </text>
                  <text x={x} y={H - 12} textAnchor="middle" fontSize={10} fill="var(--muted)">
                    {axisMoney(xVal)}
                  </text>
                </g>
              );
            })}

            {/* Threshold vertical lines */}
            {markers.map((m, idx) => {
              const x = xPos(m.value);
              return (
                <g key={m.label}>
                  <line x1={x} y1={padT} x2={x} y2={H - padB} stroke={m.color} strokeWidth={1.3} strokeDasharray="3 3" />
                  <text x={x + 4} y={padT + 11 + idx * 13} fontSize={9.5} fontWeight={600} fill={m.color}>
                    {m.label}
                  </text>
                </g>
              );
            })}

            {/* Payoff Curves */}
            <path d={fndPath} fill="none" stroke="#107A68" strokeDasharray="6 3" strokeWidth={2.4} />
            <path d={invPath} fill="none" stroke="#2B4C9B" strokeWidth={2.6} />

            {/* Legend */}
            <g transform={`translate(${padL + 10}, 6)`}>
              <line x1={0} y1={6} x2={16} y2={6} stroke="#2B4C9B" strokeWidth={2.6} />
              <text x={22} y={10} fontSize={11} fontWeight={600} fill="var(--ink)">
                {zh ? "本基金所得" : "Fund proceeds"}
              </text>
              <line x1={140} y1={6} x2={156} y2={6} stroke="#107A68" strokeDasharray="6 3" strokeWidth={2.4} />
              <text x={162} y={10} fontSize={11} fontWeight={600} fill="var(--ink)">
                {zh ? "创始人所得" : "Founder proceeds"}
              </text>
            </g>
          </svg>
        </div>}

        {/* 2-Column Term Sheet Inputs + Cap Table / Multi-Round Dilution */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
          <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 14 }}>
            <h4 style={{ margin: "0 0 10px 0", fontSize: 13.5 }}>
              {zh ? "交易结构与优先股条款参数" : "Deal Structure & Preferred Terms"}
            </h4>
            <fieldset disabled={saving || loading} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <label className="field-label">
                <span>{zh ? "ESOP 期权池 (%)" : "ESOP Pool (%)"}</span>
                <input
                  type="number"
                  min={0} max={40} step="0.1"
                  value={Number((draft.esopPoolPct * 100).toFixed(4))}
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
                <span>{zh ? "优先清算倍数（倍）" : "Liquidation Pref (x)"}</span>
                <input
                  type="number" min={0} step={0.1}
                  value={draft.liquidationMultiple}
                  onChange={(e) => updateDraft({ ...draft, liquidationMultiple: Number(e.target.value) })}
                />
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
                    placeholder={zh ? "无上限" : "Uncapped"}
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
                    <span>{zh ? "转换估值上限口径" : "Valuation cap basis"}</span>
                    <select value={draft.safeNote.capBasis ?? "pre_money"} onChange={e =>
                      updateDraft({...draft, safeNote:{...draft.safeNote!,capBasis:e.target.value as "pre_money" | "post_money"}})}>
                      <option value="pre_money">{zh ? "投前（旧记录默认）" : "Pre-money (legacy default)"}</option>
                      <option value="post_money">{zh ? "投后 SAFE" : "Post-money SAFE"}</option>
                    </select>
                    <small>{zh ? "只模拟单张转换工具。请按合同复核期权池、利息、多张 SAFE 及最惠条款。" : "Single instrument only. Review pool, interest, multiple SAFEs and MFN terms separately."}</small>
                  </label>
                  <label className="field-label">
                    <span>{zh ? `转换本金 (${cur}M)` : `Principal (${cur}M)`}</span>
                    <input type="number" min={0} step={0.01} value={draft.safeNote.amount} onChange={(e) =>
                      updateDraft({ ...draft, safeNote: { ...draft.safeNote!, amount: Number(e.target.value) } })} />
                  </label>
                  <label className="field-label">
                    <span>{zh ? `转换估值上限 (${cur}M，空为无上限)` : `Valuation cap (${cur}M, blank if none)`}</span>
                    <input type="number" min={0} step={0.01} value={draft.safeNote.valuationCap ?? ""} onChange={(e) =>
                      updateDraft({ ...draft, safeNote: { ...draft.safeNote!, valuationCap: e.target.value === "" ? null : Number(e.target.value) } })} />
                  </label>
                  <label className="field-label">
                    <span>{zh ? "转换折扣 (%)" : "Conversion discount (%)"}</span>
                    <input type="number" min={0} max={60} step={0.1} value={draft.safeNote.discountPct * 100} onChange={(e) =>
                      updateDraft({ ...draft, safeNote: { ...draft.safeNote!, discountPct: Number(e.target.value) / 100 } })} />
                  </label>
                </>
              )}
              {!validConversion && <small role="status">{zh ? "本金须为正，投后上限须高于本金。" : "Use a positive principal and a post-money cap above principal."}</small>}
              <label className="field-label">
                <span>{zh ? "清算顺位" : "Liquidation seniority"}</span>
                <select disabled={saving || loading} value={draft.seniority} onChange={(e) => updateDraft({
                  ...draft, seniority: e.target.value as WaterfallInputDto["seniority"],
                })}>
                  <option value="pari_passu">{zh ? "同等顺位" : "Pari passu"}</option>
                  <option value="senior">{zh ? "优先于前轮" : "Senior to prior stack"}</option>
                </select>
              </label>
              <label className="field-label">
                <span>{zh ? `前轮清算堆叠 (${cur}M)` : `Prior Liq. Stack (${cur}M)`}</span>
                <input
                  type="number"
                  min={0} step="0.01"
                  value={draft.priorLiquidationStack}
                  onChange={(e) => updateDraft({ ...draft, priorLiquidationStack: Number(e.target.value) })}
                />
              </label>
              <label className="field-label">
                <span>{zh ? "原投资人投前持股 (%)" : "Existing investors, pre (%)"}</span>
                <input type="number" min={0} max={100} step={0.1} value={Number((draft.existingInvestorPct * 100).toFixed(4))}
                  onChange={(e) => updateDraft({ ...draft, existingInvestorPct: Number(e.target.value) / 100 })} />
              </label>
              <label className="field-label">
                <span>{zh ? "年累积股息率（单利 %）" : "Annual dividend (simple %)"}</span>
                <input type="number" min={0} step={0.1} value={Number((draft.annualDividendPct * 100).toFixed(4))}
                  onChange={(e) => updateDraft({ ...draft, annualDividendPct: Number(e.target.value) / 100 })} />
              </label>
              <label className="field-label">
                <span>{zh ? "股息累积年限" : "Dividend accrual years"}</span>
                <input type="number" min={0} step={0.5} value={draft.holdingYears}
                  onChange={(e) => updateDraft({ ...draft, holdingYears: Number(e.target.value) })} />
              </label>
            </fieldset>
            {invalid && <p role="alert" className="banner-alert">{invalid}</p>}
          </div>

          {/* Cap Table & Multi-Round Dilution Table */}
          {!invalid && <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 14 }}>
            <h4 style={{ margin: "0 0 10px 0", fontSize: 13.5 }}>
              {zh ? "Cap Table 与多轮稀释演进" : "Cap Table & Multi-Round Dilution"}
            </h4>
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
                  <tr key={row.key}>
                    <td style={{ fontWeight: row.key === "new_investor" || row.key === "founders" ? 600 : 400 }}>{zh ? holderLabels[row.key] ?? row.label : row.label}</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{row.preRoundPct}%</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{row.postRoundPct}%</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{row.finalExitPct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 6 }}>
              {zh ? "多轮递归稀释轨迹：" : "Multi-Round Recursive Dilution:"}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {output.roundByRoundDilution.map((r, i) => (
                <div key={i} style={{ fontSize: 11, padding: "5px 8px", borderRadius: 6, background: "var(--surface-2, #F6F8FA)", border: "1px solid var(--border)" }}>
                  <strong>{zh ? (i === 0 ? "本轮投后" : draft.dilutionMode === "baseline" ? "基准情景 " + i : "后续第 " + i + " 轮") : r.roundName}</strong> · {zh ? "创始人" : "Founders"} {r.founderPct}% · {zh ? "本基金" : "Fund"} {r.newInvestorPct}%
                </div>
              ))}
            </div>
          </div>}
        </div>
        </>
        )}
      </div>
    </div>
  );
}
