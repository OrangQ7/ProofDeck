import { AlertTriangle, Check, Info, Loader2, RefreshCw, Save, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  vcApi,
  type FinancialForensicsInputDto,
  type FinancialForensicsOutputDto,
  type FinancialForensicsResponseDto,
  type MoatSourceKeyDto,
} from "../api";
import type { Locale } from "../i18n";
import { arrBasisLabel } from "../transaction-display";
import { LoadFailure } from "./LoadFailure";

interface FinancialForensicsPanelProps {
  onBack: () => void;
  dealId: string;
  locale: Locale;
}

const MOAT_OPTIONS: Array<{
  key: MoatSourceKeyDto;
  group: "price_premium" | "cost_efficiency" | "network";
  labelZh: string;
  labelEn: string;
}> = [
  { key: "innovative_product", group: "price_premium", labelZh: "专利/难复制创新", labelEn: "Innovative Products / Patents" },
  { key: "quality", group: "price_premium", labelZh: "显著品质溢价", labelEn: "Superior Quality" },
  { key: "brand", group: "price_premium", labelZh: "强品牌心智", labelEn: "Brand Equity" },
  { key: "customer_lock_in", group: "price_premium", labelZh: "高转换成本/客户锁定", labelEn: "Customer Lock-In" },
  { key: "rational_price_discipline", group: "price_premium", labelZh: "行业理性定价纪律", labelEn: "Rational Price Discipline" },
  { key: "innovative_business_method", group: "cost_efficiency", labelZh: "创新商业流程", labelEn: "Innovative Business Method" },
  { key: "unique_resources", group: "cost_efficiency", labelZh: "不可复制独特资源", labelEn: "Unique Resources" },
  { key: "local_economies_of_scale", group: "cost_efficiency", labelZh: "区域/局部规模经济", labelEn: "Local Economies of Scale" },
  { key: "scalable_product_process", group: "cost_efficiency", labelZh: "近零边际成本可扩展", labelEn: "Scalable Product / Process" },
  { key: "network_economies", group: "network", labelZh: "真网络效应(规模报酬递增)", labelEn: "Network Economies (IRS)" },
];

export function FinancialForensicsPanel(props: FinancialForensicsPanelProps) {
  return <DealForensics key={props.dealId} {...props} />;
}

type BridgeKey = Exclude<keyof FinancialForensicsInputDto["evBridge"], "shareCountMethod">;
const BRIDGE_FIELDS: Array<[BridgeKey, string, string]> = [
  ["coreOperatingEv", "独立经营 EV", "Operating EV"],
  ["annualRevenue", "年度营业收入", "Annual revenue"],
  ["totalCash", "账面现金", "Cash"],
  ["nonconsolidatedInvestments", "非并表投资", "Non-op investments"],
  ["nolTaxAssets", "亏损抵税现值", "NOL value"],
  ["interestBearingDebt", "有息债务", "Interest-bearing debt"],
  ["operatingLeaseLiabilities", "经营租赁负债", "Lease obligations"],
  ["contingentAndOtherClaims", "或有及其他负债", "Other claims"],
  ["noncontrollingInterests", "少数股东权益", "Minority interests"],
  ["hybridOptionClaimsValue", "期权及混合工具", "Option claims"],
  ["undilutedSharesM", "未稀释股数", "Basic shares"],
  ["dilutedSharesM", "完全稀释股数", "Diluted shares"],
];

const WC_FIELDS: Array<[keyof FinancialForensicsInputDto["workingCapital"], string, string]> = [
  ["annualRevenue", "年度营业收入", "Annual revenue"],
  ["annualCogs", "年营业成本", "Annual COGS"],
  ["accountsReceivable", "平均应收账款", "Avg. receivables"],
  ["inventory", "存货", "Inventory"],
  ["accountsPayable", "平均应付账款", "Avg. payables"],
  ["deferredRevenue", "预收及递延收入", "Deferred revenue"],
  ["netOperatingAssets", "净经营资产", "Net operating assets"],
  ["operatingLiabilities", "经营负债", "Operating liabilities"],
];

function DealForensics({ dealId, locale, onBack }: FinancialForensicsPanelProps) {
  const [draft, setDraft] = useState<FinancialForensicsInputDto | null>(null);
  const [output, setOutput] = useState<FinancialForensicsOutputDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [basis, setBasis] = useState<FinancialForensicsResponseDto | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [showTrialCharts, setShowTrialCharts] = useState(false);

  const zh = locale === "zh";

  const load = useCallback(async () => {
    setLoading(true);
    setShowTrialCharts(false);
    setSavedToast(false);
    setLoadError(null);
    setError(null);
    try {
      const res = await vcApi.forensics(dealId);
      setDraft(res.input);
      setOutput(res.output);
      setBasis(res);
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
    if (!draft || saving || loading) return;
    setSaving(true);
    setSavedToast(false);
    setError(null);
    try {
      const res = await vcApi.saveForensics(dealId, draft);
      setUpdatedAt(Date.now());
      setDraft(res.input);
      setOutput(res.output);
      setBasis(res);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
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
        <div>{zh ? "正在加载商业与财务穿透引擎…" : "Loading Financial Forensics & Economics…"}</div>
      </div>
    );
  }

  const dirty = basis != null && basis.input !== draft;
  const reviewed = !basis?.input.legacyReviewRequired;
  const showResults = !dirty && reviewed;
  const symbol = (code: string) => code === "CNY" ? "¥" : code === "USD" ? "$" : code + " ";
  const cur = symbol(output.currency);
  const valCur = symbol(basis?.valuationCurrency ?? output.currency);
  const fmtM = (n: number | null | undefined, currency = cur) => n == null || !Number.isFinite(n) ? "—"
    : currency + n.toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) < 0.1 ? 6 : 3 }) + "M";
  const fmtDays = (n: number | null) => n == null || !showResults ? "—" : n + (zh ? " 天" : "d");
  const wc = output.workingCapital;
  const periods = [
    [zh ? "应收账款天数" : "Receivables", wc.dsoDays, "#193a68"],
    [zh ? "存货天数" : "Inventory", wc.dioDays, "#627e9a"],
    [zh ? "应付账款天数" : "Payables", wc.dpoDays, "#889dad"],
    [zh ? "现金转换周期" : "Cash conversion", wc.cashConversionCycleDays, "#007566"],
  ] as const;
  const dayScale = Math.max(1, ...periods.map(([, n]) => Math.abs(n ?? 0)));
  const hasNegative = periods.some(([, n]) => n != null && n < 0);
  const toggleMoat = (key: MoatSourceKeyDto) => {
    const exists = draft.moat.selectedSources.includes(key);
    const next = exists
      ? draft.moat.selectedSources.filter((k) => k !== key)
      : [...draft.moat.selectedSources, key];
    setDraft({ ...draft, moat: { ...draft.moat, selectedSources: next } });
  };

  // Tornado SVG geometry
  const bars = output.tornado.bars;
  const basePre = output.tornado.basePreMoney ?? 0;
  const minVal = Math.min(basePre, ...bars.map((b) => b.lowPreMoney));
  const maxVal = Math.max(basePre, ...bars.map((b) => b.highPreMoney));
  const span = Math.max(0.01, maxVal - minVal);
  const chartW = 540;
  const labelW = 175;
  const plotW = chartW - labelW - 85;
  const xOf = (val: number) => labelW + ((val - minVal) / span) * plotW;
  const baseX = xOf(basePre);

  // EV -> Equity Bridge Waterfall SVG geometry
  const evB = output.evBridge;
  const bridgeReady = showResults && evB.impliedEquityValue != null;
  const bridgeMax = Math.max(0.000001, evB.totalEnterpriseValue ?? 0, evB.totalNonequityClaims ?? 0);
  const bridgeBarH = (v: number | null) => ((v ?? 0) / bridgeMax) * 110;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header Bar */}
      <div className="panel" style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 600 }}>
            {zh ? "商业本质与财务穿透" : "Financial forensics"}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading || saving}>
            <RefreshCw size={13} />
            {zh ? "重新加载" : "Reload"}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSave()} disabled={loading || saving || !dirty}>
            {saving ? <Loader2 size={13} className="spin" /> : savedToast && !dirty ? <Check size={13} /> : <Save size={13} />}
            {savedToast && !dirty ? (zh ? "已保存重算" : "Saved") : (zh ? "保存并重算" : "Save & Recalculate")}
          </button>
        </div>
      </div>

      {loadError && <LoadFailure error={loadError.error} locale={locale} retry={() => void load()} onBack={onBack} updatedAt={updatedAt} />}
      {error && (
        <div className="banner-alert banner-alert-danger">
          <AlertTriangle size={14} /> {error}
        </div>
      )}

      {basis ? (() => {
        const arrGrounded = Boolean(basis.currentArr != null && basis.arrBasis && !["assumption", "fx_missing", "unverified_conflict"].includes(basis.arrBasis.kind));
        const metricLabel = basis.arrBasis?.metric === "revenue" ? (zh ? "营业收入" : "Revenue") : "ARR";
        return (
        <div className="panel" style={{ padding: "10px 14px", fontSize: 12 }}>
          {basis.persisted
            ? (zh ? "本页显示已保存的分析输入。金额单位为百万，空白表示未提供。" : "Saved inputs, in millions. Blank fields are unknown.")
            : (zh ? "尚未保存分析。金额单位为百万，请按财务报表录入，暂无依据的项目可留空。" : "No inputs saved. Enter financial-statement amounts in millions. Leave unknown items blank.")}
          {" "}
          {arrGrounded
            ? <>{zh ? `估值页当前 ${metricLabel} ${fmtM(basis.currentArr, valCur)}：` : `Valuation page ${metricLabel} ${fmtM(basis.currentArr, valCur)}: `}{arrBasisLabel(basis.arrBasis, zh)}</>
            : arrBasisLabel(basis.arrBasis, zh)}
          {basis.valuationCurrency && basis.valuationCurrency !== output.currency && (
            <p>{zh ? "估值页币种和本页不同。已保存金额保留原币种，没有自动换算。" : "Valuation currency has changed. Existing amounts remain in their original currency."}</p>
          )}
        </div>
        );
      })() : null}

      {!reviewed && (
        <div className="banner-alert banner-alert-warn">
          <p>{basis?.invalidSavedModel
            ? (zh ? "旧分析无法读取。本页是空白恢复稿，保存前不会更改旧记录。按原始材料填写并确认后，旧记录会保留在审计历史。" : "The saved analysis could not be read. This is a recovery draft. Rebuild it from the original documents; saving will retain the damaged snapshot in audit history.")
            : (zh ? "旧版可能将投前股权估值当成经营 EV，并预填现金、债务和股数等假设。请逐项核对，删除没有依据的数字，再勾选并保存。" : "Older versions may have used a pre-money equity quote as EV and supplied illustrative figures. Review all fields and clear unsupported values before confirming.")}</p>
          <label><input type="checkbox" checked={!draft.legacyReviewRequired} disabled={saving || loading}
            onChange={(e) => setDraft({ ...draft, legacyReviewRequired: !e.target.checked })} />
            {basis?.invalidSavedModel ? (zh ? "确认以这份恢复稿替换，保留旧记录" : "Replace with this recovery draft and retain the old record.")
              : (zh ? "已核对旧版输入，保留的 EV 有独立依据" : "I reviewed the legacy inputs and any retained EV has an independent basis.")}
          </label>
        </div>
      )}
      {dirty && <div role="status" className="banner-alert">{zh ? "输入已更改，请保存并重算。保存前暂不展示本页计算结果。" : "Changes pending. Save to recalculate before viewing results."}</div>}

      {/* Alerts Strip */}
      {!showResults ? null : output.alerts.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {output.alerts.map((a) => (
            <div
              key={a.code}
              className={`banner-alert ${
                a.severity === "critical"
                  ? "banner-alert-danger"
                  : a.severity === "warning"
                    ? "banner-alert-warn"
                    : ""
              }`}
              style={{ display: "flex", gap: 10, alignItems: "flex-start" }}
            >
              {a.severity === "critical" ? (
                <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              ) : a.severity === "warning" ? (
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              ) : (
                <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              )}
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{zh ? a.titleZh : a.titleEn}</div>
                <div style={{ fontSize: 12, opacity: 0.9, marginTop: 2 }}>{zh ? a.detailZh : a.detailEn}</div>
              </div>
            </div>
          ))}
        </div>
      ) : !basis?.persisted ? (
        <div className="panel" style={{ padding: "10px 14px", fontSize: 13 }}>{zh ? "请先输入数据，再核对提示。" : "Enter data to run checks."}</div>
      ) : (
        <div className="panel" style={{ padding: "10px 14px", display: "flex", alignItems: "center", gap: 8, color: "var(--ok)", fontSize: 13 }}>
          <ShieldCheck size={16} />
          {zh ? "已填写项未触发提示，未填写项不参与判断。" : "No financial forensics red flags triggered under current assumptions."}
        </div>
      )}

      {/* Visual Charts Row: VCM Tornado Sensitivity + EV -> Equity Waterfall */}
      <div className="grid-2" style={{ gap: 16 }}>
        {/* VCM Tornado Chart */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 16 }}>
              {zh ? "哪些假设最影响估值" : "What moves the valuation most"}
            </div>
            <span className="tag">
              {output.tornado.basePreMoney != null && showTrialCharts
                ? (zh ? `VC 法试算 ${fmtM(basePre, valCur)}` : `VC trial ${fmtM(basePre, valCur)}`)
                : (zh ? "仅供试算" : "Trial only")}
            </span>
          </div>
          {output.tornado.basePreMoney == null ? (
            <p role="alert">{zh ? "当前 VC 法无法支持本轮融资，暂停敏感性试算。" : "Infeasible VC round. Sensitivities withheld."}</p>
          ) : !showTrialCharts ? (
            <div style={{ padding: "18px 14px", borderRadius: 10, background: "var(--surface-2, var(--bg-subtle))", fontSize: 12.5, lineHeight: 1.6, color: "var(--ink-secondary)" }}>
              <div style={{ fontWeight: 600, color: "var(--ink-primary)", marginBottom: 6 }}>
                {zh ? "逐项调整估值页中的退出和稀释假设" : "Sensitivity to exit and dilution assumptions"}
              </div>
              <p style={{ margin: "0 0 10px" }}>
                {zh
                  ? "退出指标、倍数等可能仍是模型假设。录入本页资产负债数据不会验证这些假设。"
                  : "This chart uses the valuation model, including possible defaults. Balance-sheet entries here do not validate its assumptions."}
              </p>
              <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: "5px 10px" }} onClick={() => setShowTrialCharts(true)}>
                {zh ? "查看敏感性试算" : "Preview default sandbox (trial only)"}
              </button>
            </div>
          ) : (
            <>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
                {zh
                  ? "按投前估值的高低差排序，条形两侧可不对称。试算可能包含默认假设。"
                  : "Ranked by total high-to-low spread. Assumptions may include defaults."}
              </div>
              <button type="button" className="btn-secondary" onClick={() => setShowTrialCharts(false)}>{zh ? "收起试算" : "Hide trial"}</button>
              {bars.length < 5 && <small>{zh ? "已省略无法支持本轮融资的敏感性区间。" : "Ranges with infeasible endpoints are omitted."}</small>}
              <svg viewBox={`0 0 ${chartW} ${bars.length * 36 + 34}`} style={{ width: "100%", height: "auto", overflow: "visible" }}>
                <line x1={baseX} y1={4} x2={baseX} y2={bars.length * 36 + 10} stroke="var(--ink)" strokeDasharray="3 3" strokeWidth={1.2} opacity={0.5} />
                {bars.map((b, idx) => {
                  const y = idx * 36 + 10;
                  const xLow = xOf(b.lowPreMoney);
                  const xHigh = xOf(b.highPreMoney);
                  const isTop = idx < 2;
                  return (
                    <g key={b.driverKey}>
                      <text x={labelW - 8} y={y + 14} textAnchor="end" fontSize={12} fill="var(--ink)" fontWeight={isTop ? 600 : 400}>
                        {zh ? b.labelZh : b.labelEn}
                      </text>
                      {/* Downside bar */}
                      <rect
                        x={Math.min(xLow, baseX)}
                        y={y + 3}
                        width={Math.max(0, baseX - xLow)}
                        height={16}
                        rx={3}
                        fill="#B4322F"
                        opacity={isTop ? 0.75 : 0.4}
                      />
                      {/* Upside bar */}
                      <rect
                        x={Math.min(baseX, xHigh)}
                        y={y + 3}
                        width={Math.max(0, xHigh - baseX)}
                        height={16}
                        rx={3}
                        fill="#14306B"
                        opacity={isTop ? 0.9 : 0.5}
                      />
                      <text x={xHigh + 5} y={y + 14} fontSize={10} fill="var(--muted)">
                        {fmtM(b.swing, valCur)}
                      </text>
                    </g>
                  );
                })}
                <text x={baseX} y={bars.length * 36 + 26} textAnchor="middle" fontSize={10} fill="var(--muted)">
                  {fmtM(basePre, valCur)}
                </text>
              </svg>
            </>
          )}
        </div>

        {/* EV -> Equity Value Bridge */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 10 }}>
            {zh ? "从企业价值到股权价值" : "From enterprise to equity value"}
          </div>
          {!bridgeReady ? (
            <div style={{ padding: "18px 14px", borderRadius: 10, background: "var(--surface-2, var(--bg-subtle))", fontSize: 12.5, lineHeight: 1.6 }}>
              <strong>{zh ? "等待独立经营 EV 和资产负债明细" : "Independent EV and balance sheet required"}</strong>
              <p>{zh ? "投前股权要价不能作为经营 EV。请在下方填写经营 EV、现金、非经营资产和各项负债。若有现金，请提供营业收入。已确认没有的项目填 0，未知项留空。" : "Use an operating EV independent of the pre-money equity quote. Enter cash, revenue if cash is positive, other assets and claims. Enter 0 for confirmed absence and leave unknowns blank."}</p>
              <p>{zh ? "每股价值另需对应口径的股数。敏感性试算不会代填这些数据。" : "Per-share values also require a matching share count. The trial does not supply these inputs."}</p>
            </div>
          ) : (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 12 }}>
                <div style={{ padding: 8, borderRadius: 8, background: "var(--surface-2)" }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "隐含股权价值" : "Implied Equity"}</div>
                  <div style={{ fontSize: 16, fontWeight: 700 }}>{fmtM(evB.impliedEquityValue)}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 8, background: "var(--surface-2)" }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "每股隐含价值" : "Value / Share"}</div>
                  <div style={{ fontSize: 16, fontWeight: 700 }}>{evB.impliedValuePerShare != null ? `${cur}${evB.impliedValuePerShare.toLocaleString("en-GB",{minimumFractionDigits:2,maximumFractionDigits:6})}` : "—"}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 8, background: "var(--surface-2)" }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>{zh ? "非股权索取权占经营 EV" : "Claims / EV"}</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: (evB.hiddenClaimsRatioPct ?? 0) >= 25 ? "var(--warn)" : "var(--ink)" }}>
                    {evB.hiddenClaimsRatioPct == null ? "—" : evB.hiddenClaimsRatioPct.toFixed(1) + "%"}
                  </div>
                </div>
              </div>

              <svg viewBox="0 0 420 155" style={{ width: "100%", height: "auto" }}>
                {[
                  { label: zh ? "输入 EV" : "Input EV", val: draft.evBridge.coreOperatingEv, color: "#9DB0D6", sign: "" },
                  { label: zh ? "+非经营资产" : "+Non-Op", val: evB.totalNonoperatingAssets, color: "#1F7A5A", sign: "+" },
                  { label: zh ? "-非股权索取" : "-Claims", val: evB.totalNonequityClaims, color: "#B4322F", sign: "-" },
                  { label: zh ? "股权价值" : "Equity Val", val: evB.impliedEquityValue, color: "#14306B", sign: "" },
                ].map((item, idx) => {
                  const h = bridgeBarH(item.val);
                  const x = 24 + idx * 100;
                  const y = 128 - h;
                  return (
                    <g key={item.label}>
                      <rect x={x} y={y} width={58} height={h} rx={4} fill={item.color} opacity={0.85} />
                      <text x={x + 29} y={y - 5} textAnchor="middle" fontSize={10.5} fontWeight={600} fill="var(--ink)">
                        {item.sign}{fmtM(item.val)}
                      </text>
                      <text x={x + 29} y={145} textAnchor="middle" fontSize={10.5} fill="var(--muted)">
                        {item.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>
                {zh
                  ? `2% 营运必需现金扣减 = ${fmtM(evB.operatingCashRequired)}，超额现金 = ${fmtM(evB.excessCash)}；生效股数 ${evB.effectiveSharesM == null ? "待核实" : evB.effectiveSharesM + "M"}，股权价值下限为零。`
                  : `2% operating cash carve-out = ${fmtM(evB.operatingCashRequired)}, excess cash = ${fmtM(evB.excessCash)}; effective shares = ${evB.effectiveSharesM == null ? "pending" : evB.effectiveSharesM + "M"}`}
              </div>
            </>
          )}
        </div>
      </div>

      <fieldset disabled={loading || saving} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 16, minWidth: 0 }}>
      {/* Row 2: Commercial & Organic Growth + 10-Source Moat Verifier */}
      <div className="grid-2" style={{ gap: 16 }}>
        {/* Card 1: Commercial Model & Organic Growth */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>
            {zh ? "商业模式与有机增速" : "Commercial Model & Organic Growth Strip-Out"}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <label className="field-label">{zh ? "商业模式类型" : "Business Model"}</label>
              <select
                className="input"
                value={draft.commercial.businessModel ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, businessModel: (e.target.value || null) as FinancialForensicsInputDto["commercial"]["businessModel"] } })}
              >
                <option value="">{zh ? "待核实" : "Unknown"}</option>
                <option value="saas">{zh ? "软件订阅" : "SaaS / Subscription"}</option>
                <option value="marketplace">{zh ? "第三方交易平台" : "Marketplace (3P)"}</option>
                <option value="fintech_payments">{zh ? "金融科技与支付" : "FinTech / Payments"}</option>
                <option value="hybrid_1p_3p">{zh ? "自营与第三方混合" : "Hybrid 1P + 3P"}</option>
                <option value="hardware_other">{zh ? "硬件及其他" : "Hardware / Other"}</option>
              </select>
            </div>
            <div>
              <label className="field-label">{zh ? "增长路径层级（反击风险）" : "Growth Tactic (Retaliation Risk)"}</label>
              <select
                className="input"
                value={draft.commercial.growthTactic ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, growthTactic: (e.target.value || null) as FinancialForensicsInputDto["commercial"]["growthTactic"] } })}
              >
                <option value="">{zh ? "待核实" : "Unknown"}</option>
                <option value="create_new_market">{zh ? "开创增量新市场 (高价值)" : "Create New Market (High Value)"}</option>
                <option value="expand_usage_or_new_customers">{zh ? "拓展新客/使用频次 (高价值)" : "Expand Usage / New Customers (High)"}</option>
                <option value="share_gain_fast_market">{zh ? "高增速市场抢份额 (中价值)" : "Share Gain in Fast Market (Medium)"}</option>
                <option value="bolt_on_ma">{zh ? "小型补强并购 (中价值)" : "Bolt-On M&A (Medium)"}</option>
                <option value="price_war_or_incremental_share">{zh ? "存量价格战/微创新 (低价值·高反击)" : "Price War / Share Grab (Low · High Risk)"}</option>
                <option value="large_ma">{zh ? "大型并购拉增长 (低价值)" : "Large M&A (Low Value)"}</option>
                <option value="pure_price_hike">{zh ? "纯涨价透支客户 (低价值)" : "Pure Price Hike (Low Value)"}</option>
              </select>
            </div>
            <div>
              <label className="field-label">{zh ? `GMV / TPV (${cur}M)` : `GMV / TPV (${cur}M)`}</label>
              <input
                type="number"
                className="input"
                value={draft.commercial.gmv ?? ""}
                placeholder={zh ? "可选" : "Optional"}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, gmv: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="field-label">{zh ? `净收入 Net Rev (${cur}M)` : `Net Revenue (${cur}M)`}</label>
              <input
                type="number"
                className="input"
                value={draft.commercial.netRevenue ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, netRevenue: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="field-label">{zh ? "表观 YoY 增速 (%)" : "Reported YoY Growth (%)"}</label>
              <input
                type="number"
                className="input"
                value={draft.commercial.reportedGrowthPct ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, reportedGrowthPct: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="field-label">{zh ? "并购贡献 M&A (%pt)" : "M&A Contribution (%pt)"}</label>
              <input
                type="number"
                className="input"
                value={draft.commercial.maImpactPct ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, maImpactPct: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="field-label">{zh ? "汇率影响 FX (%pt)" : "FX Impact (%pt)"}</label>
              <input
                type="number"
                className="input"
                value={draft.commercial.fxImpactPct ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, fxImpactPct: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="field-label">{zh ? "会计/日历扰动 (%pt)" : "Accounting Distortion (%pt)"}</label>
              <input
                type="number"
                className="input"
                value={draft.commercial.accountingImpactPct ?? ""}
                onChange={(e) => setDraft({ ...draft, commercial: { ...draft.commercial, accountingImpactPct: e.target.value === "" ? null : Number(e.target.value) } })}
              />
            </div>
          </div>
          <div style={{ marginTop: 12, padding: 10, borderRadius: 8, background: "var(--surface-2)", display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12 }}>
            <span>
              {zh ? "调整后有机增速：" : "Organic Growth: "}
              <strong>{showResults && output.commercial.organicGrowthPct != null ? `${output.commercial.organicGrowthPct}%` : "—"}</strong>
              {draft.commercial.reportedGrowthPct != null && [draft.commercial.maImpactPct, draft.commercial.fxImpactPct, draft.commercial.accountingImpactPct].some(value => value == null)
                ? <small> {zh ? "待填三项调整；确认无影响时填 0" : "Enter all three adjustments; use 0 only for no impact."}</small>
                : null}
            </span>
            <span>
              {zh ? "隐含抽佣率：" : "Implied Take Rate: "}
              <strong>{showResults && output.commercial.impliedTakeRatePct != null ? `${output.commercial.impliedTakeRatePct}%` : "—"}</strong>
            </span>
            <span>
              {zh ? "反击风险：" : "Retaliation Risk: "}
              <strong>{!showResults || !output.commercial.retaliationRisk ? "—" : zh ? ({ high: "高", medium: "中", low: "低" })[output.commercial.retaliationRisk] : output.commercial.retaliationRisk}</strong>
            </span>
          </div>
        </div>

        {/* Card 2: 10-Source Competitive Advantage (Moat) Verifier */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 16 }}>
              {zh ? "护城河核验（10 项）" : "10-Source Competitive Advantage (Moat) Verifier"}
            </div>
            <span className="tag">
              {!showResults || !output.moat.moatStrength ? (zh ? "待核实" : "Pending") : zh ? `护城河强度：${({ strong: "强", moderate: "中", medium: "中", weak: "弱", none: "无" } as Record<string, string>)[output.moat.moatStrength.toLowerCase()] ?? output.moat.moatStrength}` : `Moat: ${output.moat.moatStrength}`}
            </span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 12 }}>
            {MOAT_OPTIONS.map((item) => {
              const checked = draft.moat.selectedSources.includes(item.key);
              return (
                <label
                  key={item.key}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 12,
                    padding: "5px 8px",
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    background: checked ? "rgba(59,130,246,0.08)" : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <input type="checkbox" checked={checked} onChange={() => toggleMoat(item.key)} />
                  <span>{zh ? item.labelZh : item.labelEn}</span>
                </label>
              );
            })}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={draft.moat.claimsNetworkEffect}
                onChange={(e) => setDraft({ ...draft, moat: { ...draft.moat, claimsNetworkEffect: e.target.checked } })}
              />
              {zh ? "BP 宣称具备网络效应" : "Deck claims Network Effect"}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={draft.moat.hasTwoSidedValueProof}
                onChange={(e) => setDraft({ ...draft, moat: { ...draft.moat, hasTwoSidedValueProof: e.target.checked } })}
              />
              {zh ? "有双边正向复利实证" : "Has 2-sided value proof"}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={draft.moat.claimsNationalScale}
                onChange={(e) => setDraft({ ...draft, moat: { ...draft.moat, claimsNationalScale: e.target.checked } })}
              />
              {zh ? "BP 主打全国总规模" : "Claims National Scale"}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={draft.moat.fulfillmentIsLocal}
                onChange={(e) => setDraft({ ...draft, moat: { ...draft.moat, fulfillmentIsLocal: e.target.checked } })}
              />
              {zh ? "实际履约依赖本地密度" : "Fulfillment is Local"}
            </label>
          </div>
        </div>
      </div>

      {/* Row 3: EV Bridge Inputs + Working Capital Days & OLLEV */}
      <div className="grid-2" style={{ gap: 16 }}>
        {/* Card 3: EV -> Equity Bridge Inputs */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>
            {zh ? "企业价值到股权价值：参数与股数" : "EV → Equity Bridge & Share-Count Discipline"}
          </div>
          <p style={{ fontSize: 12, color: "var(--muted)" }}>
            {zh ? "所有金额以百万为单位，股数以百万股为单位。现金中预留年收入的 2% 作为营运现金假设。已计入经营 EV 或债务的项目请勿重复计入。" : "Amounts and shares in millions. Operating cash assumption: 2% of revenue. Do not double count items already included in EV or debt."}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(132px, 1fr))", gap: 8 }}>
            {BRIDGE_FIELDS.map(([key, labelZh, labelEn]) => {
              const shares = key.endsWith("SharesM");
              const optional = draft.evBridge.shareCountMethod === "conversion_diluted" && key === "hybridOptionClaimsValue";
              return (
                <label className="field-label" key={key}>
                  <span>{zh ? labelZh : labelEn} ({shares ? "M" : cur + "M"})</span>
                  <input type="number" className="input" min={shares ? 0.000001 : 0} step="any"
                    placeholder={optional ? zh ? "此口径不扣除" : "Not deducted" : "—"}
                    value={draft.evBridge[key] ?? ""}
                    onChange={(e) => setDraft({ ...draft, evBridge: { ...draft.evBridge, [key]: e.target.value === "" ? null : Number(e.target.value) } })} />
                </label>
              );
            })}
            <div>
              <label className="field-label">{zh ? "防重扣口径" : "Share Method"}</label>
              <select
                className="input"
                value={draft.evBridge.shareCountMethod}
                onChange={(e) => setDraft({ ...draft, evBridge: { ...draft.evBridge, shareCountMethod: e.target.value as FinancialForensicsInputDto["evBridge"]["shareCountMethod"] } })}
              >
                <option value="option_deducted_undiluted">{zh ? "扣期权价值 ÷ 未稀释" : "Deduct Option ÷ Undiluted"}</option>
                <option value="conversion_diluted">{zh ? "不扣期权 ÷ 稀释股数" : "No Deduct ÷ Diluted"}</option>
              </select>
            </div>
          </div>
        </div>

        {/* Card 4: Working Capital in Days & OLLEV */}
        <div className="panel working-capital" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 16 }}>
              {zh ? "营运资金天数与经营负债杠杆" : "Working Capital in Days & OLLEV"}
            </div>
            {showResults && output.workingCapital.isNegativeWorkingCapital && (
              <span className="tag">
                {zh ? "净营运资金为负" : "Negative net working capital"}
              </span>
            )}
          </div>
          <p style={{ fontSize: 12, color: "var(--muted)" }}>
            {zh ? "按 365 天及平均余额估算。以收入、营业成本近似赊销和赊购。净营运天数按收入折算，含预收款。" : "365 days and average balances. Sales and COGS proxy for credit sales and purchases. Net WC days use revenue, including advances."}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(132px, 1fr))", gap: 8 }}>
            {WC_FIELDS.map(([key, labelZh, labelEn]) => (
              <label className="field-label" key={key}>
                <span>{zh ? labelZh : labelEn} ({cur}M)</span>
                <input type="number" className="input" min={key === "netOperatingAssets" ? undefined : 0} step="any"
                  value={draft.workingCapital[key] ?? ""} placeholder="—"
                  onChange={(e) => setDraft({ ...draft, workingCapital: { ...draft.workingCapital, [key]: e.target.value === "" ? null : Number(e.target.value) } })} />
              </label>
            ))}
          </div>
          {showResults && periods.some(([, value]) => value != null) &&
            <div className="wc-chart">
              {periods.map(([label, value, color]) =>
                <div key={label}><span>{label}</span>
                  <div className="wc-track">
                    {hasNegative && <i className="wc-zero" />}
                    {value != null && <i style={{background: color, width: Math.abs(value) / dayScale * (hasNegative ? 50 : 100) + "%",
                      ...(hasNegative && (value < 0 ? { right:"50%" } : { left:"50%" })) }} />}
                  </div>
                  <b style={{color}}>{fmtDays(value)}</b>
                </div>)}
            </div>}
          <div style={{ marginTop: 12, padding: 10, background: "var(--surface-2)", borderRadius: 8, display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12 }}>
            <span>{zh ? "预收天数" : "Deferred revenue"} <strong>{fmtDays(output.workingCapital.deferredRevenueDays)}</strong></span>
            <span>{zh ? "净营运天数（收入基准）" : "Net WC (sales basis)"} <strong>{fmtDays(output.workingCapital.netWorkingCapitalDays)}</strong></span>
            {showResults && output.workingCapital.ollev != null && <span>OLLEV <strong>{output.workingCapital.ollev}x</strong></span>}
          </div>
        </div>
      </div>

      {/* Row 4: Growth Decay Guardrails + Strategic M&A Exit Reality Check */}
      <div className="grid-2" style={{ gap: 16 }}>
        {/* Card 5: Growth Decay & Reinvestment */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>
            {zh ? "增长衰减规律与再投资率校验" : "Growth-Decay & Reinvestment Guardrails"}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <label className="field-label">{zh ? "5年后长期增速假设 (%)" : "Long-Term 5yr+ Growth (%)"}</label>
              <input type="number" className="input" value={draft.longTermGrowthPct ?? ""} onChange={(e) => setDraft({ ...draft, longTermGrowthPct: e.target.value === "" ? null : Number(e.target.value) })} />
            </div>
            <div>
              <label className="field-label">{zh ? "假设稳态 ROIC (%)" : "Assumed Steady ROIC (%)"}</label>
              <input type="number" className="input" value={draft.assumedRoicPct ?? ""} onChange={(e) => setDraft({ ...draft, assumedRoicPct: e.target.value === "" ? null : Number(e.target.value) })} />
            </div>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 10, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={draft.heavyIntangibleExpensing}
              onChange={(e) => setDraft({ ...draft, heavyIntangibleExpensing: e.target.checked })}
            />
            {zh ? "研发/品牌重度费用化（需注意账面 ROIC 高估，关注增量资本效率）" : "Heavy R&D / brand expensing (accounting ROIC may appear artificially high)"}
          </label>
          <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--surface-2)", fontSize: 12 }}>
            {zh ? "隐含所需再投资率 (g / ROIC)：" : "Implied Reinvestment Rate (g / ROIC): "}
            <strong>{showResults && output.growthGuardrails.requiredReinvestmentRatePct != null ? `${output.growthGuardrails.requiredReinvestmentRatePct}%` : "—"}</strong>
            {showResults && output.growthGuardrails.zeroReinvestmentFallacy && (
              <span style={{ color: "var(--warn)", marginLeft: 10 }}>
                {zh ? "零再投资谬误风险" : "Zero-Reinvestment Fallacy"}
              </span>
            )}
          </div>
        </div>

        {/* Card 6: Strategic M&A Exit & Synergy Reality Check */}
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 16 }}>
              {zh ? "并购退出与协同效应打折" : "Strategic M&A Exit & Synergy Reality Check"}
            </div>
            {showResults && output.maExit.verdict && <span
              className="tag"
              style={{
                background:
                  output.maExit.verdict === "value_creating"
                    ? "rgba(16,185,129,0.12)"
                    : output.maExit.verdict === "marginal"
                      ? "rgba(245,158,11,0.12)"
                      : "rgba(239,68,68,0.12)",
                color:
                  output.maExit.verdict === "value_creating"
                    ? "#1F7A5A"
                    : output.maExit.verdict === "marginal"
                      ? "#94590B"
                      : "#B4322F",
              }}
            >
              {output.maExit.verdict === "value_creating"
                ? (zh ? "净创造价值" : "Value Creating")
                : output.maExit.verdict === "marginal"
                  ? (zh ? "边际平衡" : "Marginal")
                  : (zh ? "价值毁灭风险" : "Value Destroying")}
            </span>}
          </div>
          <p style={{ fontSize: 12, color: "var(--muted)" }}>
            {zh ? "请统一按未付溢价前的独立价值计量。成本协同按 80%、收入协同按 45% 计入，再扣除协同合计的 15% 作为整合成本假设。" : "Use standalone value before premium as the denominator. Assumes 80% of cost synergies, 45% of revenue synergies and 15% integration cost on combined synergies."}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <div style={{ gridColumn: "1 / -1" }}>
              <label className="field-label">{zh ? "并购交易类型" : "M&A archetype"}</label>
              <select
                className="input"
                value={draft.maExit.archetype ?? ""}
                onChange={(e) => setDraft({ ...draft, maExit: { ...draft.maExit, archetype: (e.target.value || null) as FinancialForensicsInputDto["maExit"]["archetype"] } })}
              >
                <option value="">{zh ? "待核实" : "Unknown"}</option>
                <option value="accelerate_market_access">{zh ? "加速市场渠道准入" : "Accelerate Market Access"}</option>
                <option value="acquire_tech_or_skills">{zh ? "收购核心技术/研发能力" : "Acquire Tech / Skills"}</option>
                <option value="improve_target_ops">{zh ? "改善标的运营效率" : "Improve Target Ops"}</option>
                <option value="consolidate_excess_capacity">{zh ? "整合过剩产能" : "Consolidate Excess Capacity"}</option>
                <option value="industry_scalability">{zh ? "借行业规模化降本" : "Industry Scalability"}</option>
                <option value="pick_winners_early">{zh ? "早期锁定细分赢家" : "Pick Winners Early"}</option>
                <option value="rollup_fragmented">{zh ? "碎片市场 Roll-up 并购" : "Fragmented Roll-Up"}</option>
                <option value="transformational_merger">{zh ? "大型转型合并" : "Transformational Merger"}</option>
                <option value="influence_pricing">{zh ? "试图影响行业定价" : "Influence Pricing"}</option>
                <option value="buy_cheap">{zh ? "纯粹捡便宜" : "Buy Cheap"}</option>
              </select>
            </div>
            <div>
              <label className="field-label">{zh ? "宣称成本协同 (%)" : "Claimed Cost Syn (%)"}</label>
              <input type="number" className="input" value={draft.maExit.claimedCostSynergyPct ?? ""} onChange={(e) => setDraft({ ...draft, maExit: { ...draft.maExit, claimedCostSynergyPct: e.target.value === "" ? null : Number(e.target.value) } })} />
            </div>
            <div>
              <label className="field-label">{zh ? "宣称收入协同 (%)" : "Claimed Rev Syn (%)"}</label>
              <input type="number" className="input" value={draft.maExit.claimedRevenueSynergyPct ?? ""} onChange={(e) => setDraft({ ...draft, maExit: { ...draft.maExit, claimedRevenueSynergyPct: e.target.value === "" ? null : Number(e.target.value) } })} />
            </div>
            <div>
              <label className="field-label">{zh ? "假设收购溢价 (%)" : "Assumed Premium (%)"}</label>
              <input type="number" className="input" value={draft.maExit.assumedPremiumPct ?? ""} onChange={(e) => setDraft({ ...draft, maExit: { ...draft.maExit, assumedPremiumPct: e.target.value === "" ? null : Number(e.target.value) } })} />
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, paddingTop: 18, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={draft.maExit.startupReliesOnRollup}
                onChange={(e) => setDraft({ ...draft, maExit: { ...draft.maExit, startupReliesOnRollup: e.target.checked } })}
              />
              {zh ? "项目自身依赖 Roll-up 增长" : "Startup relies on Roll-Up"}
            </label>
          </div>
          <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--surface-2)", display: "flex", gap: 16, fontSize: 12 }}>
            <span>
              {zh ? "风险折价后净协同：" : "Risk-Adj Synergy: "}
              <strong>{showResults && output.maExit.riskAdjustedSynergyPct != null ? output.maExit.riskAdjustedSynergyPct + "%" : "—"}</strong>
            </span>
            <span>
              {zh ? "扣除溢价后净价值：" : "Net Value vs Premium: "}
              {!showResults || output.maExit.netValueCreatedPct == null ? "—" : <strong style={{ color: output.maExit.netValueCreatedPct < 0 ? "var(--danger)" : "var(--ok)" }}>
                {output.maExit.netValueCreatedPct > 0 ? "+" : ""}{output.maExit.netValueCreatedPct}%
              </strong>}
            </span>
          </div>
        </div>
      </div>
      </fieldset>
    </div>
  );
}
