import "../styles/portfolio-sheet.css";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Save } from "lucide-react";
import { vcApi, type FundPortfolioSimPayloadDto, type PortfolioSimulatorInputDto } from "../api";
import type { Locale } from "../i18n";
import { LoadFailure } from "./LoadFailure";

function fmtUsd(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `$${(v / 1_000).toFixed(0)}K`;
  return `$${Math.round(v)}`;
}

export function FundPortfolioSimPanel({ locale, onBack }: { locale: Locale; onBack: () => void }) {
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const zh = locale === "zh";
  const [simData, setSimData] = useState<FundPortfolioSimPayloadDto | null>(null);
  const [simDraft, setSimDraft] = useState<PortfolioSimulatorInputDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const s = await vcApi.portfolioSimulator();
      setSimData(s);
      setSimDraft(s.input);
    } catch (error) {
      setLoadError(error);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!simDraft) return;
    setSaveFailed(false);
    setSaving(true);
    setToast(null);
    try {
      const updated = await vcApi.savePortfolioSimulator(simDraft);
      setSimData(updated);
      setSimDraft(updated.input);
      setToast(zh ? "已保存组合参数并重算" : "Saved & recalculated fund portfolio");
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <LoadFailure locale={locale} error={loadError} retry={load} onBack={onBack} />;
  if (!simData || !simDraft) {
    return (
      <section className="sim-section" style={{ padding: 24 }}>
        <p className="muted-copy">{zh ? "正在加载基金层组合模拟器…" : "Loading fund portfolio simulator…"}</p>
      </section>
    );
  }

  return (
    <div className="fund-page simulator">
      <header className="page-head">
        <div>
          <h1 className="page-title">{zh ? "基金组合模拟" : "Portfolio simulator"}</h1>
          <p className="ws-sub">{zh ? "调整首投和跟投储备，保存后重算。模拟结果不影响项目评分。" : "Save to recalculate allocation and reserves. Simulations do not affect deal scores."}</p>
        </div>
        <div className="sim-actions">
          {saveFailed && <span className="banner-error" role="alert">{zh ? "未能保存，结果仍为上次试算。请重试。" : "Save failed. Results are unchanged. Please retry."}</span>}
          {toast ? <span role="status" className="sim-saved">{toast}</span> : null}
          <button type="button" className="btn-primary" style={{ whiteSpace: "nowrap", flexShrink: 0 }} disabled={saving} onClick={() => void handleSave()}>
            <Save size={14} />
            {saving ? (zh ? "计算中…" : "Saving…") : (zh ? "保存并重算" : "Save & Recalculate")}
          </button>
        </div>
      </header>

      <div className="sim-sheet">
        {/* Left: Parameters + Outlier Capture Curve */}
        <div className="sim-column">
          <section className="sim-section">
            <div className="sim-head">
              <h2>{zh ? "基金组合参数" : "Parameters"}</h2>
              <span className="sim-strategy">
                {simData.output.strategyArchetype === "systematic_power_law"
                  ? zh ? "系统化分散型" : "Systematic Power-Law"
                  : simData.output.strategyArchetype === "concentrated_standard"
                    ? zh ? "集中押注型" : "Concentrated Standard"
                    : zh ? "均衡混合型" : "Balanced Hybrid"}
              </span>
            </div>

            <fieldset disabled={saving} className="sim-inputs" onChange={() => { setToast(null); setSaveFailed(false); }}>
              <label>
                <span>{zh ? "基金承诺规模 ($)" : "Committed Fund Size ($)"}</span>
                <input
                  type="number"
                  step={5_000_000}
                  value={simDraft.fundSize}
                  onChange={(e) => setSimDraft({ ...simDraft, fundSize: Number(e.target.value) || 50_000_000 })}
                />
              </label>
              <label>
                <span>{zh ? "目标投资家数 (N)" : "Portfolio Count (N)"}</span>
                <input
                  type="number"
                  min={5}
                  max={200}
                  value={simDraft.portfolioCount}
                  onChange={(e) => setSimDraft({ ...simDraft, portfolioCount: Number(e.target.value) || 50 })}
                />
              </label>
              <label>
                <span>{zh ? "跟投储备占比" : "Reserve ratio"} <b>{Math.round(simDraft.reserveRatio * 100)}%</b></span>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.05}
                  value={simDraft.reserveRatio}
                  onChange={(e) => setSimDraft({ ...simDraft, reserveRatio: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>{zh ? "单项高回报概率 p" : "Outlier prior p"} <b>{(simDraft.outlierRate * 100).toFixed(1)}%</b></span>
                <input
                  type="range"
                  min={0.01}
                  max={0.10}
                  step={0.005}
                  value={simDraft.outlierRate}
                  onChange={(e) => setSimDraft({ ...simDraft, outlierRate: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>{zh ? "项目核销率" : "Write-off Rate"}</span>
                <input
                  type="number"
                  step={0.02}
                  min={0.1}
                  max={0.9}
                  value={simDraft.writeOffRate}
                  onChange={(e) => setSimDraft({ ...simDraft, writeOffRate: Number(e.target.value) || 0.62 })}
                />
              </label>
              <label>
                <span>{zh ? "跟投轮估值跳升倍数" : "Follow-on Step-Up (x)"}</span>
                <input
                  type="number"
                  step={0.5}
                  min={1}
                  max={10}
                  value={simDraft.followOnStepUp}
                  onChange={(e) => setSimDraft({ ...simDraft, followOnStepUp: Number(e.target.value) || 3.5 })}
                />
              </label>
              <label>
                <span>{zh ? "平均首投投后估值 ($)" : "Avg Entry Post-Money ($)"}</span>
                <input
                  type="number"
                  step={1_000_000}
                  value={simDraft.avgEntryPostMoney}
                  onChange={(e) => setSimDraft({ ...simDraft, avgEntryPostMoney: Number(e.target.value) || 10_000_000 })}
                />
              </label>
              <label>
                <span>{zh ? "认购信贷线月数" : "Subscription Line (Months)"}</span>
                <input
                  type="number"
                  min={0}
                  max={24}
                  value={simDraft.subscriptionLineMonths}
                  onChange={(e) => setSimDraft({ ...simDraft, subscriptionLineMonths: Number(e.target.value) || 0 })}
                />
              </label>
            </fieldset>
          </section>

          <section className="sim-section sim-curve">
            <div className="sim-head">
              <h2>{zh ? "高回报项目出现概率" : "Probability of outlier returns"}</h2>
              <span className="company-sub">p = {(simData.input.outlierRate * 100).toFixed(1)}%</span>
            </div>
            <div className="sim-legend">
              <span>{zh ? "至少 1 个" : "At least one"}</span>
              <span>{zh ? "至少 2 个" : "At least two"}</span>
            </div>
            <div className="sim-plot" role="list" aria-label={zh ? "不同投资家数下的高回报概率" : "Outlier probability by portfolio size"}>
              {[0,25,50,75,100].map(pct => (
                <div className="sim-gridline" key={pct} aria-hidden="true" style={{bottom:`${pct}%`}}><span>{pct}%</span></div>
              ))}
              {simData.output.outlierCaptureCurve.map(pt => {
                const current = Math.abs(pt.portfolioCount - simData.input.portfolioCount) <= 5;
                const detail = `N=${pt.portfolioCount} · ${zh ? "至少 1 个" : "At least one"} ${pt.probAtLeastOne.toFixed(1)}% · ${zh ? "至少 2 个" : "At least two"} ${pt.probAtLeastTwo.toFixed(1)}%`;
                return (
                  <div key={pt.portfolioCount} role="listitem" className="sim-pair" data-current={current} title={detail} aria-label={detail}>
                    <div style={{height:`${pt.probAtLeastOne}%`}}><b>{pt.probAtLeastOne.toFixed(0)}%</b></div>
                    <div style={{height:`${pt.probAtLeastTwo}%`}}/>
                    <span>{pt.portfolioCount}</span>
                  </div>
                );
              })}
              <span className="sim-axis" aria-hidden="true">N</span>
            </div>
            <p className="sim-explainer">
              {zh ? simData.output.iidAssumptionNoteZh : simData.output.iidAssumptionNoteEn}
            </p>
          </section>
        </div>

        {/* Scenario comparison and subscription line */}
        <div className="sim-results">
          <section className="sim-section">
            <div className="sim-head">
              <h2>{zh ? "跟投储备与首投持股权衡" : "Pro-rata reserves and initial ownership"}</h2>
            </div>
            <div>
              <table className="sim-table">
                <thead>
                  <tr>
                    <th>{zh ? "配置方案" : "Scenario"}</th>
                    <th>{zh ? "单笔首投" : "Init Check"}</th>
                    <th>{zh ? "首投持股" : "Init Own%"}</th>
                    <th>{zh ? "毛倍数" : "Gross MOIC"}</th>
                    <th>{zh ? "静态估算净倍数" : "Static Est. Net"}</th>
                    <th>{zh ? "亏损占比" : "Loss ratio"}</th>
                  </tr>
                </thead>
                <tbody>
                  {[simData.output.currentScenario, ...simData.output.comparisonScenarios].map((sc) => (
                    <tr key={sc.key} data-current={sc.key === "current"}>
                      <th scope="row">{zh ? sc.labelZh : sc.labelEn}</th>
                      <td><span>{zh ? "单笔首投" : "Init Check"}</span>{fmtUsd(sc.initialCheckSize)}</td>
                      <td><span>{zh ? "首投持股" : "Init Own%"}</span>{sc.initialOwnershipPct.toFixed(1)}%</td>
                      <td><span>{zh ? "毛倍数" : "Gross MOIC"}</span>{sc.grossMoic.toFixed(2)}x</td>
                      <td><span>{zh ? "静态估算净倍数" : "Static Est. Net"}</span>{sc.netTvpi.toFixed(2)}x</td>
                      <td><span>{zh ? "亏损占比" : "Loss ratio"}</span>{sc.lossRatioPct.toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="sim-explainer">
              {zh ? simData.output.netMultipleDisclaimerZh.replace("下表","表中") : simData.output.netMultipleDisclaimerEn.replace(/the table below/i,"the table")}
            </p>
          </section>

          {simData.output.subscriptionLineAlert ? (
            <section className="sim-alert">
              <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#94590B", fontWeight: 600, fontSize: 13 }}>
                <AlertTriangle size={15} />
                {zh ? "ILPA 认购信贷线双口径对照" : "ILPA Subscription Line IRR Comparison"}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
                <div>
                  <div className="company-sub">{zh ? "无信贷线估算 IRR" : "Without Sub-Line IRR"}</div>
                  <strong className="tabular" style={{ fontSize: 18 }}>{simData.output.subscriptionLineAlert.unleveredIrrPct}%</strong>
                </div>
                <div>
                  <div className="company-sub">{zh ? "含信贷线表观 IRR" : "With Sub-Line IRR"}</div>
                  <strong className="tabular" style={{ fontSize: 18, color: "#94590B" }}>{simData.output.subscriptionLineAlert.withSubLineIrrPct}%</strong>
                </div>
              </div>
              <p className="sim-explainer">
                {zh ? simData.output.subscriptionLineAlert.messageZh : simData.output.subscriptionLineAlert.messageEn}
              </p>
            </section>
          ) : null}
        </div>
        <section className="sim-section sim-survival">
          <div className="sim-head">
            <h2>{zh ? "后续轮次存活率（CB Insights）" : "Follow-on survival rates (CB Insights)"}</h2>
          </div>
          <div className="sim-bars">
            {simData.output.stageSurvivalFunnel.map((s) => (
              <div key={s.stage}>
                <span>{zh ? s.stage==="Seed" ? "种子轮" : s.stage.replace(/^(\d+)(?:nd|rd|th) Round$/,"第 $1 轮") : s.stage}</span>
                <div>
                  <div style={{ width: `${s.survivalPct}%`, height: "100%" }} />
                </div>
                <span className="tabular" style={{ textAlign: "right" }}>{s.survivalPct}%</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
