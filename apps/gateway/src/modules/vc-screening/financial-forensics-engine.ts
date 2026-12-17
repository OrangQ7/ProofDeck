/**
 * ProofDeck IFTE0012 Financial Forensics & Business Economics Engine
 *
 * Pure, deterministic, zero-DB financial analysis module covering 6 non-overlapping
 * institutional capabilities distilled from Financial Analysis (McKinsey Valuation + Penman):
 * 1. Commercial Model (GMV / Take Rate / 1P vs 3P) & Organic Growth Strip-Out (FX / M&A / Accounting)
 * 2. 10-Source Competitive Advantage (Moat) Verifier & Growth Hierarchy (Competitor Retaliation Risk)
 * 3. EV -> Equity Value Bridge (Nonoperating Assets & Nonequity Claims + Anti-Double-Count Lock)
 * 4. Working Capital in Days (DSO/DIO/DPO/Deferred Rev) & Operating Liability Leverage (OLLEV)
 * 5. VCM Tornado Sensitivity Chart & Growth-Decay / Reinvestment Guardrails
 * 6. Strategic M&A Exit & Synergy Reality Check (6 Value-Creating Archetypes vs 4 Longer-Odds)
 */

import { evaluateValuationModel, type ValuationModelInput } from "./valuation-engine.js";

export type GrowthHierarchyTier = "high_value" | "medium_value" | "low_value";
export type ShareCountMethod = "option_deducted_undiluted" | "conversion_diluted";

export interface CommercialModelInput {
  businessModel: "saas" | "marketplace" | "fintech_payments" | "hybrid_1p_3p" | "hardware_other" | null;
  /** Gross Merchandise Value or Total Payment Volume (currency M) */
  gmv: number | null;
  /** Net Revenue (currency M) */
  netRevenue: number | null;
  /** Share of revenue from 3P high-margin marketplace/platform (0..1) */
  threePRevenueShare: number | null;
  /** Reported YoY revenue growth (%) */
  reportedGrowthPct: number | null;
  /** FX / currency tailwind (+) or headwind (-) in percentage points */
  fxImpactPct: number | null;
  /** Inorganic M&A contribution in percentage points */
  maImpactPct: number | null;
  /** Accounting policy / 53-week calendar distortion in percentage points */
  accountingImpactPct: number | null;
  /** Volume growth % (customers / orders) */
  volumeGrowthPct: number | null;
  /** Price / mix growth % (AOV / ARPU) */
  priceMixGrowthPct: number | null;
  /** Primary growth tactic */
  growthTactic:
    | "create_new_market"
    | "expand_usage_or_new_customers"
    | "share_gain_fast_market"
    | "bolt_on_ma"
    | "price_war_or_incremental_share"
    | "large_ma"
    | "pure_price_hike" | null;
}

export type MoatSourceKey =
  | "innovative_product"
  | "quality"
  | "brand"
  | "customer_lock_in"
  | "rational_price_discipline"
  | "innovative_business_method"
  | "unique_resources"
  | "local_economies_of_scale"
  | "scalable_product_process"
  | "network_economies";

export interface MoatClaimInput {
  selectedSources: MoatSourceKey[];
  claimsNetworkEffect: boolean;
  hasTwoSidedValueProof: boolean;
  claimsNationalScale: boolean;
  fulfillmentIsLocal: boolean;
}

export interface EvToEquityBridgeInput {
  /** Core operating enterprise value (currency M) */
  coreOperatingEv: number | null;
  /** Annual revenue (currency M, used for 2% operating cash rule of thumb) */
  annualRevenue: number | null;
  /** Total balance sheet cash & marketable securities (currency M) */
  totalCash: number | null;
  /** Market value of nonconsolidated equity investments (currency M) */
  nonconsolidatedInvestments: number | null;
  /** PV of Tax Loss Carryforwards / NOLs (currency M) */
  nolTaxAssets: number | null;
  /** Traditional interest-bearing debt (currency M) */
  interestBearingDebt: number | null;
  /** Operating lease liabilities (currency M) */
  operatingLeaseLiabilities: number | null;
  /** Contingent / litigation / restructuring / unfunded pension liabilities (currency M) */
  contingentAndOtherClaims: number | null;
  /** Noncontrolling / minority interests in subsidiaries (currency M) */
  noncontrollingInterests: number | null;
  /** Option-priced value of employee stock options & convertible debt (currency M) */
  hybridOptionClaimsValue: number | null;
  /** Undiluted basic shares (M) */
  undilutedSharesM: number | null;
  /** Fully diluted shares (M) */
  dilutedSharesM: number | null;
  /** Accounting discipline lock: never subtract option value AND divide by diluted shares */
  shareCountMethod: ShareCountMethod;
}

export interface WorkingCapitalInput {
  annualRevenue: number | null;
  annualCogs: number | null;
  accountsReceivable: number | null;
  inventory: number | null;
  accountsPayable: number | null;
  deferredRevenue: number | null;
  /** Net operating assets (OA - OL) if known; otherwise approximated */
  netOperatingAssets: number | null;
  /** Total operating liabilities (AP + Deferred Rev + Accrued) */
  operatingLiabilities: number | null;
}

export interface MaExitCheckInput {
  archetype:
    | "improve_target_ops"
    | "consolidate_excess_capacity"
    | "accelerate_market_access"
    | "acquire_tech_or_skills"
    | "industry_scalability"
    | "pick_winners_early"
    | "rollup_fragmented"
    | "influence_pricing"
    | "transformational_merger"
    | "buy_cheap" | null;
  /** Claimed cost synergies as % of standalone value before premium */
  claimedCostSynergyPct: number | null;
  /** Claimed revenue synergies as % of standalone value before premium */
  claimedRevenueSynergyPct: number | null;
  /** Target acquisition premium (%) */
  assumedPremiumPct: number | null;
  /** Whether the startup's own growth story relies on roll-up M&A */
  startupReliesOnRollup: boolean;
}

export interface FinancialForensicsInput {
  currency: string;
  commercial: CommercialModelInput;
  moat: MoatClaimInput;
  evBridge: EvToEquityBridgeInput;
  workingCapital: WorkingCapitalInput;
  maExit: MaExitCheckInput;
  /** Optional 5yr+ terminal/long-term growth % and assumed ROIC % for decay & reinvestment check */
  longTermGrowthPct: number | null;
  assumedRoicPct: number | null;
  heavyIntangibleExpensing: boolean;
  /** True until inputs saved by older versions have been reviewed for seeded defaults. */
  legacyReviewRequired?: boolean;
}

export interface TornadoBar {
  driverKey: string;
  labelZh: string;
  labelEn: string;
  basePreMoney: number;
  lowPreMoney: number;
  highPreMoney: number;
  swing: number;
  lowLabel: string;
  highLabel: string;
}

export interface ForensicsAlert {
  severity: "critical" | "warning" | "info";
  code: string;
  module: "commercial" | "moat" | "ev_bridge" | "working_capital" | "growth_decay" | "ma_exit";
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
}

export interface FinancialForensicsOutput {
  currency: string;
  commercial: {
    impliedTakeRatePct: number | null;
    organicGrowthPct: number | null;
    distortionGapPct: number | null;
    growthHierarchyTier: GrowthHierarchyTier | null;
    retaliationRisk: "low" | "medium" | "high" | null;
    onePThreePMixed: boolean;
  };
  moat: {
    pricePremiumCount: number;
    costEfficiencyCount: number;
    hasNetworkEconomies: boolean;
    moatStrength: "strong" | "moderate" | "weak" | null;
    fakeNetworkEffectFlag: boolean;
    localScaleMismatchFlag: boolean;
  };
  evBridge: {
    operatingCashRequired: number | null;
    excessCash: number | null;
    totalNonoperatingAssets: number | null;
    totalEnterpriseValue: number | null;
    totalNonequityClaims: number | null;
    impliedEquityValue: number | null;
    effectiveSharesM: number | null;
    impliedValuePerShare: number | null;
    doubleCountPrevented: boolean;
    hiddenClaimsRatioPct: number | null;
  };
  workingCapital: {
    dsoDays: number | null;
    dioDays: number | null;
    dpoDays: number | null;
    deferredRevenueDays: number | null;
    cashConversionCycleDays: number | null;
    netWorkingCapitalDays: number | null;
    ollev: number | null;
    isNegativeWorkingCapital: boolean;
  };
  tornado: {
    basePreMoney: number | null;
    bars: TornadoBar[];
    topDriversForDd: string[];
  };
  growthGuardrails: {
    requiredReinvestmentRatePct: number | null;
    exceedsEmpiricalDecay: boolean;
    zeroReinvestmentFallacy: boolean;
    intangibleExpensingNote: boolean;
  };
  maExit: {
    isValueCreatingArchetype: boolean | null;
    riskAdjustedSynergyPct: number | null;
    netValueCreatedPct: number | null;
    verdict: "value_creating" | "marginal" | "value_destroying" | null;
  };
  alerts: ForensicsAlert[];
}

export const MOAT_CATALOG: Array<{
  key: MoatSourceKey;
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

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function buildDefaultForensicsInput(params: {
  currency?: string;
  askingPreMoney?: number;
  currentArr?: number | null;
  sector?: string | null;
}): FinancialForensicsInput {
  const currency = params.currency?.trim() || "USD";
  // An equity ask is not operating EV; contracted ARR is not annual net revenue.
  // Neither is a source for the balance sheet, share count or sector economics.
  const sec = (params.sector ?? "").toLowerCase();
  const isMarket = sec.includes("market") || sec.includes("commerce") || sec.includes("pay") || sec.includes("fintech");

  return {
    currency,
    commercial: {
      businessModel: isMarket ? "marketplace" : null,
      gmv: null,
      netRevenue: null,
      threePRevenueShare: null,
      reportedGrowthPct: null,
      fxImpactPct: null,
      maImpactPct: null,
      accountingImpactPct: null,
      volumeGrowthPct: null,
      priceMixGrowthPct: null,
      growthTactic: null,
    },
    moat: {
      selectedSources: [],
      claimsNetworkEffect: false,
      hasTwoSidedValueProof: false,
      claimsNationalScale: false,
      fulfillmentIsLocal: false,
    },
    evBridge: {
      coreOperatingEv: null,
      annualRevenue: null,
      totalCash: null,
      nonconsolidatedInvestments: null,
      nolTaxAssets: null,
      interestBearingDebt: null,
      operatingLeaseLiabilities: null,
      contingentAndOtherClaims: null,
      noncontrollingInterests: null,
      hybridOptionClaimsValue: null,
      undilutedSharesM: null,
      dilutedSharesM: null,
      shareCountMethod: "option_deducted_undiluted",
    },
    workingCapital: {
      annualRevenue: null,
      annualCogs: null,
      accountsReceivable: null,
      inventory: null,
      accountsPayable: null,
      deferredRevenue: null,
      netOperatingAssets: null,
      operatingLiabilities: null,
    },
    maExit: {
      archetype: null,
      claimedCostSynergyPct: null,
      claimedRevenueSynergyPct: null,
      assumedPremiumPct: null,
      startupReliesOnRollup: false,
    },
    longTermGrowthPct: null,
    assumedRoicPct: null,
    heavyIntangibleExpensing: false,
  };
}

export function computeVcmTornado(valuationInput: ValuationModelInput): {
  basePreMoney: number | null;
  bars: TornadoBar[];
  topDriversForDd: string[];
} {
  const baseOut = evaluateValuationModel(valuationInput);
  const basePre = baseOut.vcm.impliedPreMoney;
  if (basePre == null) return {basePreMoney:null, bars:[], topDriversForDd:[]};
  const v = valuationInput.vcm;

  const tests: Array<{
    driverKey: string;
    labelZh: string;
    labelEn: string;
    lowInput: ValuationModelInput;
    highInput: ValuationModelInput;
    lowLabel: string;
    highLabel: string;
  }> = [
    {
      driverKey: "exit_metric",
      labelZh: "退出年指标 (±20%)",
      labelEn: "Exit metric (±20%)",
      lowInput: { ...valuationInput, vcm: { ...v, projectedExitMetric: v.projectedExitMetric * 0.8 } },
      highInput: { ...valuationInput, vcm: { ...v, projectedExitMetric: v.projectedExitMetric * 1.2 } },
      lowLabel: `${r2(v.projectedExitMetric * 0.8)}M`,
      highLabel: `${r2(v.projectedExitMetric * 1.2)}M`,
    },
    {
      driverKey: "exit_multiple",
      labelZh: "退出估值倍数 (±20%)",
      labelEn: "Exit Multiple (±20%)",
      lowInput: { ...valuationInput, vcm: { ...v, exitMultiple: Math.max(0.5, v.exitMultiple * 0.8) } },
      highInput: { ...valuationInput, vcm: { ...v, exitMultiple: Math.max(0.5, v.exitMultiple * 1.2) } },
      lowLabel: `${r2(Math.max(0.5, v.exitMultiple * 0.8))}x`,
      highLabel: `${r2(v.exitMultiple * 1.2)}x`,
    },
    {
      driverKey: "failure_rate",
      labelZh: "年化失败率 z (±4%pt)",
      labelEn: "Annual Failure Rate z (±4%pt)",
      lowInput: { ...valuationInput, vcm: { ...v, annualFailureRate: Math.min(0.95, v.annualFailureRate + 0.04) } },
      highInput: { ...valuationInput, vcm: { ...v, annualFailureRate: Math.max(0, v.annualFailureRate - 0.04) } },
      lowLabel: `${Math.round(Math.min(0.95, v.annualFailureRate + 0.04) * 100)}%`,
      highLabel: `${Math.round(Math.max(0, v.annualFailureRate - 0.04) * 100)}%`,
    },
    {
      driverKey: "future_dilution",
      labelZh: "后续累计稀释 (±10%pt)",
      labelEn: "Future Dilution (±10%pt)",
      lowInput: { ...valuationInput, vcm: { ...v, expectedFutureDilution: Math.min(0.90, v.expectedFutureDilution + 0.10) } },
      highInput: { ...valuationInput, vcm: { ...v, expectedFutureDilution: Math.max(0, v.expectedFutureDilution - 0.10) } },
      lowLabel: `${Math.round(Math.min(0.90, v.expectedFutureDilution + 0.10) * 100)}%`,
      highLabel: `${Math.round(Math.max(0, v.expectedFutureDilution - 0.10) * 100)}%`,
    },
    {
      driverKey: "exit_years",
      labelZh: "退出年限 T (±1 年)",
      labelEn: "Years to Exit T (±1 yr)",
      lowInput: { ...valuationInput, vcm: { ...v, exitYears: v.exitYears + 1 } },
      highInput: { ...valuationInput, vcm: { ...v, exitYears: Math.max(1, v.exitYears - 1) } },
      lowLabel: `${v.exitYears + 1} yrs`,
      highLabel: `${Math.max(1, v.exitYears - 1)} yrs`,
    },
  ];

  const bars: TornadoBar[] = tests
    .flatMap((t): TornadoBar[] => {
      const lowPre = evaluateValuationModel(t.lowInput).vcm.impliedPreMoney;
      const highPre = evaluateValuationModel(t.highInput).vcm.impliedPreMoney;
      if (lowPre == null || highPre == null) return [];
      return [{
        driverKey: t.driverKey,
        labelZh: t.labelZh,
        labelEn: t.labelEn,
        basePreMoney: basePre,
        lowPreMoney: Math.min(lowPre, highPre),
        highPreMoney: Math.max(lowPre, highPre),
        swing: r2(Math.abs(highPre - lowPre)),
        lowLabel: lowPre <= highPre ? t.lowLabel : t.highLabel,
        highLabel: lowPre <= highPre ? t.highLabel : t.lowLabel,
      }];
    })
    .sort((a, b) => b.swing - a.swing);

  return {
    basePreMoney: basePre,
    bars,
    topDriversForDd: bars.slice(0, 2).map((b) => b.driverKey),
  };
}

export function evaluateFinancialForensics(
  input: FinancialForensicsInput,
  valuationInput: ValuationModelInput,
): FinancialForensicsOutput {
  if (input.legacyReviewRequired) {
    // Previous builds inserted funding asks, invented cash and illustrative shares.
    // Keep the saved values available for review without treating them as evidence.
    return evaluateFinancialForensics(buildDefaultForensicsInput({ currency: input.currency }), valuationInput);
  }
  const alerts: ForensicsAlert[] = [];

  // 1. Commercial Model (GMV vs Net Revenue / 1P vs 3P) & Organic Growth Strip-out
  const c = input.commercial;
  const impliedTakeRatePct =
    c.gmv != null && c.gmv > 0 && c.netRevenue != null && c.netRevenue >= 0
      ? r2((c.netRevenue / c.gmv) * 100)
      : null;

  const organicGrowthPct =
    c.reportedGrowthPct != null && c.fxImpactPct != null && c.maImpactPct != null && c.accountingImpactPct != null
      ? r2(c.reportedGrowthPct - c.fxImpactPct - c.maImpactPct - c.accountingImpactPct)
      : null;
  const distortionGapPct =
    c.reportedGrowthPct != null && organicGrowthPct != null
      ? r2(c.reportedGrowthPct - organicGrowthPct)
      : null;

  const onePThreePMixed =
    c.businessModel === "hybrid_1p_3p" ||
    (c.threePRevenueShare != null && c.threePRevenueShare > 0.05 && c.threePRevenueShare < 0.90);

  if (onePThreePMixed) {
    alerts.push({
      severity: "warning",
      code: "mixed_1p_3p_revenue",
      module: "commercial",
      titleZh: "1P 自营与 3P 平台收入混算提示",
      titleEn: "Mixed 1P Direct & 3P Marketplace Revenue",
      detailZh: "3P 撮合（高毛利轻资产）与 1P 自营（低毛利重库存）资本效率完全不同，估值必须分部拆开，切忌拿纯平台高倍数乘总营收。",
      detailEn: "3P marketplace (high margin, asset-light) and 1P retail (low margin, inventory-heavy) have distinct economics; value them separately.",
    });
  }
  if (impliedTakeRatePct != null && impliedTakeRatePct > 45) {
    alerts.push({
      severity: "warning",
      code: "take_rate_too_high",
      module: "commercial",
      titleZh: `隐含抽佣率异常偏高（${impliedTakeRatePct}%）`,
      titleEn: `Unusually High Implied Take Rate (${impliedTakeRatePct}%)`,
      detailZh: "抽佣率高于 45% 通常意味着把 1P 自营流水或代收代付履约费计入了净收入，或面临极高的商户/供给侧反噬风险。",
      detailEn: "Take rate >45% often signals 1P retail or pass-through fulfillment fees mixed into net revenue, or fragile supplier bargaining power.",
    });
  }
  if (distortionGapPct != null && distortionGapPct >= 15) {
    alerts.push({
      severity: "critical",
      code: "inorganic_growth_distortion",
      module: "commercial",
      titleZh: `表观增速被并购/汇率/会计变更虚增 ${distortionGapPct}%pt`,
      titleEn: `Reported Growth Inflated by ${distortionGapPct}%pt (FX / M&A / Accounting)`,
      detailZh: `表观增速 ${c.reportedGrowthPct}%，剥离干扰后真实有机增速仅 ${organicGrowthPct}%。估值预测必须基于有机增速。`,
      detailEn: `Reported growth is ${c.reportedGrowthPct}%, but true organic growth is ${organicGrowthPct}% after stripping non-organic distortions.`,
    });
  }

  let growthHierarchyTier: GrowthHierarchyTier | null = c.growthTactic ? "medium_value" : null;
  let retaliationRisk: "low" | "medium" | "high" | null = c.growthTactic ? "medium" : null;
  if (c.growthTactic === "create_new_market" || c.growthTactic === "expand_usage_or_new_customers") {
    growthHierarchyTier = "high_value";
    retaliationRisk = "low";
  } else if (c.growthTactic === "price_war_or_incremental_share" || c.growthTactic === "large_ma" || c.growthTactic === "pure_price_hike") {
    growthHierarchyTier = "low_value";
    retaliationRisk = "high";
    alerts.push({
      severity: "warning",
      code: "low_value_growth_high_retaliation",
      module: "commercial",
      titleZh: "低价值增长路径：高竞争反击风险",
      titleEn: "Low-Value Growth Tactic: High Competitor Retaliation Risk",
      detailZh: "靠存量价格战、微创新抢份额或纯涨价拉动增长极易触发巨头反击或客户流失，难以沉淀持久 ROIC。",
      detailEn: "Growth via price wars, incremental feature share-grab, or large M&A typically triggers incumbent retaliation and erodes ROIC.",
    });
  }

  // 2. 10-Source Competitive Advantage (Moat) Verifier
  const m = input.moat;
  const priceSet = new Set(MOAT_CATALOG.filter((x) => x.group === "price_premium").map((x) => x.key));
  const costSet = new Set(MOAT_CATALOG.filter((x) => x.group === "cost_efficiency").map((x) => x.key));
  const pricePremiumCount = m.selectedSources.filter((k) => priceSet.has(k)).length;
  const costEfficiencyCount = m.selectedSources.filter((k) => costSet.has(k)).length;
  const hasNetworkEconomies = m.selectedSources.includes("network_economies");

  const fakeNetworkEffectFlag = (m.claimsNetworkEffect || hasNetworkEconomies) && !m.hasTwoSidedValueProof;
  const localScaleMismatchFlag = m.claimsNationalScale && m.fulfillmentIsLocal;

  if (fakeNetworkEffectFlag) {
    alerts.push({
      severity: "warning",
      code: "fake_network_effect",
      module: "moat",
      titleZh: "网络效应依据待补充",
      titleEn: "Network-effect evidence pending",
      detailZh: "请核实新增用户是否能提升现有用户的使用价值，并记录双边网络效应的证据。",
      detailEn: "Check whether new users increase value for existing users and record supporting evidence.",
    });
  }
  if (localScaleMismatchFlag) {
    alerts.push({
      severity: "info",
      code: "local_vs_national_scale",
      module: "moat",
      titleZh: "规模经济错配：局部城市密度优先于全国总规模",
      titleEn: "Local Density Matters More Than National Scale",
      detailZh: "履约依赖本地网络/线下节点的业务，真正决定护城河的是单城/区域市占率，而非全国分散铺开的总流水。",
      detailEn: "For locally fulfilled businesses, city/regional density—not fragmented national GMV—drives unit economics and defensibility.",
    });
  }

  const totalMoat = pricePremiumCount + costEfficiencyCount + (hasNetworkEconomies && !fakeNetworkEffectFlag ? 2 : 0);
  const moatStrength = !m.selectedSources.length ? null : totalMoat >= 3 ? "strong" : totalMoat >= 1 ? "moderate" : "weak";

  // 3. EV -> Equity Value Bridge + Anti-Double-Count Lock
  const b = input.evBridge;
  const operatingCashRequired = b.annualRevenue == null ? null : b.annualRevenue * 0.02;
  const excessCash = b.totalCash === 0 ? 0 : b.totalCash != null && operatingCashRequired != null
    ? Math.max(0, b.totalCash - operatingCashRequired)
    : null;
  const totalNonoperatingAssets = excessCash != null && b.nonconsolidatedInvestments != null && b.nolTaxAssets != null
    ? excessCash + b.nonconsolidatedInvestments + b.nolTaxAssets : null;
  // Retain the API key for compatibility. This subtotal is EV + non-operating assets.
  const totalEnterpriseValue = b.coreOperatingEv != null && b.coreOperatingEv >= 0 && totalNonoperatingAssets != null
    ? b.coreOperatingEv + totalNonoperatingAssets : null;
  const diluted = b.shareCountMethod === "conversion_diluted";
  const hybridDeduction = diluted ? 0 : b.hybridOptionClaimsValue;
  const totalNonequityClaims = b.interestBearingDebt != null && b.operatingLeaseLiabilities != null
    && b.contingentAndOtherClaims != null && b.noncontrollingInterests != null && hybridDeduction != null
    ? b.interestBearingDebt + b.operatingLeaseLiabilities + b.contingentAndOtherClaims + b.noncontrollingInterests + hybridDeduction
    : null;
  // Keep full precision until presentation. A small share count must not be replaced with a floor.
  const impliedEquityValue = totalEnterpriseValue != null && totalNonequityClaims != null
    ? Math.max(0, totalEnterpriseValue - totalNonequityClaims) : null;
  const inconsistentDilution = diluted && b.dilutedSharesM != null && b.undilutedSharesM != null &&
    (b.dilutedSharesM < b.undilutedSharesM || (b.dilutedSharesM === b.undilutedSharesM && (b.hybridOptionClaimsValue ?? 0) > 0));
  const shares = diluted ? b.dilutedSharesM : b.undilutedSharesM;
  const effectiveSharesM = !inconsistentDilution && shares != null && shares > 0 ? shares : null;
  const impliedValuePerShare = impliedEquityValue != null && effectiveSharesM != null ? impliedEquityValue / effectiveSharesM : null;
  const hiddenClaimsRatioPct = b.coreOperatingEv != null && b.coreOperatingEv > 0 && totalNonequityClaims != null
    ? r2(totalNonequityClaims / b.coreOperatingEv * 100) : null;

  if (inconsistentDilution) {
    alerts.push({
      severity: "warning",
      code: "option_dilution_inconsistency",
      module: "ev_bridge",
      titleZh: "期权稀释股数与索取权口径可能不一致（待核实）",
      titleEn: "Option Dilution Share Count Consistency Check",
      detailZh: "当前选择了「稀释股数法」但稀释股数未大于基础股数，且存在期权/混合工具。请核对库藏股法（TSM）稀释股数与行权现金流入是否一致。",
      detailEn: "Diluted share method selected, but diluted shares do not exceed basic shares despite outstanding options. Verify TSM share dilution & exercise proceeds.",
    });
  }

  if (hiddenClaimsRatioPct != null && hiddenClaimsRatioPct >= 25) {
    alerts.push({
      severity: "warning",
      code: "heavy_nonequity_claims",
      module: "ev_bridge",
      titleZh: `非股权索取权占 EV 比例高达 ${hiddenClaimsRatioPct}%`,
      titleEn: `Heavy Nonequity Claims (${hiddenClaimsRatioPct}% of EV)`,
      detailZh: "债务、经营租赁、或有负债、少数股东权益或期权索取权显著侵蚀普通股价值，谈判必须以 Equity Value 而非 EV 锚定。",
      detailEn: "Debt, leases, contingent liabilities, NCI, or hybrid claims absorb a large share of EV. Anchor pricing on Equity Value, not EV.",
    });
  }

  // 4. Working Capital in Days & OLLEV
  const wc = input.workingCapital;
  const days = (amount: number | null, annualBase: number | null) =>
    amount != null && annualBase != null && annualBase > 0 ? (amount / annualBase) * 365 : null;
  const dsoDays = days(wc.accountsReceivable, wc.annualRevenue);
  const dioDays = days(wc.inventory, wc.annualCogs);
  const dpoDays = days(wc.accountsPayable, wc.annualCogs);
  const deferredRevenueDays = days(wc.deferredRevenue, wc.annualRevenue);
  const cashConversionCycleDays = dsoDays != null && dioDays != null && dpoDays != null
    ? r2(dsoDays + dioDays - dpoDays) : null;
  // Net working capital days use a single sales denominator, unlike CCC.
  const nwc = wc.accountsReceivable != null && wc.inventory != null && wc.accountsPayable != null && wc.deferredRevenue != null
    ? wc.accountsReceivable + wc.inventory - wc.accountsPayable - wc.deferredRevenue : null;
  const netDays = days(nwc, wc.annualRevenue);
  const netWorkingCapitalDays = netDays == null ? null : r2(netDays);
  const isNegativeWorkingCapital = nwc != null && nwc < 0;
  const ollev = wc.netOperatingAssets != null && wc.netOperatingAssets !== 0 && wc.operatingLiabilities != null
    ? r2(wc.operatingLiabilities / wc.netOperatingAssets) : null;

  if (dsoDays != null && dsoDays > 90) {
    alerts.push({
      severity: "warning",
      code: "high_dso_cash_drag",
      module: "working_capital",
      titleZh: `应收账款周期偏长（DSO = ${dsoDays} 天，默认筛查基准 90 天）`,
      titleEn: `Long Receivable Collection Cycle (DSO = ${dsoDays}d vs 90d default heuristic)`,
      detailZh: "90 天为通用默认筛查基准（B2G/大型政企账期可能合理高于此值）。请结合行业惯例核实客户议价权与收入确认政策。",
      detailEn: "90 days is a configurable default heuristic (enterprise/gov contracts may legitimately run longer). Verify against sector norms & revenue recognition.",
    });
  }

  // 5. Tornado Sensitivity Chart + Growth Decay & Reinvestment Guardrails
  const tornado = computeVcmTornado(valuationInput);
  const requiredReinvestmentRatePct =
    input.assumedRoicPct != null && input.longTermGrowthPct != null && input.assumedRoicPct > 0 ? r2((input.longTermGrowthPct / input.assumedRoicPct) * 100) : null;
  const exceedsEmpiricalDecay = input.longTermGrowthPct != null && input.longTermGrowthPct > 20;
  const zeroReinvestmentFallacy = input.longTermGrowthPct != null && input.assumedRoicPct != null && input.longTermGrowthPct > 5 && input.assumedRoicPct > 150;

  if (exceedsEmpiricalDecay) {
    alerts.push({
      severity: "warning",
      code: "growth_decay_violation",
      module: "growth_decay",
      titleZh: `长期增速假设超过模型筛查阈值（${input.longTermGrowthPct}%）`,
      titleEn: `Long-Term Growth (${input.longTermGrowthPct}%) Exceeds Screening Threshold`,
      detailZh: "模型按 20% 提醒复核。请检查远期收入增长所需的市场规模、增量资本和再投资计划。",
      detailEn: "The model flags long-term growth above 20%. Check market size, capital requirements and reinvestment plans.",
    });
  }

  // 6. Strategic M&A Exit & Synergy Reality Check
  const ma = input.maExit;
  const valueCreatingArchetypes = new Set([
    "improve_target_ops",
    "consolidate_excess_capacity",
    "accelerate_market_access",
    "acquire_tech_or_skills",
    "industry_scalability",
    "pick_winners_early",
  ]);
  const isValueCreatingArchetype = ma.archetype ? valueCreatingArchetypes.has(ma.archetype) : null;
  // Empirical haircut from McKinsey M&A research: 80% realization on cost synergies, 45% on revenue synergies, minus ~15% integration cost drag
  const riskAdjustedSynergyPct = ma.claimedCostSynergyPct == null || ma.claimedRevenueSynergyPct == null ? null : r2(
    Math.max(0, ma.claimedCostSynergyPct * 0.80 + ma.claimedRevenueSynergyPct * 0.45 - (ma.claimedCostSynergyPct + ma.claimedRevenueSynergyPct) * 0.15),
  );
  const netValueCreatedPct = riskAdjustedSynergyPct != null && ma.assumedPremiumPct != null ? r2(riskAdjustedSynergyPct - ma.assumedPremiumPct) : null;
  const maVerdict = netValueCreatedPct == null ? null :
    netValueCreatedPct >= 5 ? "value_creating" : netValueCreatedPct >= -5 ? "marginal" : "value_destroying";

  if (isValueCreatingArchetype === false || ma.startupReliesOnRollup) {
    alerts.push({
      severity: "warning",
      code: "longer_odds_ma_strategy",
      module: "ma_exit",
      titleZh: ma.startupReliesOnRollup ? "Roll-up 并购整合策略高执行风险" : "低胜率 M&A 退出/并购原型",
      titleEn: ma.startupReliesOnRollup ? "Roll-Up M&A Strategy High Execution Risk" : "Longer-Odds M&A Archetype",
      detailZh: "碎片市场 Roll-up 与大型转型并购执行风险较高；协同折扣（默认成本 80% / 收入 45% / 整合损耗 15%）为通用筛查基准，请按具体交易对手调整。",
      detailEn: "Fragmented roll-ups carry high execution risk; default synergy haircuts (80% cost / 45% rev / 15% integration drag) are configurable screening heuristics.",
    });
  }

  return {
    currency: input.currency,
    commercial: {
      impliedTakeRatePct,
      organicGrowthPct,
      distortionGapPct,
      growthHierarchyTier,
      retaliationRisk,
      onePThreePMixed,
    },
    moat: {
      pricePremiumCount,
      costEfficiencyCount,
      hasNetworkEconomies,
      moatStrength,
      fakeNetworkEffectFlag,
      localScaleMismatchFlag,
    },
    evBridge: {
      operatingCashRequired,
      excessCash,
      totalNonoperatingAssets,
      totalEnterpriseValue,
      totalNonequityClaims,
      impliedEquityValue,
      effectiveSharesM,
      impliedValuePerShare,
      doubleCountPrevented: impliedValuePerShare != null,
      hiddenClaimsRatioPct,
    },
    workingCapital: {
      dsoDays: dsoDays == null ? null : r2(dsoDays),
      dioDays: dioDays == null ? null : r2(dioDays),
      dpoDays: dpoDays == null ? null : r2(dpoDays),
      deferredRevenueDays: deferredRevenueDays == null ? null : r2(deferredRevenueDays),
      cashConversionCycleDays,
      netWorkingCapitalDays,
      ollev,
      isNegativeWorkingCapital,
    },
    tornado,
    growthGuardrails: {
      requiredReinvestmentRatePct,
      exceedsEmpiricalDecay,
      zeroReinvestmentFallacy,
      intangibleExpensingNote: input.heavyIntangibleExpensing,
    },
    maExit: {
      isValueCreatingArchetype,
      riskAdjustedSynergyPct,
      netValueCreatedPct,
      verdict: maVerdict,
    },
    alerts,
  };
}
