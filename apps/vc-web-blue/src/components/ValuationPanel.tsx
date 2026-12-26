import { AlertTriangle, Check, Loader2, RefreshCw, Save, ArrowRight, ArrowUpRight } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  vcApi,
  type ValuationInputDto,
  type ValuationOutputDto,
} from "../api";
import type { Locale } from "../i18n";
import { LoadFailure } from "./LoadFailure";
import { ValuationDraftPanel } from "./ValuationDraftPanel";
import { arrBasisLabel, chequeGrounded, fmtMoneyM, groundedTransaction, sourceLabel, trialReasons, valuationGrounding } from "../transaction-display";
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
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [section,setSection] = useState<"summary"|"inputs"|"sources">("summary");
  const [method,setMethod] = useState<"scorecard"|"vcm"|"scenarios"|"comps">("scorecard");
  const [showTrialChart, setShowTrialChart] = useState(false);

  const zh = locale === "zh";
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setError(null);
    try {
      const res = await vcApi.valuation(dealId);
      const restored = readDraft(draftKey);
      setSavedInput(res.input);
      setDraft(restored?.input ?? res.input);
      setOutput(res.output);
      setPeersText(restored?.peersText ?? res.input.comps.peerMultiples.join(", "));
      onUpdatedRef.current?.(res.output);
      setUpdatedAt(Date.now());
    } catch (error) {
      setLoadError({ error });
    } finally {
      setLoading(false);
    }
  }, [dealId, draftKey]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const dirty = Boolean(savedInput && draft && (
    JSON.stringify(savedInput) !== JSON.stringify(draft) || peersText !== savedInput.comps.peerMultiples.join(", ")
  ));

  useEffect(() => {
    if (!savedInput || !draft) return;
    try {
      if (dirty) sessionStorage.setItem(draftKey, JSON.stringify({ input: draft, peersText }));
      else sessionStorage.removeItem(draftKey);
      setDraftStorageError(false);
    } catch {
      setDraftStorageError(dirty);
    }
  }, [draft, draftKey, dirty, peersText, savedInput]);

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
    if (!draft || saving) return false;
    const payload = draft;
    setSaving(true);
    setError(null);
    try {
      const parsedPeers = peersText
        .split(/[,，\s]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (peersText !== payload.comps.peerMultiples.join(", ") && parsedPeers.length < 2) {
        setError(zh ? "请至少输入两个有效的可比倍数。" : "Enter at least two valid peer multiples.");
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
      const res = await vcApi.saveValuation(dealId, finalPayload);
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
      setError(e instanceof Error ? e.message : String(e));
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
        <div>{zh ? "正在加载估值模型…" : "Loading VC valuation model…"}</div>
      </div>
    );
  }

  const unit = zh
    ? ({USD:"百万美元", CNY:"百万元", HKD:"百万港元"} as Record<string,string>)[output.currency] || "百万 " + output.currency
    : output.currency + " M";
  const fmtM = (n: number | null | undefined) => fmtMoneyM(n, output.currency);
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
  const basis = valuationGrounding(output, zh);
  const { consensus, reverseAsk:reverse } = output;
  const total = output.roundRaiseAmount;
  const hasRound = total != null && total > 0 && !!output.transactionSources?.roundRaiseAmount && output.transactionSources.roundRaiseAmount.kind !== "assumption";
  const hasCheque = chequeGrounded(output);
  const share = hasRound && hasCheque && output.investmentAmount >= 0 && output.investmentAmount <= total
    ? output.investmentAmount / total : null;
  const showChart = basis.range || showTrialChart;
  const savedModel = savedInput ?? draft;
  const bandNames = zh
    ? {scorecard:"评分卡", vcm:"VC 倒推法", scenarios:"情景加权", comps:"可比公司"}
    : {scorecard:"Scorecard", vcm:"VC method", scenarios:"Scenarios", comps:"Comparables"};
  const methods = Object.keys(bandNames) as (keyof typeof bandNames)[];
  const bands = output.footballField.filter(b=>b.enabled);
  const min = Math.min(0, ...bands.map(b=>b.low));
  const max = Math.max(1, ...bands.map(b=>b.high), basis.ask ? output.askingPreMoney : 0);
  const pos = (v:number) => ((v-min)/(max-min)*100)+"%";
  const savedAction = <div className="vl-save">
    <button type="button" className="btn-secondary" onClick={discardDraft} disabled={loading || saving || !dirty}>
      <RefreshCw size={13}/>{zh?"重置草稿":"Reset draft"}
    </button>
    <button type="button" className="btn-primary" onClick={()=>void handleSave()} disabled={saving}>
      {saving?<Loader2 size={13} className="spin"/>:savedToast?<Check size={13}/>:<Save size={13}/>}
      {savedToast?(zh?"已保存并重算":"Saved"):(zh?"保存假设并重算":"Recalculate & Save")}
    </button>
  </div>;
  // The action links sit below the chart on narrow screens. Bring the new content into view.
  const reveal = (next: typeof section) => {
    setSection(next);
    const tab = document.getElementById("vl-tab-" + next);
    tab?.focus({preventScroll: true});
    tab?.scrollIntoView({block: "nearest", inline: "nearest"});
  };
  const edit = (which: keyof typeof bandNames) => {setMethod(which);reveal("inputs")};
  const dataAction = () => reveal("sources");
  const unresolved = output.arrBasis?.kind === "unverified_conflict";
  const metric = output.arrBasis?.metric==="revenue" ? (zh?"营业收入":"Revenue") : "ARR";
  const actionRows = [
    ...(!basis.arr ? [{label:output.arrBasis?.kind==="fx_missing" ? (zh?"补充汇率":"Provide FX rate") :
      unresolved ? (zh?"核对收入差异":"Reconcile revenue") : (zh?"提供收入依据":"Add revenue evidence"),
      note:output.arrBasis?.kind==="fx_missing"
        ? (output.arrBasis.originalCurrency || metric)+" → "+output.currency
        : (unresolved?(zh?"材料口径有冲突":"Conflicting sources"):metric),
      onClick:unresolved&&onOpenDd?onOpenDd:dataAction}] : []),
    ...(output.peersAssumed ? [{label:zh?"填写可比公司倍数":"Enter peer multiples",note:zh?"当前为模型默认值":"Using model defaults",onClick:()=>edit("comps")}] : []),
    ...(!basis.ask ? [{label:zh?"录入投前报价":"Add the pre-money ask", note:zh?"待创始人确认":"Awaiting confirmation",onClick:()=>edit("scorecard")}] : []),
  ];
  const verdict = trial.length || !basis.ask || !basis.range || consensus.suppressed ? null :
    ({cheap:zh?"报价偏低":"Below range",fair:zh?"报价适中":"Fair value",expensive:zh?"报价偏高":"Above range",insufficient_data:zh?"数据不足":"Not enough data"})[consensus.verdict];
  const views = [
    {key:"summary", label:zh?"概览":"Overview"},
    {key:"sources", label:zh?"材料取数":"Sources"},
    {key:"inputs", label:zh?"模型参数":"Assumptions"},
  ] as const;
  const priceStatus = !basis.range ? (zh?"估值依据待补":"Inputs needed") :
    consensus.suppressed ? (zh?"模型口径不一致":"Inconsistent methods") :
    trial.length ? (zh?"估值仅供试算":"Trial valuation") :
    verdict || (zh?"投前估值区间":"Pre-money range");
  const txSource = (field: "roundRaiseAmount"|"investmentAmount"|"askingPreMoney")=>{
    const source=output.transactionSources?.[field];
    return source?.evidenceId&&onInspectEvidence
      ? <button type="button" className="vl-inline" onClick={()=>onInspectEvidence(source.evidenceId!)}>{cleanCitation(source.citation)}<ArrowUpRight size={13}/></button>
      : <span>{sourceLabel(source,zh)}</span>;
  };
  const savedRound = savedModel.roundRaiseAmount??savedModel.investmentAmount;
  const draftRound = draft.roundRaiseAmount??draft.investmentAmount;
  const changedPrice = draftRound!==savedRound||draft.askingPreMoney!==savedModel.askingPreMoney||draft.investmentAmount!==savedModel.investmentAmount;
  const changedOwnership = draftRound>=draft.investmentAmount && draft.investmentAmount>0 && draft.askingPreMoney>0
    ? (draft.investmentAmount/(draft.askingPreMoney+draftRound)*100).toFixed(2)+"%" : "—";
  return (
    <div className="model-sheet valuation-sheet lens-valuation finance-paper">
      {loadError && <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} updatedAt={updatedAt} />}
      {error && (
        <div className="banner-alert">
          <AlertTriangle size={14} /> {error}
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
                <button autoFocus type="button" className="btn-primary" disabled={saving} onClick={async () => {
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
      <header className="finance-head">
        <h2>{zh?"估值与敏感性":"Valuation & sensitivity"}</h2>
        <div className="vl-tabs" role="tablist" aria-label={zh?"估值视图":"Valuation views"}
          onKeyDown={e=>{
            const idx=views.findIndex(v=>v.key===section);
            if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
            e.preventDefault();
            const key=views[e.key==="Home"?0:e.key==="End"?2:(idx+(e.key==="ArrowRight"?1:2))%3].key;
            setSection(key);document.getElementById("vl-tab-"+key)?.focus();
          }}>
          {views.map(v=><button id={"vl-tab-"+v.key} key={v.key} type="button" role="tab" aria-selected={v.key===section}
            aria-label={v.key==="inputs"?(zh?"模型参数 · 展开 4 套模型":"Assumptions · All 4 model inputs"):undefined}
            aria-controls={"vl-"+v.key} tabIndex={v.key===section?0:-1} onClick={()=>setSection(v.key)}>
            {v.label}{v.key==="inputs"&&dirty&&<i aria-hidden="true"/>}
          </button>)}
        </div>
      </header>
      <div id="vl-sources" role="tabpanel" aria-labelledby="vl-tab-sources" hidden={section!=="sources"}>
        <ValuationDraftPanel dealId={dealId} zh={zh} version={version} onInspectEvidence={onInspectEvidence} onOpenDd={onOpenDd} onMaterialsChanged={onMaterialsChanged} onChanged={()=>void load()}/>
      </div>
      <div id="vl-summary" role="tabpanel" aria-labelledby="vl-tab-summary" hidden={section!=="summary"}>
        <div className="vl-spread">
          <section className="vl-main">
            {!showChart ? <>
              <h3>{zh?"本轮融资结构":"Round breakdown"}</h3>
              <div className="vl-amounts">
                <div>
                  <span>{zh?"本基金拟投":"Fund cheque"}</span>
                  <strong>{hasCheque?fmtM(output.investmentAmount):"—"}</strong>
                  {hasCheque?txSource("investmentAmount"):<button className="vl-inline" type="button" onClick={()=>edit("scorecard")}>{zh?"填写拟投金额":"Enter cheque"} <ArrowUpRight size={14}/></button>}
                </div>
                <div>
                  <span>{zh?"整轮募资":"Total raise"}</span>
                  <strong>{hasRound?fmtM(total):"—"}</strong>
                  {hasRound?txSource("roundRaiseAmount"):<button className="vl-inline" type="button" onClick={()=>edit("scorecard")}>{zh?"填写整轮募资":"Enter raise"} <ArrowUpRight size={14}/></button>}
                </div>
              </div>
              {share!==null ? <figure className="vl-ruler" aria-label={zh?"本基金拟投占本轮募资比例":"Cheque as a share of this round"}>
                <div className="vl-scale" aria-hidden="true">
                  <span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span>
                </div>
                <div className="vl-rail" aria-hidden="true"><i style={{width:share*100+"%"}}/></div>
                <figcaption>
                  <span>{zh?"占本轮募资":"Share of round"} <b>{(share*100).toFixed(2)}%</b></span>
                  <span>{zh?"其余募资额":"Rest of round"} <b>{fmtM(total!-output.investmentAmount)}</b></span>
                </figcaption>
              </figure> : <p className="vl-copy">{zh?"核对拟投金额和整轮募资后，可查看出资比例。":"Confirm the cheque and total raise to compare funding amounts."}</p>}
              <p className="vl-copy">{!basis.ask ? (zh?"投前报价尚未披露，暂无法计算入场股比。":"Entry ownership is pending a pre-money ask.") :
                (zh?"股比以投后估值为分母，出资比例以整轮募资额为分母。":"Ownership uses post-money value. Funding share uses the total round.")}</p>
              <button type="button" className="vl-inline" onClick={()=>edit("scorecard")}>{zh?"调整交易假设":"Edit round inputs"}<ArrowRight size={15}/></button>
            </> : <>
              <div className="vl-chart-title">
                <h3>{!basis.range||trial.length?(zh?"投前区间试算":"Trial pre-money range"):(zh?"投前估值区间":"Pre-money range")}</h3>
                <span>{output.currency} · {zh?"百万":"millions"}</span>
              </div>
              {consensus.suppressed?<p className="vl-copy">{consensus.suppressionReason||(zh?"估值口径不一致，暂不合并。":"The methods use different bases. No combined range is available.")}</p>:
                <div className="vl-consensus">
                  <strong>{fmtM(consensus.low)} – {fmtM(consensus.high)}</strong>
                  <span>{zh?"中位":"Mid"} {fmtM(consensus.mid)}</span>
                </div>}
              <div className="vl-bands" aria-label={zh?"各估值方法区间":"Valuation methods"}>
                {bands.map(b=><button key={b.method} className="vl-range-row" type="button" onClick={()=>edit(b.method)}
                  title={zh?"调整参数":"Edit assumptions"}>
                  <span>{bandNames[b.method]} <ArrowUpRight size={13}/><small>{fmtM(b.low)} – {fmtM(b.high)}</small></span>
                  <span className="vl-track" aria-hidden="true">
                    <i style={{left:pos(b.low),width:((b.high-b.low)/(max-min)*100)+"%"}}/>
                    <b style={{left:pos(b.mid)}}/>
                    {basis.ask&&<em style={{left:pos(output.askingPreMoney)}}/>}
                  </span>
                  <strong>{fmtM(b.mid)}</strong>
                </button>)}
              </div>
              <div className="vl-key"><span>{zh?"中位值":"Midpoint"}</span>{basis.ask&&<span>{zh?"投前报价":"Ask"} {fmtM(output.askingPreMoney)}</span>}</div>
            </>}
          </section>
          <aside className="vl-rail-notes">
            <h3>{priceStatus}</h3>
            {verdict&&consensus.askingDeltaPct!=null&&<p className="vl-copy">{zh?"报价相对中位值":"Ask vs midpoint"} {consensus.askingDeltaPct>0?"+":""}{consensus.askingDeltaPct}%</p>}
            {actionRows.map(r=><button type="button" key={r.label} className="vl-task" onClick={r.onClick}>
              <span>{r.label}<small>{r.note}</small></span><ArrowRight size={16}/>
            </button>)}
            {basis.range&&<p className="vl-copy">{arrBasisLabel(output.arrBasis,zh)}</p>}
            {basis.range&&<button className="vl-inline" type="button" onClick={dataAction}>{zh?"核查估值来源":"Inspect sources"}<ArrowUpRight size={14}/></button>}
            {!basis.range&&<>
              <button type="button" className="vl-preview btn-secondary" aria-expanded={showTrialChart} onClick={()=>{setShowTrialChart(!showTrialChart);reveal("summary")}}>
                {showTrialChart?(zh?"收起试算":"Close trial"):(zh?"用默认假设试算":"Preview default assumptions")}
                <ArrowRight size={15}/>
              </button>
              <p>{zh?"试算结果仅供讨论，不写入 IC 估值结论。":"Trial figures are excluded from the IC valuation conclusion."}</p>
            </>}
          </aside>
        </div>
        {basis.ask && <section className="vl-exit">
          <div>
            <h3>{zh?"按报价入场":"Entry at the ask"}</h3>
            <p className="vl-copy">{zh?"同轮同价":"Same price across this round"} · {txSource("askingPreMoney")}</p>
            <dl>{[
              [zh?"投前报价":"Pre-money ask",fmtM(output.askingPreMoney)],
              [zh?"投后估值":"Post-money",fmtM(output.askingPostMoney)],
              [zh?"本基金拟投":"Fund cheque",fmtM(output.investmentAmount)],
              [zh?"入场股比":"Entry ownership",reverse.ownershipAtAskPct+"%"],
              [zh?"估值基准退出股比":"Baseline exit ownership",reverse.dilutedOwnershipAtExitPct+"%"]
            ].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
            {(!hasRound||!hasCheque)&&<p className="vl-copy">{zh?"含尚未确认的交易假设。":"Includes unconfirmed transaction assumptions."}</p>}
          </div>
          <div>
            <h3>{zh?"实现 "+reverse.targetMoic+"× 回报的条件":"Required for "+reverse.targetMoic+"× MOIC"}</h3>
            <p className="vl-copy">{zh?"以 "+savedModel.vcm.exitYears+" 年后、"+savedModel.vcm.exitMultiple+"× 退出测算":savedModel.vcm.exitYears+" years to exit at "+savedModel.vcm.exitMultiple+"×"}</p>
            <dl>{[
              [zh?"退出估值":"Exit valuation",fmtM(reverse.requiredExitValue)],
              [zh?"退出年营收 / ARR":"Exit revenue / ARR",fmtM(reverse.requiredExitRevenue)],
              [zh?"年复合增速":"Implied CAGR",reverse.impliedAnnualGrowthPct==null?"—":reverse.impliedAnnualGrowthPct+"%"],
              [zh?"返还整只基金所需退出估值":"Exit to return fund",output.returnTheFund?fmtM(output.returnTheFund.requiredExitValue):(zh?"待填基金规模":"Set fund size")],
            ].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
            {output.returnTheFund&&<p className="vl-copy">{zh?"基金规模 ":"Fund size "}{fmtM(output.returnTheFund.fundSize)}{output.returnTheFund.fundMultipleAtExpectedExit!=null&&(zh?" · 预期退出可返还 ":" · Expected fund return ")+output.returnTheFund.fundMultipleAtExpectedExit+"×"}</p>}
            <button type="button" className="vl-inline" onClick={()=>edit("vcm")}>{zh?"调整退出假设":"Edit exit assumptions"} <ArrowRight size={15}/></button>
          </div>
        </section>}
        {showChart&&<details className="vl-notes">
          <summary>{zh?"交易与估值口径":"Transaction and valuation notes"}</summary>
          <p>{groundedTransaction(output,zh)}</p>
          {trial.map(t=><p key={t}>{t}</p>)}
        </details>}
      </div>
      <fieldset disabled={saving} hidden={section!=="inputs"} role="tabpanel" id="vl-inputs" aria-labelledby="vl-tab-inputs">
        <div className="vl-methods">
          {methods.map(k=><button key={k} data-method={k} type="button" aria-pressed={method===k} onClick={()=>setMethod(k)}>
            {k==="scorecard"?(zh?"交易与评分":"Deal & score"):bandNames[k]}<ArrowRight size={15}/>
          </button>)}
        </div>
        <div className="valuation-inputs">
        {/* Card 1: Deal Anchor & Scorecard Valuation Bridge */}
        <section hidden={method!=="scorecard"} className="vl-editor">
          <h4 style={{ margin: "0 0 12px 0", fontSize: 14 }}>
            {zh ? "本轮交易与评分卡估值" : "Round terms & scorecard"}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
            <label className="field-label">
              <span>{zh ? `投前估值 (${unit})` : `Asking Pre-Money (${unit})`}</span>
              <input
                type="number"
                step="0.5"
                value={draft.askingPreMoney}
                onChange={(e) => setDraft({ ...draft, askingPreMoney: Number(e.target.value) })}
              />
              {renderSource("askingPreMoney")}
            </label>
            <label className="field-label">
              <span>{zh ? `整轮募资 (${unit})` : `Total round raise (${unit})`}</span>
              <input type="number" min={0} step="any" value={draft.roundRaiseAmount ?? draft.investmentAmount}
                onChange={(e) => setDraft({ ...draft, roundRaiseAmount: Number(e.target.value) })} />
              {renderSource("roundRaiseAmount")}
            </label>
            <label className="field-label">
              <span>{zh ? `本基金拟投 (${unit})` : `Fund cheque (${unit})`}</span>
              <input
                type="number"
                step="any"
                value={draft.investmentAmount}
                onChange={(e) => setDraft({ ...draft, investmentAmount: Number(e.target.value) })}
              />
              {renderSource("investmentAmount")}
            </label>
            <label className="field-label">
              <span>{zh ? `同阶段投前中位数 (${unit})` : `Stage Median Pre-Money (${unit})`}</span>
              <input
                type="number"
                step="0.5"
                value={draft.stageMedianPreMoney}
                onChange={(e) => setDraft({ ...draft, stageMedianPreMoney: Number(e.target.value) })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? `当前 ARR / 营收 (${unit})` : `Current ARR (${unit})`}</span>
              <input
                type="number"
                step="0.1"
                value={draft.currentArr ?? 0}
                onChange={(e) => setDraft({ ...draft, currentArr: Number(e.target.value) })}
              />
              <small className="muted-copy">{draft.currentArr !== savedInput?.currentArr ? (zh ? "未保存的分析师输入" : "Unsaved analyst input") : arrBasisLabel(draft.arrBasis, zh)}</small>
            </label>
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
            {zh
              ? `Scorecard 综合系数 ${output.scorecard.overallMultiplier}x × 阶段中位 ${fmtM(output.scorecard.stageMedianPreMoney)} = `
              : `Scorecard Factor ${output.scorecard.overallMultiplier}x × Stage Median ${fmtM(output.scorecard.stageMedianPreMoney)} = `}
            <strong style={{ color: "var(--ink)" }}>{fmtM(output.scorecard.impliedPreMoneyMid)}</strong>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {savedInput && savedInput.screeningScore==null && output.scorecard.dimensions.every(d=>d.dimensionKey==="overall")
              ? <p className="muted-copy">{zh?"无可用的投资评分。此处使用阶段中位数作为中性假设，系数为 1。":"No investment score available. This estimate uses the stage median with a neutral 1× multiplier."}</p>
              : output.scorecard.dimensions.map((d) => (
              <div key={d.dimensionKey} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                <span style={{ width: 112, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {dimensionLabel(d.dimensionKey ?? d.label, zh)}
                </span>
                <div style={{ flex: 1, height: 7, borderRadius: 4, background: "var(--border)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.min(100, d.score)}%`, height: "100%", background: "var(--pd-blue)" }} />
                </div>
                <span style={{ width: 68, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  {d.score} ({d.multiplier}x)
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* Card 2: VC Method (VCM) */}
        <section hidden={method!=="vcm"} className="vl-editor">
          <h4 style={{ margin: "0 0 12px 0", fontSize: 14 }}>
            {zh ? "VC 法退出假设" : "VC exit assumptions"}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
            <label className="field-label">
              <span>{zh ? `退出年预期 ARR (${unit})` : `Projected Exit ARR (${unit})`}</span>
              <input
                type="number"
                step="1"
                value={draft.vcm.projectedExitMetric}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, projectedExitMetric: Number(e.target.value) } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "退出倍数 (EV/ARR)" : "Exit Multiple (x)"}</span>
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
                value={Math.round(draft.vcm.baseDiscountRate * 100)}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, baseDiscountRate: Number(e.target.value) / 100 } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "年化失败率 z (%)" : "Annual Failure Rate z (%)"}</span>
              <input
                type="number"
                step="1"
                value={Math.round(draft.vcm.annualFailureRate * 100)}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, annualFailureRate: Number(e.target.value) / 100 } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "后续累计稀释 (%)" : "Future Dilution (%)"}</span>
              <input
                type="number"
                step="2"
                value={Math.round(draft.vcm.expectedFutureDilution * 100)}
                onChange={(e) => setDraft({ ...draft, vcm: { ...draft.vcm, expectedFutureDilution: Number(e.target.value) / 100 } })}
              />
            </label>
          </div>
          <div className="vl-notes">
            <div>
              {zh ? "失败率调整折现率 ρ = (d+z)/(1-z)：" : "Failure-adjusted ρ = (d+z)/(1-z): "}
              <strong>{output.vcm.failureAdjustedDiscountRate}%</strong> · Target CCM: <strong>{output.vcm.targetCcm}x</strong>
            </div>
            <div>
              {zh ? "隐含投后估值：" : "Implied Post-Money: "}<strong>{fmtM(output.vcm.impliedPostMoney)}</strong> ·{" "}
              {zh ? "隐含投前：" : "Pre-Money: "}<strong>{fmtM(output.vcm.impliedPreMoney)}</strong>
              {output.vcm.requiredOwnershipPct != null ? ` (${zh ? "需持股" : "Req."} ${output.vcm.requiredOwnershipPct}%)` : ""}
            </div>
          </div>
        </section>

        {/* Card 3: 4-Scenario Probability-Weighted Valuation */}
        <section hidden={method!=="scenarios"} className="vl-editor">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h4 style={{ margin: 0, fontSize: 14 }}>
              {zh ? "四情景概率加权" : "Four-scenario probability-weighted"}
            </h4>
            <span style={{ fontSize: 12, color: output.scenarios.probabilityNormalized ? "var(--danger)" : "var(--muted)" }}>
              ΣP = {Math.round(output.scenarios.probabilitySum * 100)}%
            </span>
          </div>
          <div className="model-scenarios" style={{ overflowX: "auto" }}>
            <table className="data-table" style={{ width: "100%", fontSize: 12 }}>
              <thead>
                <tr>
                  <th>{zh ? "情景" : "Scenario"}</th>
                  <th>{zh ? "概率%" : "Prob%"}</th>
                  <th>{zh ? `退出(${unit})` : `Exit(${unit})`}</th>
                  <th>{zh ? "年限" : "Yrs"}</th>
                  <th>{zh ? "PV贡献" : "PV"}</th>
                </tr>
              </thead>
              <tbody>
                {draft.scenarios.map((sc, idx) => {
                  const resItem = output.scenarios.breakdown[idx];
                  return (
                    <tr key={sc.key}>
                      <td style={{ fontWeight: 600 }}>{sc.label}</td>
                      <td>
                        <input
                          type="number"
                          style={{ width: 52 }}
                          value={Math.round(sc.probability * 100)}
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
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 10 }}>
            {zh
              ? `期望退出估值 ${fmtM(output.scenarios.expectedExitValue)} → 隐含投前 ${fmtM(output.scenarios.impliedPreMoney)}（以 ${Math.round(draft.scenarioDiscountRate * 100)}% 无失败重复折现率折现）`
              : `Expected Exit ${fmtM(output.scenarios.expectedExitValue)} → Implied Pre-Money ${fmtM(output.scenarios.impliedPreMoney)} (discounted at ${Math.round(draft.scenarioDiscountRate * 100)}%)`}
          </div>
        </section>

        {/* Card 4: ICM / ECM Median & IQR Comps */}
        <section hidden={method!=="comps"} className="vl-editor">
          <h4 style={{ margin: "0 0 12px 0", fontSize: 14 }}>
            {zh ? "可比公司倍数（中位数与四分位）" : "Comparable multiples (median & IQR)"}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
            <label className="field-label" style={{ gridColumn: "1 / -1" }}>
              <span>{zh ? "可比公司倍数（用逗号分隔）" : "Peer multiples (comma-separated)"}</span>
              <input type="text" value={peersText} onChange={(e) => setPeersText(e.target.value)} />
              {output.peersAssumed ? <small className="muted-copy">{zh ? "模型默认倍数，不是这家公司的可比公司；请替换" : "Model defaults, not this company's comparables"}</small> : null}
            </label>
            <label className="field-label">
              <span>{zh ? `目标指标值 (${unit} ${draft.comps.metricLabel})` : `Metric Value (${unit} ${draft.comps.metricLabel})`}</span>
              <input
                type="number"
                step="0.1"
                value={draft.comps.metricValue}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, metricValue: Number(e.target.value) } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "流动性/核心人折价 (%)" : "Illiquidity / Key-Person Disc. (%)"}</span>
              <input
                type="number"
                step="5"
                value={Math.round(draft.comps.illiquidityDiscountPct * 100)}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, illiquidityDiscountPct: Number(e.target.value) / 100 } })}
              />
            </label>
            <label className="field-label">
              <span>{zh ? "公司指标口径" : "Company Metric Basis"}</span>
              <select
                value={draft.comps.metricBasis}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, metricBasis: e.target.value as "ltm" | "forward" } })}
              >
                <option value="ltm">LTM (Historical)</option>
                <option value="forward">Forward (NTM)</option>
              </select>
            </label>
            <label className="field-label">
              <span>{zh ? "可比倍数口径" : "Peer Multiple Basis"}</span>
              <select
                value={draft.comps.multipleBasis}
                onChange={(e) => setDraft({ ...draft, comps: { ...draft.comps, multipleBasis: e.target.value as "ltm" | "forward" } })}
              >
                <option value="ltm">LTM Multiples</option>
                <option value="forward">Forward Multiples</option>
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
                ? `可比样本为 M&A 并购交易（自动扣除 ${Math.round(draft.comps.minorityDiscountPct * 100)}% 少数股权折价，剥离控制权溢价）`
                : `M&A Transaction Comps (apply ${Math.round(draft.comps.minorityDiscountPct * 100)}% Minority Discount)`}
            </span>
          </label>

          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
            {zh ? "原始倍数：" : "Raw: "}P25 <strong>{output.comps.rawP25}x</strong> / Med <strong>{output.comps.rawMedian}x</strong> / P75 <strong>{output.comps.rawP75}x</strong> (Mean {output.comps.rawMean}x) →{" "}
            {zh ? "折价后中位 " : "Effective Med "}<strong>{output.comps.effectiveMedian}x</strong> ({fmtM(output.comps.impliedPreMoneyMid)})
            <div>{zh ? "这里没有加减净现金：如果倍数是 EV/ARR，这个数是企业价值，不等于投前估值。" : "Net cash is not included: with EV/ARR multiples this is enterprise value, not pre-money."}</div>
          </div>

          {output.comps.warnings.map((w, i) => (
            <div key={i} className="vl-warning">
              <AlertTriangle size={12} style={{ verticalAlign: "middle", marginRight: 5 }} />
              {w}
            </div>
          ))}
        </section>
        </div>
        <footer className="vl-apply">
          <div aria-live="polite">
            {changedPrice ? <>{zh?"草稿试算 · 入场股比 ":"Draft entry ownership "}<strong>{changedOwnership}</strong></>
              : basis.ask?<>{zh?"入场股比 ":"Calculated entry ownership "}<strong>{reverse.ownershipAtAskPct}%</strong></>
              : <>{zh?"等待投前报价":"Awaiting pre-money ask"}</>}
            <small>{dirty?(zh?"模型结果仍采用上次保存值":"Model outputs still reflect saved inputs"):(zh?"金额单位为百万 ":"Figures in millions of ")+output.currency}</small>
          </div>
          {savedAction}
        </footer>
      </fieldset>
    </div>
  );
});
