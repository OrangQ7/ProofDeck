import { CheckCircle2, Cpu, KeyRound, Layers, Save, Sliders } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiRequestError, vcApi, type FundSettingsDto, type RubricVersionDto, type RuntimeConfigDto } from "../api";
import type { Locale } from "../i18n";
import { LoadFailure } from "./LoadFailure";
import { dimensionLabel } from "./DimensionRadar";
import { criterionLabel, evidenceNeedLabel } from "../text";

type SettingsTab = "runtime" | "mandate" | "rubric";

const OPENAI_MODEL = "gpt-6.2-sol";
const modelId = (config: RuntimeConfigDto) => config.provider === "openai" ? OPENAI_MODEL : config.model;
const csvList = (value: string) => value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);

export function FundSettingsPanel({ locale, onBack, onRuntime, modeRequest }: {
  modeRequest: {target:"local"|"ai"}|null;
  locale: Locale; onBack: () => void; onRuntime: (rt:RuntimeConfigDto)=>void;
}) {
  const zh=locale==="zh";
  const [applied,setApplied]=useState<RuntimeConfigDto|null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [tab, setTab] = useState<SettingsTab>("runtime");
  const [settings, setSettings] = useState<FundSettingsDto | null>(null);
  const [fund, setFund] = useState<FundSettingsDto["fund"] | null>(null);
  const [selectedRubricId, setSelectedRubricId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<RuntimeConfigDto | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const loadVersion=useRef(0);
  const load = useCallback(async (preferRubricId?: string) => {
    const request=++loadVersion.current;
    const [fs, rt] = await Promise.all([vcApi.fundSettings(), vcApi.runtimeConfig()]);
    if (request !== loadVersion.current) return;
    setSettings(fs);
    setFund(fs.fund);
    setRuntime(rt);
    setApplied(rt);
    onRuntime(rt);
    setSelectedRubricId(
      preferRubricId ??
        fs.rubrics.find((r) => r.stage === "Seed" && r.status === "published")?.id ??
        fs.rubrics[0]?.id ??
        null
    );
  }, [onRuntime]);

  useEffect(() => {
    void load().catch(setLoadError);
  }, [load]);

  const selectProvider = useCallback((provider: RuntimeConfigDto["provider"]) => {
    if (!applied) return;
    setMsg(null);
    setApiKeyInput("");
    setRuntime(provider===applied.provider ? applied : {
      provider, hasApiKey:false, pdfVisionMode:"off",
      baseUrl: provider==="openai" ? "https://api.openai.com/v1" : provider==="anthropic" ? "https://api.anthropic.com" : "",
      model: provider==="openai" ? OPENAI_MODEL : provider==="anthropic" ? "claude-sonnet-4-6" : "local-evidence-constrained-v1",
    });
  },[applied]);
  const lastRequest=useRef<typeof modeRequest>(null);
  useEffect(()=>{
    if (!applied || !runtime || !modeRequest || modeRequest===lastRequest.current || busy) return;
    lastRequest.current=modeRequest;
    setTab("runtime");
    const cloud=runtime.provider!=="local";
    if ((modeRequest.target==="ai")!==cloud) {
      selectProvider(cloud?"local":applied.provider==="local"?"openai":applied.provider);
    }
    window.scrollTo({top:0});
  },[applied,runtime,modeRequest,busy,selectProvider]);

  const target = runtime?.baseUrl?.trim() || (runtime?.provider==="openai" ? "https://api.openai.com/v1" : "https://api.anthropic.com");
  const reuseKey = Boolean(applied?.hasApiKey && runtime?.provider===applied.provider && target===applied.baseUrl);
  const dirty = !!apiKeyInput.trim() || JSON.stringify(runtime)!==JSON.stringify(applied);
  const needsKey = runtime?.provider!=="local" && !reuseKey && !apiKeyInput.trim();

  const saveRuntime = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!runtime || busy || needsKey) return;
    if (runtime.provider==="local" && applied?.hasApiKey && !window.confirm(zh
      ? "切换到离线模式将清除已保存的 API Key。下次开启 AI 需重新填写。确认切换吗？"
      : "Going offline removes the saved API key. You will need it to use AI again. Switch now?")) return;
    if (runtime.provider !== "local" && runtime.pdfVisionMode !== "off") {
      const target = runtime.baseUrl?.trim() || runtime.provider;
      const ok = window.confirm(
        locale === "zh"
          ? `隐私确认：开启云端 PDF 识图（${runtime.pdfVisionMode}）后，后续上传的 PDF 图表/扫描页会发往外部模型服务「${target}」。确认保存此配置吗？`
          : `Privacy confirmation: Enabling cloud PDF vision (${runtime.pdfVisionMode}) will send future PDF chart/scanned pages to "${target}". Save this configuration?`
      );
      if (!ok) return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const saved = await vcApi.saveRuntimeConfig({
        provider: runtime.provider,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        baseUrl: runtime.baseUrl,
        model: modelId(runtime),
        pdfVisionMode: runtime.pdfVisionMode,
      });
      setApiKeyInput("");
      if (runtime.provider === "openai" && (saved.provider !== "openai" || saved.model !== OPENAI_MODEL)) {
        setMsg(locale === "zh"
          ? `服务端尚未确认启用 ${OPENAI_MODEL}，请检查本地服务版本。`
          : `The server has not confirmed ${OPENAI_MODEL}. Check the local server version.`);
        return;
      }
      setApplied(saved);
      setRuntime(saved);
      onRuntime(saved);
      setMsg(saved.provider === "local"
        ? (locale === "zh" ? "已切换到本地规则初筛。" : "Local screening enabled.")
        : (locale === "zh" ? "已保存模型设置。" : "Model settings saved."));
    } catch (err) {
      const code=err instanceof ApiRequestError?err.code:"";
      setMsg(code==="vc_runtime_api_key_required" ? (zh?"请为当前服务地址填写 API Key。":"Enter a key for this endpoint.") :
        code==="vc_screening_runtime_busy" ? (zh?"有初筛正在运行，请完成后再切换。":"Wait for screening to finish before switching.") :
        zh?"设置未保存，请检查服务地址和本地连接。":"Settings were not saved. Check the endpoint and local connection.");
    } finally {
      setBusy(false);
    }
  };

  const saveFund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fund) return;
    setBusy(true);
    setMsg(null);
    try {
      const next = await vcApi.updateFundSettings({
        thesis: fund.thesis,
        targetStages: fund.targetStages,
        targetSectors: fund.targetSectors,
        targetGeographies: fund.targetGeographies,
        checkSizeMin: fund.checkSizeMin,
        checkSizeMax: fund.checkSizeMax,
        defaultCheckSize: fund.defaultCheckSize,
        fundSize: fund.fundSize,
        hardExclusions: fund.hardExclusions,
      });
      setSettings(next);
      setFund(next.fund);
      setMsg(locale === "zh" ? "基金策略已保存。" : "Fund mandate saved.");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const selectedRubric: RubricVersionDto | null =
    settings?.rubrics.find((r) => r.id === selectedRubricId) ?? null;

  const updateCriterionWeight = (criterionId: string, weightPct: number) => {
    const weightBps = Math.max(0, Math.round(weightPct * 100));
    setSettings((cur) => {
      if (!cur || !selectedRubricId) return cur;
      return {
        ...cur,
        rubrics: cur.rubrics.map((r) => {
          if (r.id !== selectedRubricId) return r;
          const criteria = r.criteria.map((c) => (c.id === criterionId ? { ...c, weightBps } : c));
          return { ...r, criteria, totalWeightBps: criteria.reduce((s, c) => s + c.weightBps, 0) };
        }),
      };
    });
  };

  const cloneRubric = async () => {
    if (!selectedRubric) return;
    setBusy(true);
    setMsg(null);
    try {
      const draft = await vcApi.cloneRubric(selectedRubric.id, `Revise ${selectedRubric.stage} weights in web`);
      await load(draft.id);
      setMsg(locale === "zh" ? `已创建草稿 v${draft.version}，调整权重至 100% 后可发布。` : `Created draft v${draft.version}.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveAndPublishRubric = async (publish: boolean) => {
    if (!selectedRubric || selectedRubric.status !== "draft") return;
    setBusy(true);
    setMsg(null);
    try {
      const saved = await vcApi.updateRubric(selectedRubric.id, {
        name: selectedRubric.name,
        changeNote: selectedRubric.changeNote ?? "Web weight update",
        criteria: selectedRubric.criteria.map(({ id: _id, ...rest }) => rest),
        hardGates: selectedRubric.hardGates.map(({ id: _id, ...rest }) => rest),
      });
      const finalRubric = publish ? await vcApi.publishRubric(saved.id) : saved;
      await load(finalRubric.id);
      setMsg(publish ? (locale === "zh" ? `v${finalRubric.version} 已发布生效。` : `Published v${finalRubric.version}.`) : (locale === "zh" ? "草稿已保存。" : "Draft saved."));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <LoadFailure error={loadError} locale={locale} onBack={onBack} retry={() => {
    setLoadError(null);
    void load().catch(setLoadError);
  }} />;
  if (!settings || !fund || !runtime) {
    return <div className="empty-state">{locale === "zh" ? "正在加载设置…" : "Loading settings…"}</div>;
  }

  const publishedByStage = ["Pre-seed", "Seed", "Series A"]
    .map((st) => settings.rubrics.find((r) => r.stage === st && r.status === "published"))
    .filter(Boolean) as RubricVersionDto[];

  return (
    <div className="fund-page settings-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">{locale === "zh" ? "基金与模型设置" : "Fund & Model Settings"}</h1>
        </div>
        <button type="button" className="btn-secondary" onClick={onBack}>{zh?"返回项目库":"Back to Deals"}</button>
      </header>

      {msg ? <div className="status-toast" role="status">{msg}</div> : null}

      <nav className="ws-tabs" role="tablist">
        <button id="mode-tab" type="button" className={`ws-tab ${tab === "runtime" ? "is-active" : ""}`} onClick={() => setTab("runtime")}>
          <Cpu size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {locale === "zh" ? "模型与 PDF" : "Model & PDF"}
        </button>
        <button type="button" className={`ws-tab ${tab === "mandate" ? "is-active" : ""}`} onClick={() => setTab("mandate")}>
          <Sliders size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {locale === "zh" ? "基金策略" : "Mandate"}
        </button>
        <button type="button" className={`ws-tab ${tab === "rubric" ? "is-active" : ""}`} onClick={() => setTab("rubric")}>
          <Layers size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {locale === "zh" ? "评分模板" : "Rubrics"}
        </button>
      </nav>

      {/* TAB 1: MODEL & PDF VISION CONFIG */}
      {tab === "runtime" ? (
        <div className="config-layout">
        <form onSubmit={(e) => void saveRuntime(e)} className="panel screening-config">
          <div className="panel-head">
            <h2>{locale === "zh" ? "初筛模式" : "Screening mode"}</h2>
            {dirty ? <span className="pill pill-watch">{zh?"尚未保存":"Unsaved changes"}</span> : runtime.provider === "local" ? (
              <span className="pill pill-neutral">{locale === "zh" ? "本地规则" : "Local rules"}</span>
            ) : runtime.hasApiKey ? (
              <span className="pill pill-proceed">
                <CheckCircle2 size={12} />
                {locale === "zh" ? "已配置 Key" : "API Key set"}
              </span>
            ) : (
              <span className="pill pill-watch">{locale === "zh" ? "未配置 Key" : "No API Key"}</span>
            )}
          </div>

          <div className="form-grid" style={{ marginTop: 0 }}>
            <div className="form-field full">
              <label htmlFor="runtime-provider">{locale === "zh" ? "模型供应商" : "Provider"}</label>
              <select disabled={busy} id="runtime-provider"
                value={runtime.provider}
                onChange={(e) => {
                  selectProvider(e.target.value as RuntimeConfigDto["provider"]);
                }}
              >
                <option value="openai">{locale === "zh" ? "OpenAI / 兼容 API" : "OpenAI / Compatible API"}</option>
                <option value="anthropic">Anthropic Claude API</option>
                <option value="local">{locale === "zh" ? "离线 · 本地规则初筛" : "Offline · rule-based screening"}</option>
              </select>
            </div>

            {runtime.provider === "local" ? (
              <p className="muted-copy form-field full">{zh
                ? "在本机提取原文、核对冲突和检查材料覆盖。离线结果不参与投资排名。"
                : "Check source text, discrepancies and evidence coverage locally. Local checks stay out of investment rankings."}</p>
            ) : (
              <>
                <div className="form-field">
                  <label htmlFor="runtime-model">{locale === "zh" ? "模型 ID" : "Model ID"}
                    {runtime.provider === "openai" && (locale === "zh" ? "（固定）" : " (fixed)")}
                  </label>
                  <input
                    id="runtime-model"
                    value={modelId(runtime)}
                    spellCheck={false}
                    autoComplete="off"
                    translate="no"
                    readOnly={runtime.provider === "openai"}
                    onChange={runtime.provider === "anthropic" ? (e) => setRuntime({ ...runtime, model: e.target.value }) : undefined}
                    placeholder={runtime.provider === "anthropic" ? "claude-sonnet-4-6" : undefined}
                  />
                  {runtime.provider === "openai" && runtime.model !== OPENAI_MODEL && (
                    <small role="status">{locale === "zh" ? "检测到旧配置，保存后应用此模型。" : "An older setting is active. Save to apply this model."}</small>
                  )}
                </div>

                <div className="form-field full">
                  <label htmlFor="runtime-key">
                    <KeyRound size={12} style={{ marginRight: 5, verticalAlign: -1 }} aria-hidden="true" />
                    {reuseKey ? (zh?"API Key（留空保留已保存的密钥）":"API key (leave blank to keep the current key)") : (zh?"API Key（必填）":"API key (required)")}
                  </label>
                  <input
                    id="runtime-key" type="password" required={!reuseKey} disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={reuseKey ? "••••••••••••" : "sk-…"}
                  />
                </div>
                <div className="form-field full">
                  <label htmlFor="runtime-base">{zh ? "服务地址" : "Base URL"}</label>
                  <input
                    id="runtime-base" type="url" disabled={busy}
                    spellCheck={false}
                    autoComplete="off"
                    value={runtime.baseUrl}
                    onChange={(e) => setRuntime({ ...runtime, baseUrl: e.target.value })}
                    placeholder={target}
                  />
                </div>
                <div className="form-field full">
                  <label htmlFor="pdf-vision">{locale === "zh" ? "PDF 图表和扫描页" : "PDF charts and scans"}</label>
                  <select disabled={busy}
                    id="pdf-vision" value={runtime.pdfVisionMode}
                    onChange={(e) => setRuntime({ ...runtime, pdfVisionMode: e.target.value as RuntimeConfigDto["pdfVisionMode"] })}
                  >
                    <option value="auto">{locale === "zh" ? "自动 · 仅识别图表和扫描页" : "Auto · charts and scans"}</option>
                    <option value="all">{locale === "zh" ? "全部页面" : "Every page"}</option>
                    <option value="off">{locale === "zh" ? "关闭 · 仅读取文本" : "Off · embedded text only"}</option>
                  </select>
                </div>
                <p className="muted-copy form-field full">{zh
                  ? "使用 AI 初筛时，相关材料会发送到所选服务，可能产生费用。切换服务或地址需重新填写密钥。"
                  : "AI screening sends relevant content to this service and may incur charges. A different provider or URL needs a new key."}</p>
              </>
            )}
          </div>

          <div style={{ marginTop: 18 }}>
            <button type="submit" className="btn-primary" disabled={busy || needsKey}>
              <Save size={14} />
              {locale === "zh" ? "保存并立即生效" : "Save & apply"}
            </button>
          </div>
        </form>
        <aside className="config-facts">
          <p className="pd-runtime-state">{zh?"当前生效":"Active now"} · {applied?.provider==="local" ? (zh?"离线模式":"Offline") : "AI · "+applied?.model}</p>
          <h3>{dirty ? (zh?"保存后":"After saving") : (zh?"材料处理方式":"Document handling")}</h3>
          <dl>
            <div><dt>{zh?"处理位置":"Processing"}</dt>
              <dd>{runtime.provider==="local" ? (zh?"本机":"This computer") : (zh?"所选模型服务":"Selected service")}</dd></div>
            <div><dt>{zh?"PDF 读取":"PDF content"}</dt>
              <dd>{runtime.provider==="local"||runtime.pdfVisionMode==="off" ? (zh?"仅内嵌文本":"Embedded text only")
                :runtime.pdfVisionMode==="all" ? (zh?"全部页面":"Every page") : (zh?"文本、图表和扫描页":"Text, charts and scans")}</dd></div>
            <div><dt>{zh?"API 密钥":"API key"}</dt>
              <dd>{runtime.provider==="local" ? (zh?"无需密钥":"Not required") : (zh?"保存在本机配置文件":"Stored in local configuration")}</dd></div>
          </dl>
        </aside>
        </div>
      ) : null}

      {/* TAB 2: FUND MANDATE */}
      {tab === "mandate" ? (
        <form onSubmit={(e) => void saveFund(e)} className="panel mandate-config">
          <div className="panel-head">
            <h2>{fund.name} · {locale === "zh" ? "投资策略与硬性门槛" : "Investment Mandate"}</h2>
          </div>
          <div className="form-grid" style={{ marginTop: 0 }}>
            <div className="form-field full">
              <label>{locale === "zh" ? "投资主题（Thesis）" : "Fund Thesis"}</label>
              <textarea
                rows={3}
                value={fund.thesis}
                onChange={(e) => setFund({ ...fund, thesis: e.target.value })}
                style={{ padding: 10, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
              />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "单笔下限" : "Check size min"} ({fund.baseCurrency})</label>
              <input type="number" value={fund.checkSizeMin ?? ""} onChange={(e) => setFund({ ...fund, checkSizeMin: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "单笔上限" : "Check size max"} ({fund.baseCurrency})</label>
              <input type="number" value={fund.checkSizeMax ?? ""} onChange={(e) => setFund({ ...fund, checkSizeMax: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "基金参考投资额" : "Reference check size"}</label>
              <input type="number" value={fund.defaultCheckSize ?? ""} onChange={(e) => setFund({ ...fund, defaultCheckSize: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "基金总规模（承诺资本）" : "Fund size (committed capital)"}</label>
              <input type="number" min="0" value={fund.fundSize ?? ""} onChange={(e) => setFund({ ...fund, fundSize: e.target.value ? Number(e.target.value) : null })} placeholder={locale === "zh" ? "用于计算单个项目能否返还整只基金" : "Used for the return-the-fund check"} />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "目标地域（逗号分隔）" : "Target geographies"}</label>
              <input value={fund.targetGeographies.join(", ")} onChange={(e) => setFund({ ...fund, targetGeographies: csvList(e.target.value) })} />
            </div>
            <div className="form-field full">
              <label>{locale === "zh" ? "目标赛道（逗号分隔）" : "Target sectors"}</label>
              <input value={fund.targetSectors.join(", ")} onChange={(e) => setFund({ ...fund, targetSectors: csvList(e.target.value) })} />
            </div>
            <div className="form-field full">
              <label>{locale === "zh" ? "硬性排除赛道（踩中直接 Reject）" : "Hard exclusions"}</label>
              <input value={fund.hardExclusions.join(", ")} onChange={(e) => setFund({ ...fund, hardExclusions: csvList(e.target.value) })} />
            </div>
          </div>
          <div style={{ marginTop: 18 }}>
            <button type="submit" className="btn-primary" disabled={busy}>
              <Save size={14} />
              {locale === "zh" ? "保存基金策略" : "Save mandate"}
            </button>
          </div>
        </form>
      ) : null}

      {/* TAB 3: RUBRIC STUDIO */}
      {tab === "rubric" && selectedRubric ? (
        <div className="panel">
          <div className="panel-head">
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {publishedByStage.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`filter-tab ${selectedRubric.stage === r.stage ? "is-active" : ""}`}
                  onClick={() => setSelectedRubricId(r.id)}
                >
                  {r.stage} v{r.version}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span className={`pill ${selectedRubric.totalWeightBps === 10000 ? "pill-proceed" : "pill-reject"} tabular`}>
                {locale === "zh" ? "总权重" : "Total"} {(selectedRubric.totalWeightBps / 100).toFixed(1)}%
              </span>
              {selectedRubric.status === "draft" ? (
                <>
                  <button type="button" className="btn-secondary" disabled={busy} onClick={() => void saveAndPublishRubric(false)}>
                    {locale === "zh" ? "保存草稿" : "Save draft"}
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || selectedRubric.totalWeightBps !== 10000}
                    onClick={() => void saveAndPublishRubric(true)}
                  >
                    {locale === "zh" ? `发布 v${selectedRubric.version}` : `Publish v${selectedRubric.version}`}
                  </button>
                </>
              ) : (
                <button type="button" className="btn-primary" disabled={busy} onClick={() => void cloneRubric()}>
                  {locale === "zh" ? "克隆为新版本修改" : "Clone to edit"}
                </button>
              )}
            </div>
          </div>

          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="triage-table">
              <thead>
                <tr>
                  <th>{locale === "zh" ? "维度" : "Dimension"}</th>
                  <th>{locale === "zh" ? "评分项" : "Criterion"}</th>
                  <th>{locale === "zh" ? "所需证据" : "Required evidence"}</th>
                  <th style={{ width: 120 }}>{locale === "zh" ? "权重 (%)" : "Weight (%)"}</th>
                </tr>
              </thead>
              <tbody>
                {selectedRubric.criteria.map((c) => (
                  <tr key={c.id}>
                    <td>{dimensionLabel(c.dimensionKey, locale)}</td>
                    <td><strong>{criterionLabel(c.label, locale === "zh")}</strong></td>
                    <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>{c.requiredEvidence.map((k) => evidenceNeedLabel(k, locale === "zh")).join(locale === "zh" ? "、" : ", ")}</td>
                    <td className="tabular">
                      {selectedRubric.status === "draft" ? (
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.5"
                          value={c.weightBps / 100}
                          onChange={(e) => updateCriterionWeight(c.id, Number(e.target.value))}
                          style={{ width: 72, padding: "4px 6px", border: "1px solid var(--border-rule)", borderRadius: 4 }}
                        />
                      ) : (
                        <span>{(c.weightBps / 100).toFixed(1)}%</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
