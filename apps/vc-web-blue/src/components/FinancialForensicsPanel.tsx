import { ArrowRight, ArrowUpRight, Check, ChevronDown, Loader2, RefreshCw, Save } from "lucide-react";
import { formatNativeMoney } from "../text";
import { useCallback, useEffect, useState } from "react";
import {
  vcApi,
  type FinancialForensicsInputDto,
  type FinancialForensicsOutputDto,
  type FinancialForensicsResponseDto,
  type MoatSourceKeyDto,
} from "../api";
import type { Locale } from "../i18n";
import { arrBasisLabel, fmtMoneyM } from "../transaction-display";
import { LoadFailure } from "./LoadFailure";

interface FinancialForensicsPanelProps {
  onBack: () => void;
  onOpenSources?: () => void;
  onOpenValuation?: () => void;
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

type Sheet = FinancialForensicsOutputDto["alerts"][number]["module"] | "tornado";
type MetricRow = readonly [string, string, number?];
type ForensicNumber = number | null;

// Each row shares one zero and scale. Keep the labels in HTML, including on narrow screens.
function LedgerPlot({rows}: {rows:MetricRow[]}) {
  const magnitudes=rows.map(r=>r[2]??0);
  const start=Math.min(0,...magnitudes);
  const span=Math.max(0,...magnitudes)-start;
  return <dl className="fx-plot">
    {rows.map(([name,amount,val])=><div key={name}>
      <dt>{name}</dt>
      <dd>
        {val!=null && !!span && <span className="fx-rule" aria-hidden="true">
          <i style={{left:((Math.min(0,val)-start)/span)*100+"%",width:(Math.abs(val)/span)*100+"%"}} data-negative={val<0}/>
          <b style={{left:-start/span*100+"%"}}/>
        </span>}
        <strong>{amount}</strong>
      </dd>
    </div>)}
  </dl>;
}

function Drivers({output,zh}:{output:FinancialForensicsOutputDto;zh:boolean}) {
  const {bars,basePreMoney:base}=output.tornado;
  const [picked,setPicked]=useState("");
  const active=bars.find(b=>b.driverKey===picked)??bars[0];
  const min=Math.min(base,...bars.map(b=>b.lowPreMoney));
  const span=Math.max(base,...bars.map(b=>b.highPreMoney))-min;
  const pct=(n:number)=>(span?100*(n-min)/span:50)+"%";
  const money=(n:number)=>fmtMoneyM(n,output.currency);
  if (!active) return <p>{zh?"暂无可比较的估值情景。":"No valuation scenarios to compare."}</p>;
  return <div className="fx-drivers">
    <div className="fx-driver-label"><span>{zh?"VC 法倒推投前估值":"VC method · implied pre-money"}</span><strong>{money(base)}</strong></div>
    {bars.map(b=><button type="button" key={b.driverKey} aria-pressed={b===active} onClick={()=>setPicked(b.driverKey)}>
      <span>{zh?b.labelZh:b.labelEn}</span>
      <span className="fx-interval" aria-hidden="true">
        <i style={{left:pct(b.lowPreMoney), width:(span?100*(b.highPreMoney-b.lowPreMoney)/span:0)+"%"}}/>
        <b style={{left:pct(base)}}/>
      </span>
      <strong>{money(b.swing)}</strong>
    </button>)}
    <p>{zh?"按投前估值变化幅度排序。竖线为基准估值，选择一行查看区间。":"Ranked by valuation swing. The vertical mark shows the base case. Select a driver to inspect its range."}</p>
    <div className="fx-range" aria-live="polite">
      <strong>{zh?active.labelZh:active.labelEn}</strong>
      <b>{money(active.lowPreMoney)} – {money(active.highPreMoney)}</b>
    </div>
  </div>;
}

export function FinancialForensicsPanel({ dealId, locale, onBack, onOpenSources, onOpenValuation }: FinancialForensicsPanelProps) {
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

  const [page,setPage]=useState<Sheet>("commercial");
  const zh = locale === "zh";

  const load = useCallback(async () => {
    setLoading(true);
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
    if (!draft) return;
    setSaving(true);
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
        <div>{zh ? "正在加载财务穿透…" : "Loading financials…"}</div>
      </div>
    );
  }

  const toggleMoat = (key: MoatSourceKeyDto) => {
    const exists = draft.moat.selectedSources.includes(key);
    const next = exists
      ? draft.moat.selectedSources.filter((k) => k !== key)
      : [...draft.moat.selectedSources, key];
    setDraft({ ...draft, moat: { ...draft.moat, selectedSources: next } });
  };
  const t=(cn:string,en:string)=>zh?cn:en;
  const cur=output.currency;
  const fmtM=(n:ForensicNumber)=>fmtMoneyM(n,cur);
  const pct=(n:ForensicNumber)=>n==null?"—":n+"%";
  const days=(n:ForensicNumber)=>n==null?"—":n+t(" 天","d");
  const persisted=Boolean(basis?.persisted);
  const trial=!persisted&&showTrialCharts;
  const visible=persisted||trial;
  const dirty=JSON.stringify(draft)!==JSON.stringify(basis?.input);
  const blocked=loading||saving;
  const beforeLeaving=(change:()=>void)=>{
    if (!dirty||window.confirm(t("尚未保存输入。放弃修改并继续吗？","Discard unsaved edits and continue?"))) change();
  };
  const labels: Record<Sheet,string>={
    commercial:t("收入与增长","Revenue"),
    working_capital:t("营运资金","Working capital"),
    ev_bridge:t("股权价值","Equity bridge"),
    tornado:t("估值敏感性","Valuation drivers"),
    growth_decay:t("再投资","Reinvestment"),
    ma_exit:t("并购退出","M&A exit"),
    moat:t("竞争优势","Moat")
  };
  const prompts:Record<Sheet,[string,string]> = {
    commercial:[t("增长有多少来自现有业务？","How much growth is organic?"),t("用同一期间的损益表核对净收入，再从同比增速中剔除并购、汇率和会计口径变化。","Check net revenue against the income statement for the same period. Remove M&A, currency and accounting effects from reported growth.")],
    working_capital:[t("销售多久才能变成现金？","How long until sales turn into cash?"),t("从资产负债表核对往来款和存货。应收、预收按年营收折算，存货、应付按营业成本折算。","Match balances to the balance sheet. Receivables and deferred income use revenue, inventory and payables use cost of sales.")],
    ev_bridge:[t("普通股股东能分到多少？","What remains for shareholders?"),t("从独立估算的企业价值出发，加非经营资产，再扣债务等索取权。投前股权估值不能直接填作 EV。","Start with an independent operating EV. Add nonoperating assets and deduct claims. Pre-money equity value is already net of claims.")],
    tornado:[t("哪些假设最影响估值？","What moves the valuation?"),t("沿用估值页的 VC 法，逐一改变退出收入、倍数、失败率、稀释和年限，比较投前估值区间。","Vary exit ARR, multiple, failure rate, dilution and horizon individually, using the VC model from Valuation.")],
    growth_decay:[t("维持增长要投入多少利润？","What share of earnings must be reinvested?"),t("以长期增长率除以稳态 ROIC。核对研发和品牌支出的费用化政策，判断账面回报是否偏高。","Divide long-term growth by steady-state ROIC. Check whether expensed R&D and brand investment inflate reported returns.")],
    ma_exit:[t("协同收益能覆盖收购溢价吗？","Can synergies cover the premium?"),t("分别对照整合预算和销售计划，核实节约的成本与新增收入，再审阅溢价假设。","Check cost savings against the integration budget and incremental revenue against the sales plan. Then review the acquisition premium.")],
    moat:[t("优势能否支撑长期回报？","Which advantages can endure?"),t("用续费记录、同类报价和单位成本验证竞争优势。全国用户量无法单独证明本地履约效率。","Check renewals, comparable pricing and unit costs. National user counts alone cannot establish local delivery efficiency.")]
  };
  const {commercial:c,evBridge:ev,workingCapital:wc,growthGuardrails:g,maExit:exit,moat}=output;
  const stored=basis?.input??draft;
  const risk={low:t("低","Low"),medium:t("中","Medium"),high:t("高","High")};
  const metrics:Record<Sheet,[string,string,MetricRow[]]>={
    commercial:[t("有机同比增长","Organic growth YoY"),pct(c.organicGrowthPct),[
      [t("报表同比增长","Reported growth"),pct(stored.commercial.reportedGrowthPct),stored.commercial.reportedGrowthPct??undefined],
      [t("有机增长","Organic growth"),pct(c.organicGrowthPct),c.organicGrowthPct??undefined],
      [t("隐含抽佣率","Implied take rate"),pct(c.impliedTakeRatePct)],
      [t("竞争反击风险","Retaliation risk"),risk[c.retaliationRisk]]
    ]],
    working_capital:[t("净营运天数","Net working capital"),days(wc.netWorkingCapitalDays),[
      [t("应收账款 DSO","Receivables · DSO"),days(wc.dsoDays),wc.dsoDays??undefined],
      [t("存货 DIO","Inventory · DIO"),days(wc.dioDays),wc.dioDays??undefined],
      [t("应付账款 DPO","Payables · DPO"),days(wc.dpoDays),wc.dpoDays==null?undefined:-wc.dpoDays],
      [t("预收款","Deferred income"),days(wc.deferredRevenueDays),wc.deferredRevenueDays==null?undefined:-wc.deferredRevenueDays],
      [t("现金转换周期","Cash conversion cycle"),days(wc.cashConversionCycleDays)],
      [t("经营负债杠杆","Operating liability leverage"),wc.ollev==null?"—":wc.ollev+"×"]
    ]],
    ev_bridge:[t("隐含股权价值","Implied equity"),fmtM(ev.impliedEquityValue),[
      [t("经营性 EV","Operating EV"),fmtM(stored.evBridge.coreOperatingEv),stored.evBridge.coreOperatingEv],
      [t("非经营资产","Nonoperating assets"),"+"+fmtM(ev.totalNonoperatingAssets),ev.totalNonoperatingAssets],
      [t("非股权索取权","Nonequity claims"),"−"+fmtM(ev.totalNonequityClaims),-ev.totalNonequityClaims],
      [t("股权价值","Equity"),fmtM(ev.impliedEquityValue),ev.impliedEquityValue],
      [t("每股价值","Value per share"),ev.impliedValuePerShare==null?"—":cur+" "+ev.impliedValuePerShare.toFixed(2)],
      [t("索取权占 EV","Claims / EV"),pct(ev.hiddenClaimsRatioPct)]
    ]],
    growth_decay:[t("所需再投资率","Required reinvestment"),pct(g.requiredReinvestmentRatePct),[
      [t("长期增速","Long-term growth"),pct(stored.longTermGrowthPct),stored.longTermGrowthPct],
      [t("稳态 ROIC","Steady ROIC"),pct(stored.assumedRoicPct),stored.assumedRoicPct]
    ]],
    ma_exit:[t("扣除收购溢价后的净价值","Net value after premium"),pct(exit.netValueCreatedPct),[
      [t("风险调整后协同","Risk-adjusted synergy"),pct(exit.riskAdjustedSynergyPct),exit.riskAdjustedSynergyPct],
      [t("收购溢价","Acquisition premium"),pct(stored.maExit.assumedPremiumPct),stored.maExit.assumedPremiumPct],
      [t("净价值","Net value"),pct(exit.netValueCreatedPct),exit.netValueCreatedPct],
      [t("模型判断","Assessment"),exit.verdict==="value_creating"?t("创造价值","Value creating"):exit.verdict==="marginal"?t("接近平衡","Marginal"):t("价值受损","Value erosion")]
    ]],
    moat:[t("竞争优势强度","Moat strength"),{strong:t("强","Strong"),moderate:t("中","Moderate"),weak:t("弱","Weak")}[moat.moatStrength],[
      [t("定价优势","Pricing advantages"),moat.pricePremiumCount+" / 5",moat.pricePremiumCount],
      [t("成本优势","Cost advantages"),moat.costEfficiencyCount+" / 4",moat.costEfficiencyCount],
      [t("网络效应","Network effects"),moat.hasNetworkEconomies?t("已选择","Selected"):t("未选择","Unselected")]
    ]],
    tornado:["","",[]]
  };
  const [prompt,note]=prompts[page];
  const question=page==="commercial"&&!visible?t("净收入的依据是什么？","What supports net revenue?"):prompt;
  const [measure,value,rows]=metrics[page];
  const arr=basis?.arrBasis;
  const fx=arr?.kind==="fx_missing";
  const hasArr=arr&&arr.kind!=="assumption"&&basis?.currentArr!=null;
  const original=arr?.originalAmount==null?null:formatNativeMoney(arr.originalAmount,arr.originalCurrency,zh);
  const metric=arr?.metric==="revenue"?t("营业收入","Revenue"):arr?.metric==="mrr"?"MRR × 12":"ARR";
  const sourceName=fx?t("材料披露","Disclosed"):t("估值采用","Valuation");
  const money=t(cur+" 百万",cur+" M");
  const mapNumber=(label:string,n:ForensicNumber,set:(v:number|null)=>void,suffix=money,optional=false)=>(
    <label className="fx-field" key={label}>
      <span>{label}</span>
      <span><input type="number" step="any" inputMode="decimal" value={n??""} aria-label={label}
        placeholder={optional?t("可选","Optional"):"—"}
        onChange={e=>set(e.currentTarget.value===""?null:Number(e.currentTarget.value))}/>
        <small>{suffix}</small></span>
    </label>
  );
  const business=draft.commercial;
  const commercialField=(name:keyof Pick<FinancialForensicsInputDto["commercial"],"netRevenue"|"gmv"|"reportedGrowthPct"|"maImpactPct"|"fxImpactPct"|"accountingImpactPct">,label:string,suffix:string,nullable=false)=>
    mapNumber(label,business[name],n=>setDraft({...draft,commercial:{...business,[name]:nullable?n:n??0}}),suffix,nullable);
  const evField=(name:Exclude<keyof FinancialForensicsInputDto["evBridge"],"shareCountMethod">,label:string,shares=false)=>
    mapNumber(label,draft.evBridge[name],n=>setDraft({...draft,evBridge:{...draft.evBridge,[name]:shares?(n||1):(n??0)}}),shares?t("百万股","M shares"):money);
  const wcField=(name:keyof FinancialForensicsInputDto["workingCapital"],label:string,nullable=false)=>
    mapNumber(label,draft.workingCapital[name],n=>setDraft({...draft,workingCapital:{...draft.workingCapital,[name]:nullable?n:n??0}}),money,nullable);
  const maField=(name:"claimedCostSynergyPct"|"claimedRevenueSynergyPct"|"assumedPremiumPct",label:string)=>
    mapNumber(label,draft.maExit[name],n=>setDraft({...draft,maExit:{...draft.maExit,[name]:n??0}}),"%");
  const pp=t("百分点","pp");
  const evidence=onOpenSources&&<button type="button" disabled={blocked} onClick={()=>beforeLeaving(onOpenSources)}>{t("核查原文","Open sources")} <ArrowUpRight size={14}/></button>;
  const valuation=onOpenValuation&&<button type="button" disabled={blocked} onClick={()=>beforeLeaving(onOpenValuation)}>{fx?t("去估值页补汇率","Set exchange rate"):t("查看估值假设","Review valuation")} <ArrowUpRight size={14}/></button>;
  const pages=Object.keys(labels) as Sheet[];
  const scenario=(label:string)=>zh?label.replace(/ yrs?$/, " 年"):label;
  const alerts=output.alerts.filter(item=>item.module===page);
  const trialControl=!persisted&&<button type="button" className="fx-trial" aria-pressed={trial} onClick={()=>setShowTrialCharts(!trial)}>
    {trial?t("收起试算","Hide trial"):t("查看默认假设试算","Preview model defaults")} <ArrowRight size={14}/>
  </button>;
  const unresolved=arr?.kind==="unverified_conflict"||(arr&&"settled" in arr&&arr.settled==="unverified_conflict");
  const basisNote=fx
    ? (unresolved?t("材料口径有冲突。","Sources disagree. "):"")+
      (metric==="ARR"
        ? t("ARR 尚未换算为"+cur+"，不能直接代入净收入。","ARR has not been converted to "+cur+". Check net revenue separately.")
        :t("缺少汇率，请在估值页补充。","Set an exchange rate in Valuation."))
    : arrBasisLabel(arr,zh);
  return (
    <div className="lens-forensics finance-paper" data-dirty={dirty}>
      <header className="finance-head">
        <h2>{t("财务穿透","Financial forensics")}</h2>
        <div className="fx-actions">
          <button type="button" className="btn-secondary" title={t("重新载入","Reload")} aria-label={t("重新载入","Reload")} disabled={blocked} onClick={()=>beforeLeaving(()=>void load())}><RefreshCw size={14}/><span>{t("重置","Reload")}</span></button>
          <button type="button" className="btn-primary" onClick={()=>void handleSave()} disabled={blocked}>
            {saving?<Loader2 size={14} className="spin"/>:savedToast&&!dirty?<Check size={14}/>:<Save size={14}/>}
            {savedToast&&!dirty?t("已保存","Saved"):t("保存并重算","Save & recalculate")}
          </button>
        </div>
      </header>
      {loadError&&<LoadFailure error={loadError.error} locale={locale} retry={()=>void load()} onBack={onBack} updatedAt={updatedAt}/>}
      {error&&<div role="alert" className="fx-error">{error}</div>}
      <nav className="fx-topics" aria-label={t("财务核查项目","Analysis topics")}>
        {pages.map(key=>{
          const count=visible?output.alerts.filter(a=>a.module===key).length:0;
          return <button type="button" data-module={key} key={key} aria-pressed={key===page}
            onClick={()=>setPage(key)}>{labels[key]}{count>0&&<small>{count}</small>}</button>
        })}
      </nav>
      <div className="fx-status" role="status">
        <span data-attention={dirty||!persisted}>
          {dirty?t("修改未保存，结果仍按修改前的输入显示。","Unsaved edits. Results use the previous inputs."):
           persisted?t("已保存，未调整的预填数仍属假设。","Saved. Untouched defaults remain assumptions."):
           trial?t("试算中 · 以下结果使用预填假设。","Preview · results use default assumptions."):
           t("尚未保存 · 预填数来自模型，需按原文核实。","Unsaved · check default figures against the source documents.")}
        </span>
        {trialControl}
        {persisted&&<span>{output.alerts.length?t("待复核 "+output.alerts.length+" 项",output.alerts.length+" checks to review"):t("当前输入未触发提示","No issues flagged for these inputs")}</span>}
      </div>
      <div className="fx-sheet" data-sheet={page}>
        <section className="fx-analysis">
          <h3>{question}</h3>
          {page==="commercial"&&!visible&&<div className="fx-crosscheck">
            <div>
              <span>{hasArr||fx?sourceName+" · "+metric:t("收入基数","Revenue basis")}</span>
              <strong>{fx?original??"—":hasArr?fmtM(basis!.currentArr!):t("待核实","Unconfirmed")}</strong>
            </div>
            <span className="fx-break" aria-hidden="true"><i/><b>{fx?t("缺汇率","No FX"):"·"}</b><i/></span>
            <div><span>{t("本页净收入","Net revenue")} · {dirty?t("草稿","Draft"):t("预填","Default")}</span><strong>{fmtM(business.netRevenue)}</strong></div>
          </div>}
          {page==="commercial"&&<div className="fx-source">
            {visible&&<b>{fx?sourceName+" · "+metric+" "+(original??"—"):hasArr?sourceName+" · "+metric+" "+fmtM(basis!.currentArr!):t("收入基数","Revenue basis")}</b>}
            <p>{basisNote}</p>
            {fx&&arr?.citation&&<small>{arr.citation}</small>}
            {hasArr&&!fx&&persisted&&business.netRevenue!==basis?.currentArr&&<p>{t("当前净收入与估值页金额不同，请复核期间及口径。","Net revenue differs from the valuation input. Check the period and basis.")}</p>}
            <div className="fx-links">{valuation}{evidence}</div>
          </div>}
          {visible&&page!=="tornado"&&<>
            <div className="fx-measure"><span>{measure}</span><strong>{value}</strong></div>
            <LedgerPlot rows={rows}/>
            {page==="ev_bridge"&&<p>{t("按营收的 2% 预留经营现金","Operating cash reserved at 2% of revenue")} {fmtM(ev.operatingCashRequired)} · {t("超额现金","Excess cash")} {fmtM(ev.excessCash)} · {t("计入股数","Effective shares")} {ev.effectiveSharesM}M</p>}
            {page==="working_capital"&&wc.isNegativeWorkingCapital&&<p>{t("净营运天数为负，需核对供应商账期和预收安排。","Negative working capital days. Check supplier terms and prepayments.")}</p>}
            {page==="growth_decay"&&g.zeroReinvestmentFallacy&&<p>{t("长期增长假设与零再投资不一致。","Assumed growth is inconsistent with zero reinvestment.")}</p>}
          </>}
          {page==="tornado"&&visible&&<Drivers output={output} zh={zh}/>}
          <div className="fx-method">
            <h4>{t("核对方法","How to verify")}</h4>
            <p>{note}</p>
            {page!=="commercial"&&<div className="fx-links">{page==="tornado"?valuation:evidence}</div>}
          </div>
          {visible&&alerts.map(item=><details className="fx-warning" key={item.code} open={item.severity==="critical"||undefined}>
            <summary>{zh?item.titleZh:item.titleEn}<ChevronDown size={14}/></summary>
            <p>{zh?item.detailZh:item.detailEn}</p>
          </details>)}
        </section>
        <fieldset key={page} className="fx-ledger" disabled={blocked}>
          {page==="commercial"&&<>
            <h4>{t("收入基数","Revenue basis")}</h4>
            {commercialField("netRevenue",t("净收入","Net revenue"),money,true)}
            {commercialField("gmv","GMV / TPV",money,true)}
            <label className="fx-field"><span>{t("商业模式","Business model")}</span>
              <select value={business.businessModel} onChange={e=>setDraft({...draft,commercial:{...business,businessModel:e.target.value as typeof business.businessModel}})}>
                <option value="saas">{t("SaaS 订阅","SaaS / subscription")}</option>
                <option value="marketplace">{t("第三方平台","Marketplace (3P)")}</option>
                <option value="fintech_payments">{t("金融科技与支付","Fintech / payments")}</option>
                <option value="hybrid_1p_3p">{t("自营与平台混合","Hybrid 1P + 3P")}</option>
                <option value="hardware_other">{t("硬件及其他","Hardware / other")}</option>
              </select>
            </label>
            <h4>{t("同比增长拆分","Growth adjustments")}</h4>
            {commercialField("reportedGrowthPct",t("报表同比增长","Reported growth"),"%",true)}
            {commercialField("maImpactPct",t("并购贡献","M&A contribution"),pp)}
            {commercialField("fxImpactPct",t("汇率影响","Currency impact"),pp)}
            {commercialField("accountingImpactPct",t("会计与日历影响","Accounting / calendar"),pp)}
            <label className="fx-field"><span>{t("增长来源","Growth strategy")}</span>
              <select value={business.growthTactic} onChange={e=>setDraft({...draft,commercial:{...business,growthTactic:e.target.value as typeof business.growthTactic}})}>
                <option value="create_new_market">{zh ? "开创增量新市场 (高价值)" : "Create New Market (High Value)"}</option>
                <option value="expand_usage_or_new_customers">{zh ? "拓展新客/使用频次 (高价值)" : "Expand Usage / New Customers (High)"}</option>
                <option value="share_gain_fast_market">{zh ? "高增速市场抢份额 (中价值)" : "Share Gain in Fast Market (Medium)"}</option>
                <option value="bolt_on_ma">{zh ? "小型补强并购 (中价值)" : "Bolt-On M&A (Medium)"}</option>
                <option value="price_war_or_incremental_share">{zh ? "存量价格战/微创新 (低价值·高反击)" : "Price War / Share Grab (Low · High Risk)"}</option>
                <option value="large_ma">{zh ? "大型并购拉增长 (低价值)" : "Large M&A (Low Value)"}</option>
                <option value="pure_price_hike">{zh ? "纯涨价透支客户 (低价值)" : "Pure Price Hike (Low Value)"}</option>
              </select>
            </label>
          </>}
          {page==="working_capital"&&<>
            <h4>{t("损益表","Income statement")}</h4>
            {wcField("annualRevenue",t("年营收","Annual revenue"))}
            {wcField("annualCogs",t("营业成本","Cost of sales"))}
            <h4>{t("资产负债表","Balance sheet")}</h4>
            {wcField("accountsReceivable",t("应收账款","Receivables"))}
            {wcField("inventory",t("存货","Inventory"))}
            {wcField("accountsPayable",t("应付账款","Payables"))}
            {wcField("deferredRevenue",t("预收与递延收入","Deferred revenue"))}
            <details><summary>{t("经营负债杠杆","Operating liability leverage")}<ChevronDown size={15}/></summary>
              {wcField("netOperatingAssets",t("净经营资产","Net operating assets"),true)}
              {wcField("operatingLiabilities",t("经营负债","Operating liabilities"),true)}
            </details>
          </>}
          {page==="ev_bridge"&&<>
            <h4>{t("经营价值与资产","Enterprise value and assets")}</h4>
            {evField("coreOperatingEv",t("经营性 EV","Operating EV"))}
            {evField("annualRevenue",t("年营收","Annual revenue"))}
            {evField("totalCash",t("账面现金","Total cash"))}
            {evField("nonconsolidatedInvestments",t("非并表投资","Nonconsolidated investments"))}
            {evField("nolTaxAssets",t("亏损抵税资产","Tax loss assets"))}
            <h4>{t("非股权索取权","Nonequity claims")}</h4>
            {evField("interestBearingDebt",t("有息债务","Interest-bearing debt"))}
            {evField("operatingLeaseLiabilities",t("经营租赁负债","Lease liabilities"))}
            {evField("contingentAndOtherClaims",t("或有负债与其他索取权","Contingent and other claims"))}
            {evField("noncontrollingInterests",t("少数股东权益","Noncontrolling interests"))}
            {evField("hybridOptionClaimsValue",t("期权与混合工具","Options and hybrids"))}
            <h4>{t("股数与稀释","Shares and dilution")}</h4>
            {evField("undilutedSharesM",t("未稀释股数","Basic shares"),true)}
            {evField("dilutedSharesM",t("完全稀释股数","Fully diluted shares"),true)}
            <label className="fx-field"><span>{t("期权处理","Option treatment")}</span>
              <select value={draft.evBridge.shareCountMethod} onChange={e=>setDraft({...draft,evBridge:{...draft.evBridge,shareCountMethod:e.target.value as typeof draft.evBridge.shareCountMethod}})}>
                <option value="option_deducted_undiluted">{zh ? "扣期权价值 ÷ 未稀释" : "Deduct Option ÷ Undiluted"}</option>
                <option value="conversion_diluted">{zh ? "不扣期权 ÷ 稀释股数" : "No Deduct ÷ Diluted"}</option>
              </select>
            </label>
          </>}
          {page==="tornado"&&<>
            <h4>{visible?t("输入情景对照","Input scenarios"):t("参数范围","Sensitivity ranges")}</h4>
            {output.tornado.bars.map(b=><div key={b.driverKey} className="fx-band-label">
              <span>{visible?(zh?b.labelZh:b.labelEn).split(" (")[0]:zh?b.labelZh:b.labelEn}</span>
              {visible&&<b>{scenario(b.lowLabel)} ↔ {scenario(b.highLabel)}</b>}
            </div>)}
            <p>{t("倒推投前估值不代表公司的融资报价。","The implied pre-money value is a model output, separate from the company's asking price.")}</p>
          </>}
          {page==="growth_decay"&&<>
            <h4>{t("稳态假设","Steady-state assumptions")}</h4>
            {mapNumber(t("五年后长期增速","Growth beyond year five"),draft.longTermGrowthPct,n=>setDraft({...draft,longTermGrowthPct:n??0}),"%")}
            {mapNumber(t("投入资本回报率","Return on invested capital"),draft.assumedRoicPct,n=>setDraft({...draft,assumedRoicPct:n??0}),"%")}
            <label className="fx-check"><input type="checkbox" checked={draft.heavyIntangibleExpensing} onChange={e=>setDraft({...draft,heavyIntangibleExpensing:e.target.checked})}/>{t("研发或品牌投入主要计入当期费用","R&D or brand expenditure is largely expensed")}</label>
          </>}
          {page==="ma_exit"&&<>
            <h4>{t("交易条件","Deal terms")}</h4>
            <label className="fx-field"><span>{t("并购目的","M&A rationale")}</span>
              <select value={draft.maExit.archetype} onChange={e=>setDraft({...draft,maExit:{...draft.maExit,archetype:e.target.value as typeof draft.maExit.archetype}})}>
                <option value="accelerate_market_access">{zh ? "加速市场渠道准入 (高胜率)" : "Accelerate Market Access (Proven)"}</option>
                <option value="acquire_tech_or_skills">{zh ? "收购核心技术/研发能力 (高胜率)" : "Acquire Tech / Skills (Proven)"}</option>
                <option value="improve_target_ops">{zh ? "改善标的运营效率 (高胜率)" : "Improve Target Ops (Proven)"}</option>
                <option value="consolidate_excess_capacity">{zh ? "整合过剩产能 (高胜率)" : "Consolidate Excess Capacity (Proven)"}</option>
                <option value="industry_scalability">{zh ? "借行业规模化降本 (高胜率)" : "Industry Scalability (Proven)"}</option>
                <option value="pick_winners_early">{zh ? "早期锁定细分赢家 (高胜率)" : "Pick Winners Early (Proven)"}</option>
                <option value="rollup_fragmented">{zh ? "碎片市场 Roll-up 并购 (低胜率)" : "Fragmented Roll-Up (Longer Odds)"}</option>
                <option value="transformational_merger">{zh ? "大型转型合并 (低胜率)" : "Transformational Merger (Longer Odds)"}</option>
                <option value="influence_pricing">{zh ? "试图影响行业定价 (低胜率)" : "Influence Pricing (Longer Odds)"}</option>
                <option value="buy_cheap">{zh ? "纯粹捡便宜 (低胜率)" : "Buy Cheap (Longer Odds)"}</option>
              </select>
            </label>
            {maField("claimedCostSynergyPct",t("预期成本协同","Expected cost synergy"))}
            {maField("claimedRevenueSynergyPct",t("预期收入协同","Expected revenue synergy"))}
            {maField("assumedPremiumPct",t("收购溢价","Acquisition premium"))}
            <label className="fx-check"><input type="checkbox" checked={draft.maExit.startupReliesOnRollup} onChange={e=>setDraft({...draft,maExit:{...draft.maExit,startupReliesOnRollup:e.target.checked}})}/>{t("项目依靠连续收购实现增长","Growth depends on a roll-up strategy")}</label>
          </>}
          {page==="moat"&&<>
            <h4>{t("优势来源","Sources of advantage")}</h4>
            <div className="fx-choices">{MOAT_OPTIONS.map(item=><label className="fx-check" key={item.key}>
              <input type="checkbox" checked={draft.moat.selectedSources.includes(item.key)} onChange={()=>toggleMoat(item.key)}/>
              {zh?item.labelZh:item.labelEn}</label>)}</div>
            <h4>{t("网络与规模证据","Network and scale evidence")}</h4>
            {(["claimsNetworkEffect","hasTwoSidedValueProof","claimsNationalScale","fulfillmentIsLocal"] as const).map((key,i)=><label key={key} className="fx-check">
              <input type="checkbox" checked={draft.moat[key]} onChange={e=>setDraft({...draft,moat:{...draft.moat,[key]:e.target.checked}})}/>
              {[t("材料宣称有网络效应","Deck claims network effects"),t("有双边价值提升的实证","Evidence supports gains on both sides"),t("材料强调全国规模","Deck cites national scale"),t("履约效率取决于当地密度","Fulfillment depends on local density")][i]}
            </label>)}
          </>}
        </fieldset>
      </div>
    </div>
  );
}
