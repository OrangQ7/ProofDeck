import { FollowUpTree } from "./FollowUpTree";
import type { CompanyWorkspace } from "../api";
import { useEffect, useId, useState } from "react";
import { evaluateCognitiveBiases, evaluateDecisionTree } from "../../../gateway/src/modules/vc-screening/decision-portfolio-engine";
import { AlertTriangle, Check, CheckCircle2, Compass, Plus, Save, ShieldAlert, Trash2 } from "lucide-react";
import {
  vcApi,
  type CognitiveBiasKeyDto,
  type DealDecisionModelInputDto,
  type DealDecisionPayloadDto,
  type DdLine,
  type DecisionDimensionKeyDto,
  type DecisionTreeOutputDto,
  type DecisionStageKeyDto,
} from "../api";
import type { Locale } from "../i18n";

interface DecisionPortfolioPanelProps {
  points?: CompanyWorkspace["mrrHistory"];
  dealId: string;
  locale: Locale;
}

type SubTab = "tree" | "bias" | "check";

const STAGES: Array<{ key: DecisionStageKeyDto; zh: string; en: string }> = [
  { key: "earlyStage", zh: "1. 早期验证", en: "1. Early Stage" },
  { key: "crossChasm", zh: "2. 跨越鸿沟", en: "2. Crossing the Chasm" },
  { key: "massMarket", zh: "3. 大众规模化", en: "3. Mass-Market Scale" },
];

const DIMS: Array<{ key: DecisionDimensionKeyDto; zh: string; en: string; ddLine: DdLine }> = [
  { key: "market", zh: "市场", en: "Market", ddLine: "commercial" },
  { key: "product", zh: "产品", en: "Product", ddLine: "technology" },
  { key: "team", zh: "团队", en: "Team", ddLine: "hr" },
  { key: "financial", zh: "财务/融资", en: "Financial", ddLine: "financial" },
];

const multipleKeys = {
  market_leader: "marketLeader", challenger: "challenger", also_ran: "alsoRan",
  niche_only: "nicheOnly", fail_at_chasm: "failAtChasm", fail_early: "failEarly",
} as const;

function percent(p: number) {
  if (p > 0 && p < 0.0001) return "<0.01%";
  if (p < 1 && p > 0.9999) return ">99.99%";
  return `${Number((p * 100).toFixed(2))}%`;
}

function multiple(n: number) {
  return n > 0 && n < 0.01 ? "<0.01×" : `${n.toFixed(2)}×`;
}

function hurdleText(tree: DecisionTreeOutputDto, zh: boolean) {
  // When rounding masks a difference, use words instead of reporting e.g. 5.00 < 5.
  const status = tree.passesHurdle ? (zh ? "达到门槛" : "Met hurdle") : (zh ? "低于门槛" : "Below hurdle");
  const near = tree.pwMoi !== tree.hurdlePwMoi && Math.abs(tree.pwMoi - tree.hurdlePwMoi) < 0.005;
  return `${status} ${tree.hurdlePwMoi}×${near ? zh ? "（按未舍入值）" : " (before rounding)" : ""}`;
}

function NumericInput({ label, value, min, max = Number.MAX_SAFE_INTEGER, onChange, invalidText, setInvalidText }: {
  label: string; value: number; min: number; max?: number; onChange: (v: number) => void;
  invalidText?: string; setInvalidText: (text: string | null) => void;
}) {
  const hintId = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const invalid = invalidText !== undefined;
  return <span style={{ display: "inline-grid", gap: 3 }}>
    <input
      aria-label={label} type="number" min={min} max={max} step="any" required
      aria-invalid={invalid} aria-describedby={invalid ? hintId : undefined}
      value={invalidText ?? editing ?? value}
      onChange={(event) => {
        const field = event.currentTarget;
        if (!field.validity.valid) {
          setEditing(null);
          setInvalidText(field.value);
          return;
        }
        if (invalid) setInvalidText(null);
        setEditing(field.value);
        onChange(field.valueAsNumber);
      }}
      onKeyDown={e => { if (invalid && e.key === "Escape") setInvalidText(null); }}
      onBlur={() => setEditing(null)}
      style={{ width: 64, padding: "3px 5px", border: invalid ? "1px solid #b42318" : "1px solid var(--border-rule)", borderRadius: 4 }}
    />
    {invalid && <small id={hintId} style={{ color: "var(--reject-fg, #b42318)" }}>
      {max === Number.MAX_SAFE_INTEGER ? `≥ ${min}` : `${min} – ${max}`}
    </small>}
  </span>;
}

export function DecisionPortfolioPanel(props: DecisionPortfolioPanelProps) {
  // A pending request for the previous deal must never populate another deal.
  return <DealDecisionEditor key={props.dealId} {...props} />;
}

function DealDecisionEditor({ dealId, locale, points }: DecisionPortfolioPanelProps) {
  const zh = locale === "zh";
  const declining = points && points.length>1 && points[0]!.amount>points[points.length-1]!.amount && points.every(p=>p.currency===points[0]!.currency && p.amount>=0);
  const [tab, setSubTab] = useState<SubTab>(declining?"check":"tree");
  const subTab=tab==="check"&&!declining?"tree":tab;
  const [dealData, setDealData] = useState<DealDecisionPayloadDto | null>(null);
  const [dealDraft, setDealDraft] = useState<DealDecisionModelInputDto | null>(null);
  const [saving, setSaving] = useState(false);
  // Keep rejected text outside the model so blur and tab changes never
  // discard it, and only valid assumptions enter the calculations.
  const [invalidNumbers, setInvalidNumbers] = useState<Record<string, string>>({});
  const numericProps = (key: string) => ({
    invalidText: invalidNumbers[key],
    setInvalidText: (text: string | null) => setInvalidNumbers(previous => {
      const next = { ...previous };
      if (text === null) delete next[key];
      else next[key] = text;
      return next;
    }),
  });
  const [toast, setToast] = useState<string | null>(null);
  const [addedDrlKeys, setAddedDrlKeys] = useState<Record<string, boolean>>({});
  const [newCatEvent, setNewCatEvent] = useState("");
  const [newCatHorizon, setNewCatHorizon] = useState("6-12m");

  const [failure, setFailure] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setFailure(null);
    void vcApi.decisionAnalysis(dealId).then(d => {
      if (!active) return;
      setDealData(d);
      setDealDraft(d.input);
    }).catch(() => {
      if (active) setFailure("load");
    });
    return () => { active = false; };
  }, [dealId, retry]);

  if (!dealData || !dealDraft) {
    return (
      <section className="panel" style={{ padding: 24 }}>
        {failure ? <div role="alert">
          {zh ? "决策树加载失败。" : "Could not load the decision model. "}
          <button type="button" className="btn-secondary" onClick={() => setRetry(n => n + 1)}>{zh ? "重试" : "Retry"}</button>
        </div> : <p className="muted-copy">{zh ? "正在加载概率决策树与 IC 复核检查…" : "Loading decision tree & IC review…"}</p>}
      </section>
    );
  }

  // Mirror the service's pure calculations on every edit, without saving the draft.
  const invalidCount = Object.keys(invalidNumbers).length;
  const dirty = dealDraft !== dealData.input || invalidCount > 0;
  const tree = dirty ? evaluateDecisionTree(dealDraft.tree) : dealData.tree;
  const biases = dirty ? evaluateCognitiveBiases(dealDraft, tree, dealData.signals) : dealData.biases;
  const candidates = tree.voiRanking.filter(v => v.voiSwing > 0).slice(0, 3);
  const maxSwing = tree.voiRanking[0]?.voiSwing || 1;
  const triggeredBiases = biases.flags.filter((f) => f.triggered);
  const needsNote = Object.values(dealDraft.biasResolutions).some(r => r && r.status !== "open" && !r.note.trim());

  const saveDeal = async () => {
    if (saving || needsNote || invalidCount > 0) return;
    if (dealData.invalidSavedModel && !window.confirm(zh ? "旧模型格式异常，确定用当前假设覆盖？" : "Overwrite the invalid saved model with these assumptions?")) return;
    setSaving(true);
    setFailure(null);
    setToast(null);
    try {
      const updated = await vcApi.saveDecisionAnalysis(dealId, dealDraft);
      setDealData(updated);
      setDealDraft(current => current === dealDraft ? updated.input : current);
      setToast(zh ? "已保存概率树与 IC 复核记录" : "Saved decision tree & IC review");
    } catch {
      setFailure(zh ? "未保存。请核对输入和连接后重试，当前编辑已保留。" : "Save failed. Your edits are still here. Check inputs and connection, then retry.");
    } finally {
      setSaving(false);
    }
  };

  const pushToDrl = async (key: string, dim: DecisionDimensionKeyDto, title: string, purpose: string) => {
    const ddLine = DIMS.find((d) => d.key === dim)?.ddLine ?? "commercial";
    setToast(null);
    setFailure(null);
    try {
      const result = await vcApi.ddAddRequest(dealId, { line: ddLine, priority: "P0", title, purpose });
      setAddedDrlKeys((prev) => ({ ...prev, [key]: true }));
      setToast(result.existing ? (zh ? "清单中已有该补件" : "Already in DRL") : (zh ? "已加入尽调资料清单" : "Added to DD Data Request List (DRL)"));
    } catch {
      setFailure(zh ? "加入补件清单失败，请重试。" : "Could not add to DRL. Retry.");
    }
  };

  const updateNode = (
    stage: DecisionStageKeyDto,
    dim: DecisionDimensionKeyDto,
    field: "probability" | "uncertainty" | "rationale",
    val: number | string,
  ) => {
    setDealDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        tree: {
          ...prev.tree,
          stages: {
            ...prev.tree.stages,
            [stage]: {
              ...prev.tree.stages[stage],
              [dim]: { ...prev.tree.stages[stage][dim], [field]: val },
            },
          },
        },
      };
    });
  };

  const updateBiasResolution = (key: CognitiveBiasKeyDto, status: "open" | "mitigated" | "accepted", note?: string) => {
    setDealDraft((prev) => {
      if (!prev) return prev;
      const existing = prev.biasResolutions[key] ?? { status: "open", note: "" };
      return {
        ...prev,
        biasResolutions: {
          ...prev.biasResolutions,
          [key]: { status, note: note !== undefined ? note : existing.note },
        },
      };
    });
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* Top Sub-Navigation (Single-Deal Only; Fund Portfolio Simulator moved to top-level Fund nav) */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div style={{ display: "inline-flex", gap: 6, background: "var(--surface-sunken, #f4f5f7)", padding: 4, borderRadius: 8 }}>
          {declining && <button className={subTab==="check"?"btn-primary":"btn-secondary"} onClick={()=>setSubTab("check")} type="button">{zh?"收入核查决策树":"MRR decision tree"}</button>}
          {(
            [
              ["tree", zh ? "概率决策树 & 敏感性" : "Decision Tree & Sensitivity", Compass],
              ["bias", zh ? `IC 复核提问 (${triggeredBiases.length})` : `IC Review Prompts (${triggeredBiases.length})`, ShieldAlert],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              type="button"
              className={subTab === k ? "btn-primary" : "btn-secondary"}
              style={{ fontSize: 12, padding: "6px 12px", display: "inline-flex", alignItems: "center", gap: 6 }}
              onClick={() => setSubTab(k)}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {subTab!=="check" && dirty ? <span className="pill pill-watch">{zh ? "试算中，未保存" : "Preview · unsaved"}</span> : null}
          {toast && !dirty ? <span className="pill pill-proceed" style={{ fontSize: 12 }}>{toast}</span> : null}
          {subTab!=="check" && <button type="button" className="btn-primary" disabled={saving || needsNote || invalidCount > 0} onClick={() => void saveDeal()}>
            <Save size={14} />
            {saving ? (zh ? "计算并保存…" : "Saving…") : (zh ? "保存假设与复核记录" : "Save assumptions & review")}
          </button>}
        </div>
      </div>
      {subTab==="check" && points && <FollowUpTree dealId={dealId} points={points} zh={zh}/>}
      {failure && <div role="alert" style={{ color: "var(--reject-fg)" }}>{failure}</div>}
      {invalidCount > 0 && <div role="alert" style={{ color: "var(--reject-fg, #b42318)", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
        <span>{zh
          ? `决策树有 ${invalidCount} 项数值为空或超出范围，暂不能保存。试算沿用最近的有效值，请修正红框内的数字。`
          : `${invalidCount} blank or out-of-range tree inputs. Preview uses the last valid values. Correct the highlighted fields before saving.`}</span>
        {subTab !== "tree" && <button type="button" className="btn-secondary" onClick={() => setSubTab("tree")}>{zh ? "返回决策树" : "Back to tree"}</button>}
        <button type="button" className="btn-secondary" onClick={() => setInvalidNumbers({})}>{zh ? "恢复无效项的上次有效值" : "Revert invalid inputs"}</button>
      </div>}
      {needsNote && <div role="alert">{zh ? "请为已回应或接受的复核问题补充理由后再保存。" : "Enter a reason for each addressed or accepted prompt."}</div>}
      {dealData.invalidSavedModel && <div role="alert">{zh ? "旧模型参数异常，暂显示示例假设，未覆盖原记录。" : "Saved inputs invalid. Showing an example without overwriting your data."}</div>}
      {/* ==================== SUB-TAB 1: DECISION TREE & ONE-WAY SENSITIVITY ==================== */}
      {subTab === "tree" ? (
        <>
          <div style={{ padding: "10px 14px", borderRadius: 8, background: "var(--surface-sunken, #f4f6fa)", border: "1px solid var(--border-rule)", fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
            <strong style={{ color: "var(--ink-primary)" }}>{zh ? "策略推演沙盘 · " : "Strategy sandbox · "}
              {dirty ? (zh ? "未保存，导出仅含已保存的情景" : "Unsaved. Only saved scenarios are exported.") : dealData.persisted ? (zh ? "已保存的情景" : "Saved scenario") : (zh ? "初始假设，尚未保存" : "Illustrative inputs, not saved")}
            </strong>
            <div>{zh
              ? "初始概率由初筛分值映射或采用预设值，未经历史样本校准。分支占比和回报倍数为情景假设。按单笔投资计算毛回报，不扣管理费与业绩报酬，未与估值或条款模型联动。"
              : "Starting probabilities come from scores or defaults and have not been tested against historical outcomes. Explore how changing them affects this deal’s gross return before fees and carry. The valuation and waterfall models are separate."}</div>
            <div>{zh ? "每阶段将市场、产品、团队、融资四项概率相乘，假设阶段内各项条件独立。若共用同一风险来源，可能重复计入。保存后，简报会列出情景及依据。"
              : "Each stage multiplies four conditionally independent factors. Shared risks may be double-counted. Save to include this scenario in the memo."}</div>
            {dirty && <div>{zh ? "编辑前 → 当前试算" : "Before edit → draft"} · {multiple(dealData.tree.pwMoi)} → {multiple(tree.pwMoi)}</div>}
            {tree.pwMoi < 1 && <strong style={{color: "var(--reject-fg)"}}>{zh
              ? "此情景下概率加权毛回报低于本金。请复核假设与退出倍数，再讨论是否推进。"
              : "Expected gross proceeds are below cost in this scenario. Review assumptions and exit multiples."}</strong>}
          </div>

          {/* Priority 2-3 Questions Summary */}
          <section className="panel" style={{ padding: 14, borderLeft: "3px solid var(--accent-cobalt, #2B4C9B)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>
                {zh ? "优先核查的假设 · 按期望倍数变动幅度排序" : "Which assumptions matter most?"}
              </strong>
              <span className={`pill ${tree.passesHurdle ? "pill-proceed" : "pill-reject"} tabular`} style={{ fontSize: 11 }}>
                {zh ? "概率加权毛回报" : "Probability-weighted gross multiple"} {multiple(tree.pwMoi)} · {hurdleText(tree, zh)}
              </span>
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              {!candidates.length && <span>{zh ? "当前区间内各项假设对期望倍数均无影响。" : "No one-way sensitivity within these ranges."}</span>}
              {candidates.map((v, idx) => {
                const k = `${v.stage}-${v.dimension}`;
                const added = Boolean(addedDrlKeys[k]);
                return (
                  <div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: 12, background: "var(--surface-sunken, #f8f9fb)", padding: "7px 10px", borderRadius: 6 }}>
                    <div>
                      <strong>#{idx + 1} {zh ? v.labelZh : v.labelEn}</strong>{" "}
                      <span className="company-sub" style={{ marginLeft: 8 }}>
                        {zh ? `变动幅度 ${multiple(v.voiSwing)}` : `Change in return ${multiple(v.voiSwing)}`}
                        {v.evpi > 0 ? (zh ? ` · 信息价值上限 ${multiple(v.evpi)}` : ` · EVPI cap ${multiple(v.evpi)}`) : ""}
                      </span>
                      <div className="company-sub" style={{ fontSize: 11, marginTop: 2 }}>
                        {zh ? v.recommendedDdZh : v.recommendedDdEn}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={added ? "btn-ghost" : "btn-secondary"}
                      disabled={added || dirty}
                      title={zh ? "加入尽调资料清单" : "Add to the due diligence request list (DRL)"}
                      style={{ fontSize: 11, padding: "4px 8px", whiteSpace: "nowrap" }}
                      onClick={() =>
                        void pushToDrl(
                          k,
                          v.dimension,
                          zh ? `核实「${v.labelZh}」关键假设` : `Check the assumption for ${v.labelEn}`,
                          zh ? `${v.recommendedDdZh}（单因子毛期望倍数波动 ${multiple(v.voiSwing)}）` : `${v.recommendedDdEn} (change in expected gross multiple ${multiple(v.voiSwing)})`,
                        )
                      }
                    >
                      {added ? <><Check size={12} /> {zh ? "已入补件清单" : "In DRL"}</> : <><Plus size={12} /> {dirty ? (zh ? "先保存假设" : "Save inputs first") : (zh ? "加入补件清单" : "Add to DRL")}</>}
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="company-sub" style={{ fontSize: 11, margin: "8px 0 0" }}>
              {zh ? tree.methodologyNoteZh : tree.methodologyNoteEn.replace(/\brealized\b/g, "realised")}
            </p>
          </section>

          <div className="brief-layout">
            {/* Left: 3-Stage x 4-Dim Multiplicative Probability Matrix */}
            <section className="panel">
              <div className="panel-head">
                <h2>{zh ? "三阶段条件概率树" : "3-Stage Conditional Probability Tree"}</h2>
                <label style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {zh ? "PW-MOI 门槛:" : "Hurdle:"}
                  <NumericInput
                    {...numericProps("hurdlePwMoi")}
                    label={zh ? "毛回报门槛" : "Hurdle multiple"}
                    min={0.5} value={dealDraft.tree.hurdlePwMoi}
                    onChange={(hurdlePwMoi) => setDealDraft({ ...dealDraft, tree: { ...dealDraft.tree, hurdlePwMoi } })}
                  />
                  x
                </label>
              </div>

              <div style={{ display: "grid", gap: 14 }}>
                {STAGES.map((st) => (
                  <div key={st.key} style={{ border: "1px solid var(--border-rule)", borderRadius: 8, padding: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                      <strong style={{ fontSize: 13 }}>{zh ? st.zh : st.en}</strong>
                      <span className="pill pill-neutral tabular" style={{ fontSize: 11 }}>
                        {zh ? "本关" : "Stage"} {percent(tree.stageProbabilities[st.key])} · {zh ? "累计" : "Cumulative"} {percent(tree.cumulativeProbabilities[st.key])}
                      </span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 10 }}>
                      {DIMS.map((d) => {
                        const node = dealDraft.tree.stages[st.key][d.key];
                        return (
                          <div key={d.key} style={{ background: "var(--surface-sunken, #f8f9fb)", padding: 8, borderRadius: 6 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                              <span>{zh ? d.zh : d.en}</span>
                              <strong className="tabular">{percent(node.probability)}</strong>
                            </div>
                            <input
                              type="range"
                              aria-label={zh ? st.zh + d.zh : st.en + d.en}
                              min={0}
                              max={1}
                              step={0.01}
                              value={node.probability}
                              onChange={(e) => updateNode(st.key, d.key, "probability", Number(e.target.value))}
                              style={{ width: "100%", marginTop: 4 }}
                            />
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "var(--ink-secondary)" }}>
                              <span>{zh ? "范围 ± 百分点" : "Range ± pp"}</span>
                              <NumericInput
                                {...numericProps(`${st.key}.${d.key}`)}
                                label={zh ? st.zh + d.zh + "区间（百分点）" : st.en + d.en + " range (pp)"}
                                min={0} max={45}
                                value={Number((node.uncertainty * 100).toFixed(4))}
                                onChange={val => updateNode(st.key, d.key, "uncertainty", val / 100)}
                              />
                            </div>
                            <input type="text" maxLength={500} style={{ width: "100%", marginTop: 6, fontSize: 12 }}
                              aria-label={zh ? st.zh + d.zh + "假设依据" : st.en + d.en + " rationale"}
                              value={node.rationale ?? ""}
                              placeholder={zh ? "假设依据或待验证条件" : "Rationale or test"}
                              onChange={e => updateNode(st.key, d.key, "rationale", e.target.value)} />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Right: 6 Terminal Outcomes + Full Sensitivity Table (collapsible) */}
            <div className="brief-col">
              <section className="panel">
                <div className="panel-head">
                  <h2>{zh ? "六种结果与毛回报" : "Six outcomes and gross returns"}</h2>
                </div>
                <div style={{ display: "grid", gap: 8, marginBottom: 14, fontSize: 12 }}>
                  {(["leaderShareOfMassMarket", "alsoRanShareOfChasmOnly"] as const).map(key => {
                    const label = key === "leaderShareOfMassMarket"
                      ? (zh ? "规模化后成为龙头的占比" : "Leader share after scaling")
                      : (zh ? "跨越鸿沟但未规模化时的跟跑者占比" : "Also-ran share if scaling fails");
                    return <label key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      {label}
                      <span style={{ whiteSpace: "nowrap" }}>
                        <NumericInput {...numericProps(key)} label={label} min={0} max={100} value={Number((dealDraft.tree[key] * 100).toFixed(4))}
                          onChange={val => setDealDraft({ ...dealDraft, tree: { ...dealDraft.tree, [key]: val / 100 } })} /> %
                      </span>
                    </label>;
                  })}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto auto auto", alignItems: "center", gap: "10px 8px", fontSize: 12 }}>
                  <strong>{zh ? "退出结果" : "Outcome"}</strong>
                  <strong>{zh ? "概率" : "Probability"}</strong>
                  <strong>{zh ? "毛倍数 ×" : "Gross ×"}</strong>
                  <strong>{zh ? "加权贡献" : "Weighted"}</strong>
                  {tree.outcomes.map((o) => {
                    const label = zh ? o.labelZh : o.labelEn;
                    const key = multipleKeys[o.key];
                    return (
                      <div key={o.key} style={{ display: "contents" }}>
                        <div>
                          {label}
                          <div style={{ height: 5, background: "#E8EBF0", borderRadius: 99, overflow: "hidden", marginTop: 5 }}>
                            <div style={{ width: `${o.probability * 100}%`, height: "100%", background: "var(--accent-cobalt, #2B4C9B)" }} />
                          </div>
                        </div>
                        <span className="tabular" style={{ textAlign: "right" }}>{percent(o.probability)}</span>
                        <NumericInput {...numericProps(key)} label={label + (zh ? "毛倍数" : " gross multiple")} min={0} value={o.multiple}
                          onChange={n => setDealDraft({ ...dealDraft, tree: { ...dealDraft.tree,
                            outcomeMultiples: { ...dealDraft.tree.outcomeMultiples, [key]: n },
                          } })} />
                        <span className="tabular" style={{ textAlign: "right" }}>{multiple(o.weightedContribution)}</span>
                      </div>
                    );
                  })}
                  <strong>{zh ? "合计" : "Total"}</strong>
                  <strong style={{ textAlign: "right" }}>{percent(Number(tree.outcomes.reduce((sum, o) => sum + o.probability, 0).toFixed(10)))}</strong>
                  <span />
                  <strong style={{ textAlign: "right" }}>{multiple(tree.pwMoi)}</strong>
                </div>
                <p className="company-sub">{zh ? "加权贡献 = 概率 × 该结果的毛倍数。合计按未舍入值计算。" : "Each contribution is probability × gross multiple. Totals use unrounded values."}</p>
              </section>

              <details className="panel" style={{ padding: 14 }}>
                <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>
                  {zh ? "展开全部 12 维单因子敏感性明细（PW-MOI 波动）" : "Expand all 12 one-way sensitivity factors"}
                </summary>
                <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                  {tree.voiRanking.map((v, idx) => (
                    <div key={`${v.stage}-${v.dimension}`} style={{ border: "1px solid var(--border-rule)", borderRadius: 6, padding: "7px 10px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                        <strong>#{idx + 1} {zh ? v.labelZh : v.labelEn}</strong>{" "}
                        <span className="pill pill-neutral tabular" style={{ fontSize: 11 }}>
                          {multiple(v.pwMoiLow)} – {multiple(v.pwMoiHigh)} (Δ{multiple(v.voiSwing)})
                        </span>
                      </div>
                      <div style={{ height: 5, background: "#E8EBF0", borderRadius: 99, marginTop: 6 }}>
                        <div style={{ width: `${Math.round((v.voiSwing / maxSwing) * 100)}%`, height: "100%", background: "#A8670E", borderRadius: 99 }} />
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          </div>
        </>
      ) : null}

      {/* ==================== SUB-TAB 2: NEUTRAL IC REVIEW PROMPTS & COLLAPSIBLE ZEUS FRONT PAGE ==================== */}
      {subTab === "bias" ? (
        <div style={{ display: "grid", gap: 16 }}>
          {/* Triggered IC Review Prompts First */}
          <section className="panel">
            <div className="panel-head">
              <h2>{zh ? "上会前待回应问题" : "Pre-IC Review Questions"}</h2>
              <span className={`pill ${biases.icGateStatus === "ready" ? "pill-proceed" : biases.icGateStatus === "blocked_bias" ? "pill-reject" : "pill-watch"}`} style={{ fontSize: 11 }}>
                {biases.icGateStatus === "ready"
                  ? zh ? "核查项已回应" : "Clear"
                  : biases.icGateStatus === "blocked_bias"
                    ? zh ? `${biases.openHighCount} 项关键问题待回应` : `${biases.openHighCount} Key Questions Open`
                    : zh ? "建议 IC 补充说明" : "Review Suggested"}
              </span>
            </div>

            <div style={{ display: "grid", gap: 10 }}>
              {biases.flags
                .filter((f) => f.triggered)
                .map((f) => {
                  const draftRes = dealDraft.biasResolutions[f.key] ?? f.resolution;
                  return (
                    <div
                      key={f.key}
                      style={{
                        border: `1px solid ${draftRes.status === "open" ? (f.severity === "high" ? "var(--reject-fg, #B4322F)" : "#A8670E") : "var(--border-rule)"}`,
                        borderRadius: 8,
                        padding: 10,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <AlertTriangle size={14} color={f.severity === "high" ? "#B4322F" : "#A8670E"} />
                          {zh ? f.nameZh : f.nameEn}
                        </strong>
                        <select
                          value={draftRes.status}
                          onChange={(e) => updateBiasResolution(f.key, e.target.value as "open" | "mitigated" | "accepted")}
                          style={{ fontSize: 11, padding: "2px 6px", borderRadius: 4, border: "1px solid var(--border-rule)", background: "#fff" }}
                        >
                          <option value="open">{zh ? "待回应" : "Open"}</option>
                          <option value="mitigated">{zh ? "已核实回应" : "Addressed"}</option>
                          <option value="accepted">{zh ? "知情接受" : "Accepted"}</option>
                        </select>
                      </div>
                      <p style={{ fontSize: 12, margin: "6px 0 4px", color: "var(--ink-primary)" }}>{zh ? f.reasonZh : f.reasonEn}</p>
                      <div className="company-sub" style={{ fontSize: 11, marginBottom: 6 }}>
                        {zh ? `核查提问：${f.guardrailPromptZh}` : `Prompt: ${f.guardrailPromptEn}`}
                      </div>
                      <input
                        value={draftRes.note}
                        onChange={(e) => updateBiasResolution(f.key, draftRes.status, e.target.value)}
                        placeholder={zh ? "写下 IC 讨论回应或一手反证…" : "Record IC response or primary evidence…"}
                        style={{ width: "100%", padding: "5px 8px", fontSize: 12, border: "1px solid var(--border-rule)", borderRadius: 4 }}
                      />
                    </div>
                  );
                })}
              {triggeredBiases.length === 0 ? (
                <p className="muted-copy" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <CheckCircle2 size={14} color="#1F7A5A" />
                  {zh ? "当前无触发的异常核查项。" : "No pre-IC flags triggered."}
                </p>
              ) : null}
            </div>
          </section>

          {/* Collapsible Zeus Front Page (Expand when preparing IC Memo) */}
          <details className="panel" style={{ padding: 14 }}>
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>
              {zh
                ? `展开 IC 研报首页四问（变化 / 反共识 / 催化剂 / 价值陷阱）· 当前完整度 ${biases.zeusCompletenessPct}%`
                : `Expand IC Memo Front-Page Thesis (Zeus 4 Questions) · ${biases.zeusCompletenessPct}% Complete`}
            </summary>

            <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                <strong>{zh ? "1. 近期发生了什么结构性变化？" : "1. What has changed?"}</strong>
                <textarea
                  rows={2}
                  value={dealDraft.zeusFrontPage.whatChanged}
                  onChange={(e) =>
                    setDealDraft({
                      ...dealDraft,
                      zeusFrontPage: { ...dealDraft.zeusFrontPage, whatChanged: e.target.value },
                    })
                  }
                  style={{ padding: 8, border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>

              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                <strong>{zh ? "2. 独立投资理由与反共识判断" : "2. Independent Thesis / Variant Perception"}</strong>
                <textarea
                  rows={2}
                  value={dealDraft.zeusFrontPage.variantPerception}
                  onChange={(e) =>
                    setDealDraft({
                      ...dealDraft,
                      zeusFrontPage: { ...dealDraft.zeusFrontPage, variantPerception: e.target.value },
                    })
                  }
                  style={{ padding: 8, border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>

              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                <strong>{zh ? "3. 市场或创始人忽略了什么？" : "3. What is the market/founder missing?"}</strong>
                <textarea
                  rows={2}
                  value={dealDraft.zeusFrontPage.marketMissing}
                  onChange={(e) =>
                    setDealDraft({
                      ...dealDraft,
                      zeusFrontPage: { ...dealDraft.zeusFrontPage, marketMissing: e.target.value },
                    })
                  }
                  style={{ padding: 8, border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>

              <div style={{ display: "grid", gap: 6 }}>
                <strong style={{ fontSize: 12 }}>{zh ? "4. 未来 6–12 个月明确催化剂" : "4. Key Catalysts (6–12m)"}</strong>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={newCatEvent}
                    onChange={(e) => setNewCatEvent(e.target.value)}
                    placeholder={zh ? "输入可观测催化事件…" : "Observable catalyst event…"}
                    style={{ flex: 1, padding: "6px 8px", fontSize: 12, border: "1px solid var(--border-rule)", borderRadius: 6 }}
                  />
                  <input
                    value={newCatHorizon}
                    onChange={(e) => setNewCatHorizon(e.target.value)}
                    style={{ width: 76, padding: "6px 8px", fontSize: 12, border: "1px solid var(--border-rule)", borderRadius: 6 }}
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      if (!newCatEvent.trim()) return;
                      setDealDraft({
                        ...dealDraft,
                        zeusFrontPage: {
                          ...dealDraft.zeusFrontPage,
                          catalysts: [...dealDraft.zeusFrontPage.catalysts, { event: newCatEvent.trim(), horizon: newCatHorizon.trim() || "6-12m", impact: "high" }],
                        },
                      });
                      setNewCatEvent("");
                    }}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                {dealDraft.zeusFrontPage.catalysts.map((c, idx) => (
                  <div key={idx} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, background: "var(--surface-sunken, #f8f9fb)", padding: "6px 8px", borderRadius: 6 }}>
                    <span>{c.event} <span className="company-sub">({c.horizon})</span></span>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() =>
                        setDealDraft({
                          ...dealDraft,
                          zeusFrontPage: {
                            ...dealDraft.zeusFrontPage,
                            catalysts: dealDraft.zeusFrontPage.catalysts.filter((_, i) => i !== idx),
                          },
                        })
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>

              <div style={{ borderTop: "1px solid var(--border-rule)", paddingTop: 10, display: "grid", gap: 6 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={dealDraft.zeusFrontPage.isCheapLooking}
                    onChange={(e) =>
                      setDealDraft({
                        ...dealDraft,
                        zeusFrontPage: { ...dealDraft.zeusFrontPage, isCheapLooking: e.target.checked },
                      })
                    }
                  />
                  <strong>{zh ? "估值看似偏低（补充价值陷阱排除说明）" : "Looks cheap vs peers (Value Trap check)"}</strong>
                </label>
                {dealDraft.zeusFrontPage.isCheapLooking ? (
                  <textarea
                    rows={2}
                    value={dealDraft.zeusFrontPage.valueTrapDefense}
                    onChange={(e) =>
                      setDealDraft({
                        ...dealDraft,
                        zeusFrontPage: { ...dealDraft.zeusFrontPage, valueTrapDefense: e.target.value },
                      })
                    }
                    style={{ padding: 8, border: "1px solid var(--border-rule)", borderRadius: 6 }}
                  />
                ) : null}
              </div>

              <div style={{ borderTop: "1px solid var(--border-rule)", paddingTop: 10, display: "grid", gap: 6 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={dealDraft.isFollowOn}
                    onChange={(e) => setDealDraft({ ...dealDraft, isFollowOn: e.target.checked, cleanSheetTestPassed: null })}
                  />
                  <strong>{zh ? "本轮为已有持仓跟投（启用白纸重新决策检查）" : "Follow-on investment (Enable Clean-Sheet Check)"}</strong>
                </label>
                {dealDraft.isFollowOn ? (
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, paddingLeft: 20 }}>
                    <input
                      type="checkbox"
                      checked={dealDraft.cleanSheetTestPassed === true}
                      onChange={(e) => setDealDraft({ ...dealDraft, cleanSheetTestPassed: e.target.checked })}
                    />
                    <span>{zh ? "已通过白纸测试：若今天空仓且按新条款，仍愿意独立投出这笔钱" : "Passed Clean-Sheet Test: would invest fresh capital today at current terms"}</span>
                  </label>
                ) : null}
              </div>
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );
}
