import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, RotateCcw, Plus, Save, Trash2 } from "lucide-react";
import { evaluateDecisionTree } from "../../../gateway/src/modules/vc-screening/decision-portfolio-engine";
import {
  vcApi,
  type CognitiveBiasKeyDto,
  type DealDecisionModelInputDto,
  type DealDecisionPayloadDto,
  type DdLine,
  type DecisionDimensionKeyDto,
  type DecisionStageKeyDto,
} from "../api";
import type { Locale } from "../i18n";

interface DecisionPortfolioPanelProps {
  dealId: string;
  locale: Locale;
}

type SubTab = "tree" | "bias";

const STAGES: Array<{ key: DecisionStageKeyDto; zh: string; en: string }> = [
  { key: "earlyStage", zh: "早期验证", en: "Early Stage" },
  { key: "crossChasm", zh: "跨越鸿沟", en: "Crossing the Chasm" },
  { key: "massMarket", zh: "大众规模化", en: "Mass-Market Scale" },
];

const DIMS: Array<{ key: DecisionDimensionKeyDto; zh: string; en: string; ddLine: DdLine }> = [
  { key: "market", zh: "市场", en: "Market", ddLine: "commercial" },
  { key: "product", zh: "产品", en: "Product", ddLine: "technology" },
  { key: "team", zh: "团队", en: "Team", ddLine: "hr" },
  { key: "financial", zh: "财务/融资", en: "Financial", ddLine: "financial" },
];

export function DecisionPortfolioPanel({ dealId, locale }: DecisionPortfolioPanelProps) {
  const zh = locale === "zh";
  const [subTab, setSubTab] = useState<SubTab>("tree");
  const [dealData, setDealData] = useState<DealDecisionPayloadDto | null>(null);
  const [dealDraft, setDealDraft] = useState<DealDecisionModelInputDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [addedDrlKeys, setAddedDrlKeys] = useState<Record<string, boolean>>({});
  const [newCatEvent, setNewCatEvent] = useState("");
  const [newCatHorizon, setNewCatHorizon] = useState("6-12m");

  const [stage,setStage]=useState<DecisionStageKeyDto>("earlyStage");
  const [showAll,setShowAll]=useState(false);
  const [error,setError]=useState("");
  const [adding,setAdding]=useState<string|null>(null);
  const explain=(e:unknown)=>e instanceof Error ? e.message : String(e);

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const d=await vcApi.decisionAnalysis(dealId);
      setDealData(d);
      setDealDraft(d.input);
    } catch(e){setError(explain(e))}
  }, [dealId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveDeal = async (override?: DealDecisionModelInputDto) => {
    const payload = override ?? dealDraft;
    if (!payload) return;
    setSaving(true);
    setError("");
    setToast(null);
    try {
      const updated = await vcApi.saveDecisionAnalysis(dealId, payload);
      setDealData(updated);
      setDealDraft(updated.input);
      setToast(zh ? "已保存概率树与 IC 复核记录" : "Saved decision tree & IC review");
    } catch(e){setError(explain(e))} finally {
      setSaving(false);
    }
  };

  const pushToDrl = async (key: string, dim: DecisionDimensionKeyDto, title: string, purpose: string) => {
    const ddLine = DIMS.find((d) => d.key === dim)?.ddLine ?? "commercial";
    if (adding) return;
    setAdding(key);
    setError("");
    try {
    await vcApi.ddAddRequest(dealId, { line: ddLine, priority: "P0", title, purpose });
    setAddedDrlKeys((prev) => ({ ...prev, [key]: true }));
    setToast(zh?"已加入补件清单":"Added to requests");
    } catch(e){setError(explain(e))} finally {setAdding(null)}
  };

  if (!dealData || !dealDraft) {
    if(error)return <div role="alert" className="path-error">{error} <button type="button" className="btn-secondary" onClick={()=>void loadAll()}>{zh?"重试":"Retry"}</button></div>;
    return (
      <section className="panel" style={{ padding: 24 }}>
        <p className="muted-copy">{zh ? "正在加载概率决策树与 IC 复核检查…" : "Loading decision tree & IC review…"}</p>
      </section>
    );
  }

  const { biases }=dealData;
  const treeChanged=JSON.stringify(dealDraft.tree)!==JSON.stringify(dealData.input.tree);
  const dirty=treeChanged || JSON.stringify(dealDraft)!==JSON.stringify(dealData.input);
  const tree=treeChanged?evaluateDecisionTree(dealDraft.tree):dealData.tree;
  const pct=(x:number)=>x>0 && x<.0001?"<0.01%":Number((100*x).toFixed(2))+"%";
  const moi=(x:number)=>x.toFixed(2)+"×";
  const stageName=(id:DecisionStageKeyDto)=>{
    const info=STAGES.find(it=>it.key===id)!;
    return zh?info.zh:info.en;
  };
  const maxSwing = Math.max(0.00001, ...tree.voiRanking.map((v) => v.voiSwing));
  const triggeredBiases = biases.flags.filter((f) => f.triggered);

  const updateNode = (
    stage: DecisionStageKeyDto,
    dim: DecisionDimensionKeyDto,
    field: "probability" | "uncertainty",
    val: number,
  ) => {
    setToast(null);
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
    setToast(null);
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
    <div className="finance-paper path-sheet" data-dirty={dirty}>
      <header className="finance-head">
        <h2>{zh?"概率树与决策偏差":"Probability tree & bias check"}</h2>
        <div className="path-tools">
          <button type="button" aria-pressed={subTab==="tree"} onClick={()=>setSubTab("tree")}>{zh?"概率推演":"Model"}</button>
          <button type="button" aria-pressed={subTab==="bias"} onClick={()=>setSubTab("bias")}>{zh?"IC 复核":"IC review"} · {triggeredBiases.length}</button>
          <button type="button" className="btn-primary path-save" disabled={saving} onClick={()=>void saveDeal()}>
            <Save size={14}/>{saving?(zh?"保存中…":"Saving…"):(zh?"保存并重算":"Save & recalculate")}
          </button>
        </div>
      </header>
      {error && <p className="path-error" role="alert">{error}</p>}
      {toast && (!dirty || toast.includes("补件") || toast.includes("requests")) && <p className="path-toast" role="status">{toast}</p>}
      {subTab==="tree" && <>
        <div className="path-pair">
          <section className="path-model">
            <div className="path-label">
              <h3>{zh?"各阶段通过率":"Chance of passing each stage"}</h3>
              <span aria-live="polite">{dirty?(zh?"试算中，尚未保存":"Unsaved scenario"):dealData.persisted?(zh?"已保存的情景":"Saved scenario"):(zh?"默认假设":"Default assumptions")}</span>
            </div>
            <div className="path-nodes" role="group" aria-label={zh?"选择阶段调整假设":"Select a stage to edit"}>
              {STAGES.map((st,i)=>{
                const a=tree.cumulativeProbabilities[st.key];
                const p=tree.stageProbabilities[st.key];
                return <button key={st.key} type="button" aria-pressed={stage===st.key} onClick={()=>setStage(st.key)}>
                  <span>{zh?st.zh:st.en}</span>
                  <strong>{pct(p)}</strong>
                  <svg viewBox="0 0 180 52" preserveAspectRatio="none" aria-hidden="true">
                    <path d={i===2?"M0 9 H128 L166 9":"M0 9 H180"} fill="none" stroke="#7296e9" strokeWidth="1.5"/>
                    <path d="M16 9 C 68 9, 54 42, 110 42 H157" fill="none" stroke="#9aa9c0" strokeWidth="1.3" strokeDasharray="3 3"/>
                    <path d="M152 38 L158 42 L152 46" stroke="#9aa9c0" fill="none" strokeWidth="1.5"/>
                    <path d={i===2?"M161 5 L167 9 L161 13":"M142 5 L148 9 L142 13"} fill="none" stroke="#7296e9" strokeWidth="1.6"/>
                  </svg>
                  <i aria-hidden="true"/>
                  <small>{zh?"累计通过 ":"Cumulative "}<b>{pct(a)}</b></small>
                </button>
              })}
            </div>
            <div className="path-adjust">
              <h4>{stageName(stage)}<span>{zh?"调整假设":"Edit assumptions"}</span></h4>
              <div className="path-line path-labels"><span>{zh?"因素":"Factor"}</span><span>{zh?"通过概率":"Pass rate"}</span><span>{zh?"浮动范围":"Range"}</span></div>
              {DIMS.map(d=>{
                const node=dealDraft.tree.stages[stage][d.key];
                const label=zh?d.zh:d.en;
                return <div className="path-line" key={stage+d.key}>
                  <span>{label}</span>
                  <label>
                    <input disabled={saving} type="range" min={0.1} max={0.98} step={0.01} aria-label={stageName(stage)+" "+label}
                      value={node.probability} aria-valuetext={pct(node.probability)}
                      style={{"--fraction":((node.probability-.10)/.88*100)+"%"} as React.CSSProperties}
                      onChange={e=>updateNode(stage,d.key,"probability",Number(e.target.value))}/>
                    <output>{Math.round(node.probability*100)}%</output>
                  </label>
                  <label className="path-num">±<input disabled={saving} type="number" min={2} max={40} step={1}
                    aria-label={label+(zh?" 浮动范围（百分点）":" range in percentage points")}
                    value={Number((node.uncertainty*100).toFixed(2))}
                    onChange={e=>updateNode(stage,d.key,"uncertainty",Number(e.target.value)/100)}
                    onBlur={e=>updateNode(stage,d.key,"uncertainty",Math.min(.40,Math.max(.02,Number(e.target.value)/100)))}/>%</label>
                </div>
              })}
              <div className="path-label path-foot">
                <span>{zh?"四项按独立事件相乘。调整滑杆可即时试算。":"Each stage multiplies the four independent rates. Move a slider to preview."}</span>
                <button type="button" className="path-text" disabled={saving || !treeChanged} onClick={()=>{setDealDraft({...dealDraft,tree:dealData.input.tree});setToast(null)}}><RotateCcw size={13}/>{zh?"还原假设":"Reset assumptions"}</button>
              </div>
            </div>
          </section>
          <aside className="path-outcomes">
            <h3>{zh?"概率加权回报":"Probability-weighted return"}</h3>
            <div className="path-result">
              <strong aria-live="polite">{moi(tree.pwMoi)}</strong>
              <label>{zh?"门槛":"Hurdle"} <input disabled={saving} type="number" step={0.5} min={1} max={25} value={dealDraft.tree.hurdlePwMoi}
                onChange={e=>setDealDraft({...dealDraft,tree:{...dealDraft.tree,hurdlePwMoi:Number(e.target.value)}})}
                onBlur={e=>setDealDraft({...dealDraft,tree:{...dealDraft.tree,hurdlePwMoi:Math.min(25,Math.max(1,Number(e.target.value)||5))}})}/>×</label>
            </div>
            <p>{tree.passesHurdle?(zh?"达到回报门槛。":"Meets the hurdle. "):(zh?"低于回报门槛。":"Below the hurdle. ")}{zh?"按单笔投资毛回报计算，未扣管理费和业绩报酬。":"Gross of fees and carried interest."}</p>
            <table className="path-table">
              <thead><tr><th>{zh?"退出情景":"Outcome"}</th><th>{zh?"概率":"Chance"}</th><th>{zh?"倍数":"MOIC"}</th><th>{zh?"贡献":"Weighted"}</th></tr></thead>
              <tbody>{tree.outcomes.map(o=><tr key={o.key}>
                <th>{zh?o.labelZh.split(" (")[0]:o.labelEn}</th>
                <td>{pct(o.probability)}</td><td>{o.multiple}×</td>
                <td>{o.weightedContribution===0&&o.multiple>0?"<0.001×":o.weightedContribution.toFixed(3)+"×"}</td>
              </tr>)}</tbody>
            </table>
            <details className="path-details"><summary>{zh?"计算方法与假设":"How this is calculated"}<ChevronDown size={15}/></summary>
              <p>{zh?"每种情景的贡献 = 发生概率 × 退出倍数。模型将六种情景的贡献相加得到毛回报倍数。":"Multiply each probability by its exit multiple, then sum the six contributions."}</p>
              <p>{zh?tree.methodologyNoteZh:tree.methodologyNoteEn}</p>
            </details>
          </aside>
        </div>
        <section className="path-research">
          <div className="path-label">
            <h3>{zh?"哪些假设最影响回报？":"Which assumptions move the return?"}</h3>
            <button type="button" className="path-text" aria-expanded={showAll} onClick={()=>setShowAll(!showAll)}>
              {showAll?(zh?"只看前三项":"Top three"):(zh?"全部 12 项":"All 12 factors")}<ChevronDown size={14}/>
            </button>
          </div>
          <p>{zh?"每次只改变一个因素，按回报倍数的高低差排序。":"Each row varies one factor. Larger changes in return appear first."}</p>
          {tree.voiRanking.slice(0,showAll?undefined:3).map(v=>{
            const k=v.stage+"-"+v.dimension;
            const title=stageName(v.stage)+" · "+(zh?v.labelZh:v.labelEn).split(" · ").pop();
            const task=zh?v.recommendedDdZh:v.recommendedDdEn;
            return <div key={k} className="path-factor">
              <div><b>{title}</b><p>{task}</p></div>
              <div>
                <b>{moi(v.pwMoiLow)} – {moi(v.pwMoiHigh)}</b>
                <div className="path-ruler"><span style={{width:(v.voiSwing/maxSwing*100)+"%"}}/></div>
                {v.evpi>0&&<small>{zh?"完美信息价值上限 ":"EVPI cap "}{v.evpi.toFixed(3)}×</small>}
              </div>
              <button type="button" className="path-text" disabled={adding!==null||!!addedDrlKeys[k]}
                onClick={()=>void pushToDrl(k,v.dimension,zh?"核实「"+title+"」关键假设":"Verify "+title,task+(zh?"（回报倍数变动 ":" (PW-MOI swing ")+moi(v.voiSwing)+(zh?"）":")"))}>
                {addedDrlKeys[k]?<Check size={14}/>:<Plus size={14}/>}{addedDrlKeys[k]?(zh?"已加入":"Added"):adding===k?(zh?"加入中…":"Adding…"):(zh?"加入补件":"Add request")}
              </button>
            </div>
          })}
        </section>
      </>}
      {subTab==="bias" && <div className="path-review">
        <section>
          <div className="path-label"><h3>{zh?"上会前待回应的问题":"Open questions before IC"}</h3>
            <span>{biases.icGateStatus==="ready"?(zh?"已核查":"Reviewed"):biases.icGateStatus==="blocked_bias"?
              (zh?biases.openHighCount+" 项关键问题待回应":biases.openHighCount+" key questions open"):(zh?"建议补充说明":"Review suggested")}</span>
          </div>
          {dirty && <p>{zh?"保存后会更新复核状态。":"Save to refresh the review status."}</p>}
          {triggeredBiases.map(f=>{
            const res=dealDraft.biasResolutions[f.key]??f.resolution;
            const title=zh?f.nameZh:f.nameEn;
            return <div key={f.key} className="path-question">
              <div className="path-label">
                <h4>{title}</h4>
                <select aria-label={title} value={res.status} disabled={saving}
                  onChange={e=>updateBiasResolution(f.key,e.target.value as typeof res.status)}>
                  <option value="open">{zh?"待回应":"Open"}</option>
                  <option value="mitigated">{zh?"已核实回应":"Addressed"}</option>
                  <option value="accepted">{zh?"知情接受":"Accepted"}</option>
                </select>
              </div>
              <p>{zh?f.guardrailPromptZh:f.guardrailPromptEn}</p>
              <textarea rows={2} disabled={saving} value={res.note} aria-label={title+(zh?"回应":" response")}
                placeholder={zh?"记录讨论结论或一手反证":"Record the response or primary evidence"}
                onChange={e=>updateBiasResolution(f.key,res.status,e.target.value)}/>
            </div>
          })}
          {!triggeredBiases.length&&<p>{zh?"当前没有触发额外的核查项。":"No further review questions."}</p>}
        </section>
          {/* Collapsible Zeus Front Page (Expand when preparing IC Memo) */}
          <details className="path-thesis">
            <summary>
              {zh?"投资判断与催化剂":"Investment thesis & catalysts"} <span>{biases.zeusCompletenessPct}%</span><ChevronDown size={15}/>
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
                  <strong>{zh ? "估值看似偏低（补充 Value Trap 排除说明）" : "Looks cheap vs peers (Value Trap check)"}</strong>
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
                    onChange={(e) => setDealDraft({ ...dealDraft, isFollowOn: e.target.checked })}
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
      }
    </div>
  );
}
