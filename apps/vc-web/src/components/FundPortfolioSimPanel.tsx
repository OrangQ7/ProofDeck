import { useEffect, useState } from "react";
import { portfolioInputIssue, simulateVcPortfolio } from "../../../gateway/src/modules/vc-screening/decision-portfolio-engine";
import { AlertTriangle, Layers, Save } from "lucide-react";
import { vcApi, type FundPortfolioSimPayloadDto, type PortfolioSimulatorInputDto } from "../api";
import type { Locale } from "../i18n";

// An empty numeric input must not become a 0% write-off or a zero-month line.
const numericValue = (value: number) => Number.isFinite(value) ? value : "";

export function FundPortfolioSimPanel({ locale }: { locale: Locale }) {
  const zh = locale === "zh";
  const [loaded, setSimData] = useState<FundPortfolioSimPayloadDto | null>(null);
  const [simDraft, setSimDraft] = useState<PortfolioSimulatorInputDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setFailed(false);
    void vcApi.portfolioSimulator().then(s => {
      if (!active) return;
      setSimData(s);
      setSimDraft(s.input);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [retry]);

  const handleSave = async () => {
    if (!simDraft || portfolioInputIssue(simDraft) || simDraft.fundSize * (1 - simDraft.managementFeePct * simDraft.fundLifeYears)
      * (1 - simDraft.reserveRatio) / simDraft.portfolioCount >= simDraft.avgEntryPostMoney) return;
    if (loaded?.invalidSavedModel && !window.confirm(zh ? "确认用当前参数覆盖异常记录？" : "Replace invalid saved parameters?")) return;
    setFailed(false);
    setSaving(true);
    setToast(null);
    try {
      const updated = await vcApi.savePortfolioSimulator(simDraft);
      setSimData(updated);
      setSimDraft(current => current === simDraft ? updated.input : current);
      setToast(zh ? "已保存基金组合参数并重算" : "Saved & recalculated fund portfolio");
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  if (!loaded || !simDraft) {
    return (
      <section className="panel" style={{ padding: 24 }}>
        {failed ? <button type="button" className="btn-secondary" onClick={() => setRetry(n => n + 1)}>
          {zh ? "加载失败，重试" : "Load failed, retry"}
        </button> : <p className="muted-copy">{zh ? "正在加载基金层组合模拟器…" : "Loading fund portfolio simulator…"}</p>}
      </section>
    );
  }

  const exceedsCapital = simDraft.fundSize * (1 - simDraft.managementFeePct * simDraft.fundLifeYears)
    * (1 - simDraft.reserveRatio) / simDraft.portfolioCount >= simDraft.avgEntryPostMoney;
  const issue = portfolioInputIssue(simDraft) ?? (exceedsCapital ? "ownership" : null);
  const dirty = loaded.input !== simDraft;
  const simData = dirty && !issue ? { ...loaded, input: simDraft, output: simulateVcPortfolio(simDraft) } : loaded;
  const money = new Intl.NumberFormat(zh ? "zh-CN" : "en-US", { maximumFractionDigits: 0 });

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <header className="page-head">
        <div>
          <h1 className="page-title" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Layers size={20} />
            {zh ? "基金层组合构建与储备模拟" : "Fund Portfolio & Reserve Simulator"}
          </h1>
          <p className="company-sub" style={{ marginTop: 4 }}>
            {zh
              ? "模拟基金组合家数、跟投储备与信贷线影响。金额单位为基金本位币。"
              : "Fund-level strategy simulator (separate from single-deal DD): portfolio count N, reserve trade-offs, and subscription-line IRR impact."}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {dirty ? <span className="pill pill-watch">{zh ? "试算中，未保存" : "Preview · unsaved"}</span> : toast ? <span className="pill pill-proceed" style={{ fontSize: 12 }}>{toast}</span> : null}
          <button type="button" className="btn-primary" style={{ whiteSpace: "nowrap", flexShrink: 0 }} disabled={saving || !!issue} onClick={() => void handleSave()}>
            <Save size={14} />
            {saving ? (zh ? "计算中…" : "Saving…") : (zh ? "保存并重算" : "Save & Recalculate")}
          </button>
        </div>
      </header>

      {failed && <div role="alert">{zh ? "保存失败，已保留当前编辑。请重试。" : "Save failed. Your edits are preserved. Retry."}</div>}
      {loaded.invalidSavedModel && <div role="alert">{zh ? "旧参数存在异常，暂时展示示例。" : "Saved inputs invalid. Showing example."}</div>}
      {issue && <div role="alert" style={{ color: "var(--reject-fg, #b42318)" }}>{issue === "ownership"
          ? (zh ? "单笔首投不应达到或超过平均投后估值。请调整基金规模、项目数或储备比例。" : "Each initial cheque must be below the average post-money value. Adjust fund size, deal count or reserves.")
          : issue === "probabilities"
        ? (zh ? "核销率为 0% 至 95%，与超额回报项目概率合计不得超过 100%。" : "Write-offs must be 0–95% and sum to at most 100% with outliers.")
        : (zh ? "所有数值均须填写。规模和估值至少为 1，项目家数为正整数，跟投倍数至少为 1，信贷线为 0 至 24 个整月且短于基金期限。" : "All inputs required. Size, valuation and step-up ≥ 1. Use a positive integer count and a line of 0–24 whole months shorter than fund life.")}
        <button type="button" className="btn-secondary" style={{ marginLeft: 8 }} onClick={() => { setSimDraft(loaded.input); setFailed(false); setToast(null); }}>
          {zh ? "撤销全部未保存的编辑" : "Discard all unsaved edits"}
        </button>
      </div>}
      <div className="brief-layout">
        {/* Left: Parameters + Outlier Capture Curve */}
        <div className="brief-col">
          <section className="panel">
            <div className="panel-head">
              <h2>{zh ? "基金组合参数" : "Fund Portfolio Parameters"}</h2>
              <span className="pill pill-neutral" style={{ fontSize: 11 }}>
                {simData.output.strategyArchetype === "systematic_power_law"
                  ? zh ? "系统化分散型" : "Systematic Power-Law"
                  : simData.output.strategyArchetype === "concentrated_standard"
                    ? zh ? "集中押注型" : "Concentrated Standard"
                    : zh ? "均衡混合型" : "Balanced Hybrid"}
              </span>
            </div>

            <p className="company-sub">{loaded.persisted ? (zh ? "已保存的模拟参数" : "Saved simulation") : (zh ? "初始参数，仅供试算，请核对基金规模和全部假设。" : "Initial scenario. Check fund size and assumptions.")}</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 12 }}>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? "基金承诺规模" : "Committed Fund Size"} ({simData.currency})</span>
                <input
                  type="number"
                  min={1} step="any"
                  required value={numericValue(simDraft.fundSize)}
                  onChange={(e) => setSimDraft({ ...simDraft, fundSize: e.currentTarget.valueAsNumber })}
                  style={{ padding: "6px 8px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? "目标投资家数 (N)" : "Portfolio Count (N)"}</span>
                <input
                  type="number"
                  min={1}
                  required value={numericValue(simDraft.portfolioCount)}
                  onChange={(e) => setSimDraft({ ...simDraft, portfolioCount: e.currentTarget.valueAsNumber })}
                  style={{ padding: "6px 8px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? `跟投储备占比: ${Math.round(simDraft.reserveRatio * 100)}%` : `Reserve Ratio: ${Math.round(simDraft.reserveRatio * 100)}%`}</span>
                <input
                  type="range"
                  min={0}
                  max={0.85}
                  step={0.05}
                  value={simDraft.reserveRatio}
                  onChange={(e) => setSimDraft({ ...simDraft, reserveRatio: Number(e.target.value) })}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? `超额回报项目概率 p  ${(simDraft.outlierRate * 100).toFixed(1)}%` : `Outlier Prior p: ${(simDraft.outlierRate * 100).toFixed(1)}%`}</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.005}
                  value={simDraft.outlierRate}
                  onChange={(e) => setSimDraft({ ...simDraft, outlierRate: Number(e.target.value) })}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? "项目核销率 (%)" : "Write-off Rate (%)"}</span>
                <input
                  type="number"
                  step="any"
                  min={0}
                  max={95}
                  required value={numericValue(Number((simDraft.writeOffRate * 100).toFixed(4)))}
                  onChange={(e) => setSimDraft({ ...simDraft, writeOffRate: e.currentTarget.valueAsNumber / 100 })}
                  style={{ padding: "6px 8px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? "跟投轮估值跳升倍数" : "Follow-on Step-Up (x)"}</span>
                <input
                  type="number"
                  step="any"
                  min={1}
                  required value={numericValue(simDraft.followOnStepUp)}
                  onChange={(e) => setSimDraft({ ...simDraft, followOnStepUp: e.currentTarget.valueAsNumber })}
                  style={{ padding: "6px 8px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? "平均首投投后估值" : "Avg Entry Post-Money"} ({simData.currency})</span>
                <input
                  type="number"
                  min={1} step="any"
                  required value={numericValue(simDraft.avgEntryPostMoney)}
                  onChange={(e) => setSimDraft({ ...simDraft, avgEntryPostMoney: e.currentTarget.valueAsNumber })}
                  style={{ padding: "6px 8px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span>{zh ? "认购信贷线月数" : "Subscription Line (Months)"}</span>
                <input
                  type="number"
                  min={0}
                  max={24}
                  required value={numericValue(simDraft.subscriptionLineMonths)}
                  onChange={(e) => setSimDraft({ ...simDraft, subscriptionLineMonths: e.currentTarget.valueAsNumber })}
                  style={{ padding: "6px 8px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                />
              </label>
            </div>
          </section>

          {!issue && <section className="panel">
            <div className="panel-head">
              <h2>{zh ? "离群值捕获概率参考曲线 1 - (1-p)^N" : "Outlier Capture Reference Curve: 1 - (1-p)^N"}</h2>
              <span className="company-sub">p = {(simData.input.outlierRate * 100).toFixed(1)}%</span>
            </div>
            <div className="company-sub">{zh ? "深色为至少 1 家，浅色为至少 2 家，深蓝标出当前家数。" : "Dark: at least one. Light: at least two. Navy marks current N."}</div>
            <svg viewBox="0 0 420 175" style={{ width: "100%", height: "auto" }}>
              {[0, 25, 50, 75, 100].map((pct) => {
                const y = 145 - (pct / 100) * 120;
                return (
                  <g key={pct}>
                    <line x1={38} y1={y} x2={400} y2={y} stroke="#E2E6EC" strokeDasharray="3 3" />
                    <text x={32} y={y + 4} textAnchor="end" fontSize={10} fill="#6b7280">{pct}%</text>
                  </g>
                );
              })}
              {simData.output.outlierCaptureCurve.map((pt, idx) => {
                const x = 58 + idx * 324 / (simData.output.outlierCaptureCurve.length - 1);
                const h1 = (pt.probAtLeastOne / 100) * 120;
                const h2 = (pt.probAtLeastTwo / 100) * 120;
                const isNearCurrent = pt.portfolioCount === simData.input.portfolioCount;
                return (
                  <g key={pt.portfolioCount}>
                    <rect x={x - 14} y={145 - h1} width={13} height={h1} rx={2} fill={isNearCurrent ? "#0F2554" : "#5D78B5"} />
                    <rect x={x + 1} y={145 - h2} width={13} height={h2} rx={2} fill="#C3CFE6" />
                    <text x={x} y={140 - h1} textAnchor="middle" fontSize={9} fill="#0E1726">{pt.probAtLeastOne.toFixed(0)}%</text>
                    <text x={x} y={162} textAnchor="middle" fontSize={10} fill="#374151">N={pt.portfolioCount}</text>
                  </g>
                );
              })}
            </svg>
            <p className="company-sub" style={{ fontSize: 11, marginTop: 6 }}>
              {zh ? simData.output.iidAssumptionNoteZh : simData.output.iidAssumptionNoteEn}
            </p>
          </section>}
        </div>

        {/* Right: Pro-Rata Trade-off + ILPA Sub-Line + Funnel */}
        {!issue && <div className="brief-col">
          <div className="company-sub">{zh ? "模型假设" : "Model assumptions"} · {simData.currency} · {zh ? "年管理费" : "Annual fee"} {simDraft.managementFeePct * 100}% × {simDraft.fundLifeYears} {zh ? "年" : "years"} · {zh ? "业绩报酬" : "Carry"} {simDraft.carryPct * 100}% · {zh ? "超额 / 普通退出倍数" : "Outlier / moderate multiples"} {simDraft.outlierExitMultiple}× / {simDraft.moderateExitMultiple}×</div>
          {simData.output.subscriptionLineAlert ? (
            <section className="panel panel-alert" style={{ padding: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#94590B", fontWeight: 600, fontSize: 13 }}>
                <AlertTriangle size={15} />
                {zh ? "认购信贷线影响试算" : "Subscription Line IRR Comparison"}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
                <div style={{ background: "#fff", padding: 8, borderRadius: 6, border: "1px solid var(--border-rule)" }}>
                  <div className="company-sub" style={{ fontSize: 11 }}>{zh ? "无信贷线估算 IRR" : "Without Sub-Line IRR"}</div>
                  <strong className="tabular" style={{ fontSize: 18 }}>{simData.output.subscriptionLineAlert.unleveredIrrPct}%</strong>
                </div>
                <div style={{ background: "#fff", padding: 8, borderRadius: 6, border: "1px solid var(--border-rule)" }}>
                  <div className="company-sub" style={{ fontSize: 11 }}>{zh ? "含信贷线表观 IRR" : "With Sub-Line IRR"}</div>
                  <strong className="tabular" style={{ fontSize: 18, color: "#94590B" }}>{simData.output.subscriptionLineAlert.withSubLineIrrPct}%</strong>
                </div>
              </div>
              <p style={{ fontSize: 12, margin: "8px 0 0" }}>
                {zh ? simData.output.subscriptionLineAlert.messageZh : simData.output.subscriptionLineAlert.messageEn}
              </p>
            </section>
          ) : null}

          <section className="panel">
            <div className="panel-head">
              <h2>{zh ? "跟投储备与首投持股" : "Pro-Rata Reserve vs Initial Ownership Trade-off"}</h2>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="data-table" style={{ width: "100%", fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>{zh ? "配置方案" : "Scenario"}</th>
                    <th>{zh ? "单笔首投" : "Init Check"}</th>
                    <th>{zh ? "首投持股" : "Init Own%"}</th>
                    <th>{zh ? "毛倍数" : "Gross MOIC"}</th>
                    <th>{zh ? "静态估算净倍数" : "Static Est. Net"}</th>
                    <th>{zh ? "核销占比" : "Loss ratio"}</th>
                  </tr>
                </thead>
                <tbody>
                  {[simData.output.currentScenario, ...simData.output.comparisonScenarios].map((sc) => (
                    <tr key={sc.key} style={sc.key === "current" ? { background: "rgba(20, 48, 107, 0.06)", fontWeight: 600 } : undefined}>
                      <td>{zh ? sc.labelZh : sc.labelEn}</td>
                      <td className="tabular">{money.format(sc.initialCheckSize)}</td>
                      <td className="tabular">{!sc.feasible ? (zh ? "不可行" : "Infeasible") : `${sc.initialOwnershipPct.toFixed(1)}%`}</td>
                      <td className="tabular">{!sc.feasible ? "—" : sc.grossMoic.toFixed(2)+"x"}</td>
                      <td className="tabular">{!sc.feasible ? "—" : sc.netTvpi.toFixed(2)+"x"}</td>
                      <td className="tabular">{!sc.feasible ? "—" : sc.lossRatioPct.toFixed(1)+"%"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="company-sub" style={{ fontSize: 11, marginTop: 8 }}>
              {zh ? simData.output.netMultipleDisclaimerZh : simData.output.netMultipleDisclaimerEn}
            </p>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>{zh ? "轮次存活率示例（固定假设，不参与试算）" : "Stage survival illustration (fixed, excluded from model)"}</h2>
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              {simData.output.stageSurvivalFunnel.map((s) => (
                <div key={s.stage} style={{ display: "grid", gridTemplateColumns: "90px 1fr 44px", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <span>{s.stage}</span>
                  <div style={{ height: 10, background: "#E8EBF0", borderRadius: 99, overflow: "hidden" }}>
                    <div style={{ width: `${s.survivalPct}%`, height: "100%", background: "#14306B", borderRadius: 99 }} />
                  </div>
                  <span className="tabular" style={{ textAlign: "right" }}>{s.survivalPct}%</span>
                </div>
              ))}
            </div>
          </section>
        </div>}
      </div>
    </div>
  );
}
