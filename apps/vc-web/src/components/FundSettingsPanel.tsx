import { webTrial } from "../case-mode";
import { CheckCircle2, Cpu, KeyRound, Layers, Save, Sliders } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { OPENAI_MODEL, vcApi, type FundSettingsDto, type RubricVersionDto, type RuntimeConfigDto } from "../api";
import type { Locale } from "../i18n";
import { dimensionLabel } from "./DimensionRadar";
import { criterionLabel, evidenceNeedLabel } from "../text";

type SettingsTab = "runtime" | "mandate" | "rubric";
const modelId = (config: RuntimeConfigDto) => config.provider === "openai" ? OPENAI_MODEL : config.model;

const csvList = (value: string) => value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);

export function FundSettingsPanel({ locale }: { locale: Locale }) {
  const [tab, setTab] = useState<SettingsTab>(webTrial ? "mandate" : "runtime");
  const [settings, setSettings] = useState<FundSettingsDto | null>(null);
  const [fund, setFund] = useState<FundSettingsDto["fund"] | null>(null);
  const [selectedRubricId, setSelectedRubricId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<RuntimeConfigDto | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async (preferRubricId?: string) => {
    const [fs, rt] = await Promise.all([vcApi.fundSettings(), vcApi.runtimeConfig()]);
    setSettings(fs);
    setFund(fs.fund);
    setRuntime(rt);
    setSelectedRubricId(
      preferRubricId ??
        fs.rubrics.find((r) => r.stage === "Seed" && r.status === "published")?.id ??
        fs.rubrics[0]?.id ??
        null
    );
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveRuntime = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!runtime) return;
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
        revision:runtime.revision, provider: runtime.provider,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        baseUrl: runtime.baseUrl,
        model: modelId(runtime),
        pdfVisionMode: runtime.pdfVisionMode,
      });
      setApiKeyInput("");
      window.dispatchEvent(new Event("pd-runtime"));
      if (runtime.provider === "openai" && (saved.provider !== "openai" || !saved.hasApiKey || saved.model !== OPENAI_MODEL)) {
        setRuntime({ ...runtime, hasApiKey: false, revision: saved.revision });
        setMsg(locale === "zh"
          ? `服务端未确认启用 ${OPENAI_MODEL}，请检查模型与密钥。`
          : `The server did not confirm ${OPENAI_MODEL}. Check the model and key.`);
        return;
      }
      setRuntime(saved);
      setMsg(locale === "zh" ? `已应用（尚未验证连接） ${saved.model}（PDF 多模态：${saved.pdfVisionMode}）。` : `Applied, connection untested · ${saved.model}.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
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

  if (!settings || !fund || !runtime) {
    return <div className="empty-state">{locale === "zh" ? "正在加载设置…" : "Loading settings…"}</div>;
  }

  const publishedByStage = ["Pre-seed", "Seed", "Series A"]
    .map((st) => settings.rubrics.find((r) => r.stage === st && r.status === "published"))
    .filter(Boolean) as RubricVersionDto[];

  return (
    <div>
      <header className="page-head">
        <div>
          <h1 className="page-title">{locale === "zh" ? "基金设置" : "Fund settings"}</h1>
          <div className="ws-sub">
            {webTrial ? (locale==="zh"?"按基金策略和评分标准核对材料。此版本仅使用规则抽取。":"Review the fund mandate and screening criteria. This trial uses rules only.") : locale === "zh"
              ? "在线配置大模型 API、PDF 多模态图表解析、基金硬红线与分阶段评分权重。"
              : "Configure AI models, multimodal PDF parsing, fund mandate, and versioned rubrics."}
          </div>
        </div>
      </header>

      {msg ? <div className="status-toast">{msg}</div> : null}

      <nav className="ws-tabs" role="tablist">
{!webTrial &&         <button type="button" className={`ws-tab ${tab === "runtime" ? "is-active" : ""}`} onClick={() => setTab("runtime")}>
          <Cpu size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {locale === "zh" ? "模型与 PDF 视觉配置" : "AI Model & PDF Vision"}
        </button>}
        <button type="button" className={`ws-tab ${tab === "mandate" ? "is-active" : ""}`} onClick={() => setTab("mandate")}>
          <Sliders size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {locale === "zh" ? "基金策略与硬红线" : "Fund Mandate"}
        </button>
        <button type="button" className={`ws-tab ${tab === "rubric" ? "is-active" : ""}`} onClick={() => setTab("rubric")}>
          <Layers size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {locale === "zh" ? "评分模板与权重 (Rubric)" : "Rubric Weights"}
        </button>
      </nav>

      {/* TAB 1: MODEL & PDF VISION CONFIG */}
      {tab === "runtime" ? (
        <form onSubmit={(e) => void saveRuntime(e)} className="panel" style={{ maxWidth: 680 }}>
          <div className="panel-head">
            <h2>{locale === "zh" ? "AI 运行时配置（热生效，无需重启）" : "AI Runtime Configuration"}</h2>
            {runtime.hasApiKey ? (
              <span className="pill pill-proceed">
                <CheckCircle2 size={12} />
                {locale === "zh" ? "已配置 Key" : "API Key set"}
              </span>
            ) : (
              <span className="pill pill-watch">{runtime.pausedModel ? (locale==="zh"?"AI 已暂停 · 保存离线配置会清除密钥":"AI paused · Save local to clear key") : (locale === "zh" ? "未配置 Key（离线模式）" : "No API Key")}</span>
            )}
          </div>

          <p style={{lineHeight:1.65,fontSize:14}}>{locale==="zh"?"选用模型后，项目库导入会先逐份识别，再按公司和轮次分组。确认发送后，正文将交给所选服务，费用由你的 API 账户承担。切回本地并保存可清除密钥。":"AI reviews each file before grouping by company and round. Confirm before sending text to your provider. Your API account is billed. Apply Local to clear your key."}</p>
          <div className="form-grid" style={{ marginTop: 0 }}>
            <div className="form-field">
              <label>{locale === "zh" ? "模型供应商" : "Provider"}</label>
              <select
                value={runtime.provider}
                onChange={(e) => {
                  const provider = e.target.value as RuntimeConfigDto["provider"];
                  setApiKeyInput("");setMsg(null);
                  setRuntime({
                    ...runtime,
                    provider,
                    hasApiKey:false,pdfVisionMode:"off",baseUrl: provider === "openai" ? "https://api.openai.com/v1" : provider === "anthropic" ? "https://api.anthropic.com" : "",
                    model: provider === "openai" ? OPENAI_MODEL : provider === "anthropic" ? "claude-sonnet-4-6" : "local-evidence-constrained-v1",
                  });
                }}
              >
                <option value="openai">{locale === "zh" ? "OpenAI / 兼容 API（推荐）" : "OpenAI or compatible API"}</option>
                <option value="anthropic">Anthropic Claude API</option>
                <option value="local">{locale === "zh" ? "Local（仅流程测试，不打真实分）" : "Local evidence review · no model scoring"}</option>
              </select>
            </div>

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
                disabled={runtime.provider === "local"}
              />
              {runtime.provider === "openai" && runtime.model !== OPENAI_MODEL && (
                <small role="status">{locale === "zh" ? "检测到旧配置，保存后应用此模型。" : "An older setting is active. Save to apply this model."}</small>
              )}
            </div>


            {runtime.provider !== "local" ? (
              <>
                <div className="form-field full">
                  <label>
                    <KeyRound size={12} style={{ marginRight: 5, verticalAlign: -1 }} aria-hidden="true" />
                    {locale === "zh" ? "API Key（仅本次运行，切换服务请重新输入）" : "API key · held in memory until shutdown"}
                  </label>
                  <input
                    type="password"
                    spellCheck={false}
                    autoComplete="off"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={runtime.hasApiKey ? (locale === "zh" ? "••••••••••••••••（本次运行有效，可替换）" : "Active for this session") : "sk-…"}
                  />
                </div>
                <div className="form-field full">
                  <label>{locale === "zh" ? "API Base URL（官方或中转地址）" : "Base URL"}</label>
                  <input
                    type="url"
                    spellCheck={false}
                    autoComplete="off"
                    value={runtime.baseUrl}
                    onChange={(e) => {setRuntime({ ...runtime, hasApiKey:false, baseUrl: e.target.value });setMsg(null)}}
                    placeholder="https://api.openai.com/v1"
                  />
                </div>
              </>
            ) : null}

            <div className="form-field full">
              <label>{locale === "zh" ? "PDF 多模态图表解析模式" : "Multimodal PDF Chart Vision"}</label>
              <select
                disabled={runtime.provider==="local"} value={runtime.pdfVisionMode}
                onChange={(e) => setRuntime({ ...runtime, pdfVisionMode: e.target.value as RuntimeConfigDto["pdfVisionMode"] })}
              >
                <option value="auto">{locale === "zh" ? "Auto（推荐）：仅对图表页/扫描页调用视觉解析，省钱提速" : "Auto (recommended): Vision on sparse/chart pages only"}</option>
                <option value="all">{locale === "zh" ? "All：所有 PDF 页面全部走视觉解析" : "All: Vision on every PDF page"}</option>
                <option value="off">{locale === "zh" ? "Off：仅抽取纯文本层" : "Off: Native text layer only"}</option>
              </select>
            </div>
          </div>

          <div style={{ marginTop: 18 }}>
            <button type="submit" className="btn-primary" disabled={busy}>
              <Save size={14} />
              {locale === "zh" ? "保存并立即生效" : "Save & apply"}
            </button>
          </div>
        </form>
      ) : null}

      {/* TAB 2: FUND MANDATE */}
      {tab === "mandate" ? (
        <form onSubmit={(e) => void saveFund(e)} className="panel" style={{ maxWidth: 760 }}>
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
              <label>{locale === "zh" ? "单笔下限" : "Minimum cheque"} ({fund.baseCurrency})</label>
              <input type="number" value={fund.checkSizeMin ?? ""} onChange={(e) => setFund({ ...fund, checkSizeMin: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "单笔上限" : "Maximum cheque"} ({fund.baseCurrency})</label>
              <input type="number" value={fund.checkSizeMax ?? ""} onChange={(e) => setFund({ ...fund, checkSizeMax: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "默认拟投金额" : "Default cheque"}</label>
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
