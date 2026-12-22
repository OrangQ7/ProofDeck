/**
 * ProofDeck VC Valuation Sanity-Check Engine
 *
 * Implements four early-stage VC-native valuation methodologies:
 * 1. Scorecard Valuation Bridge (rubric quality score -> implied pre-money vs stage median)
 * 2. Venture Capital Method (VCM) with exact failure-risk adjusted discount rate rho = (d + z) / (1 - z),
 *    future round dilution, and Reverse-Engineered Asking Price check.
 * 3. 4-Scenario Probability-Weighted Valuation (Home Run / Quick Win / Long Slug / Big Flop).
 * 4. ICM / ECM Median & IQR Comparable Multiples with M&A Minority Discount & LTM/Forward guardrails.
 *
 * Aggregates all active methodologies into a Football Field range compared against Founder Asking Valuation.
 */

import type { TransactionSources, ArrBasis } from "./transaction-terms.js";
import { ownershipPct } from "./ownership.js";

export type ValuationVerdict = "cheap" | "fair" | "expensive" | "insufficient_data";
export type MultipleBasis = "ltm" | "forward";

export interface ScorecardDimensionInput {
  dimensionKey: string;
  label: string;
  /** 0..100 normalized score for this dimension */
  score: number;
  /** Weight in 0..1 (will be normalized if sum != 1) */
  weight: number;
}

export interface VcmInputs {
  /** Projected exit metric (e.g. Year-T ARR or Revenue in $M / base currency M) */
  projectedExitMetric: number;
  /** Exit equity / metric multiple, after net debt adjustments */
  exitMultiple: number;
  /** Years to exit (T) */
  exitYears: number;
  /** Base target IRR / discount rate before failure risk (d, decimal e.g. 0.25) */
  baseDiscountRate: number;
  /** Annual startup failure probability (z, decimal e.g. 0.12) */
  annualFailureRate: number;
  /** Expected cumulative dilution from future rounds before exit (decimal e.g. 0.35) */
  expectedFutureDilution: number;
  /** Target MOIC for reverse-engineering founder asking price (e.g. 10x) */
  targetMoic: number;
}

export interface ScenarioItemInput {
  key: "home_run" | "quick_win" | "long_slug" | "big_flop";
  label: string;
  /** Probability in 0..1 (all 4 should sum to 1.0) */
  probability: number;
  /** Exit equity value in currency millions */
  exitValue: number;
  /** Years to exit */
  exitYears: number;
  /** Cumulative future dilution before exit (0..1) */
  futureDilution: number;
}

export interface CompsInputs {
  /** Current or forward metric value (e.g. ARR in currency millions) */
  metricValue: number | null;
  /** Set only when the analyst has supplied a forecast for this basis. */
  forecastEntered?: boolean;
  metricLabel: string;
  metricBasis: MultipleBasis;
  /** Pre-financing cash less debt, in model millions. Zero must also be explicit. */
  preRoundNetCash?: number | null;
  /** Comparable EV/Metric multiples */
  peerMultiples: number[];
  multipleBasis: MultipleBasis;
  /** True when peer multiples come from M&A transactions (contains control premium) */
  isMaComps: boolean;
  /** Minority discount applied when isMaComps is true (decimal, default 0.30) */
  minorityDiscountPct: number;
  /** Optional illiquidity + key-person discount for unlisted early-stage firms (decimal, e.g. 0.15) */
  illiquidityDiscountPct: number;
}

export interface ValuationModelInput {
  modelWarning?: "currency_changed" | "invalid_snapshot" | "oversized_cheque";
  currency: string;
  stage: string;
  /** Founder's asking Pre-Money Valuation (currency millions) */
  askingPreMoney: number;
  /** Amount invested by this fund (currency millions). */
  investmentAmount: number;
  /** Total primary capital raised by all investors in this round. Older models assume a single cheque. */
  roundRaiseAmount?: number;
  transactionSources?: TransactionSources;
  /** Current ARR / Revenue (currency millions, optional, used for implied CAGR check) */
  currentArr: number | null;
  arrBasis?: ArrBasis | undefined;
  /** Stage median Pre-Money benchmark (currency millions) */
  stageMedianPreMoney: number;
  /** Overall ProofDeck screening score (0..100) */
  screeningScore: number | null;
  /** Optional per-dimension rubric breakdown for Scorecard Valuation */
  scorecardDimensions?: ScorecardDimensionInput[] | undefined;
  vcm: VcmInputs;
  scenarios: ScenarioItemInput[];
  /** Discount rate used for 4-scenario PV (no failure double-count since Big Flop captures failure) */
  scenarioDiscountRate: number;
  comps: CompsInputs;
  /** Total fund size (currency millions); enables the return-the-fund check. Synced from Fund Settings. */
  fundSize?: number | null | undefined;
}

export interface ValuationBand {
  method: "scorecard" | "vcm" | "scenarios" | "comps";
  label: string;
  low: number;
  mid: number;
  high: number;
  enabled: boolean;
  note: string;
}

export interface ReverseEngineeredAsk {
  askingPreMoney: number;
  askingPostMoney: number;
  ownershipAtAskPct: number;
  dilutedOwnershipAtExitPct: number;
  targetMoic: number;
  requiredExitValue: number;
  requiredExitRevenue: number | null;
  impliedAnnualGrowthPct: number | null;
}

export interface ValuationModelOutput {
  currency: string;
  roundRaiseAmount: number;
  arrBasis?: ArrBasis;
  currentArr: number | null;
  /** True while the comps band runs on placeholder multiples rather than comparables someone entered. */
  peersAssumed: boolean;
  transactionSources?: TransactionSources;
  askingPreMoney: number;
  investmentAmount: number;
  askingPostMoney: number;
  scorecard: {
    stageMedianPreMoney: number;
    overallMultiplier: number;
    impliedPreMoneyLow: number;
    impliedPreMoneyMid: number;
    impliedPreMoneyHigh: number;
    dimensions: Array<{
      dimensionKey: string;
      label: string;
      score: number;
      weight: number;
      multiplier: number;
    }>;
  };
  vcm: {
    failureAdjustedDiscountRate: number;
    targetCcm: number;
    expectedExitValue: number;
    retentionFactor: number;
    impliedPostMoney: number;
    impliedPreMoney: number | null;
    impliedPreMoneyLow: number;
    impliedPreMoneyHigh: number;
    requiredOwnershipPct: number | null;
  };
  scenarios: {
    probabilitySum: number;
    probabilityNormalized: boolean;
    expectedExitValue: number;
    impliedPostMoney: number;
    impliedPreMoney: number | null;
    impliedPreMoneyLow: number;
    impliedPreMoneyHigh: number;
    breakdown: Array<{
      key: string;
      label: string;
      probability: number;
      exitValue: number;
      exitYears: number;
      futureDilution: number;
      discountedContribution: number;
    }>;
  };
  comps: {
    enabled: boolean;
    equityComparable: boolean;
    enterpriseValueMid: number | null;
    peerCount: number;
    rawP25: number;
    rawMedian: number;
    rawP75: number;
    rawMean: number;
    effectiveP25: number;
    effectiveMedian: number;
    effectiveP75: number;
    totalDiscountFactor: number;
    impliedPreMoneyLow: number;
    impliedPreMoneyMid: number;
    impliedPreMoneyHigh: number;
    outlierSkewWarning: boolean;
    basisMismatchWarning: boolean;
    warnings: string[];
  };
  reverseAsk: ReverseEngineeredAsk;
  /** Power-law check: a VC deal is worth the slot only if a plausible exit could return the whole fund. */
  returnTheFund: null | {
    fundSize: number;
    /** Exit value at which this deal alone returns the fund, given diluted ownership at exit. */
    requiredExitValue: number;
    /** Times the fund this deal returns at the VC-method expected exit value. */
    fundMultipleAtExpectedExit: number | null;
    returnsFundAtExpectedExit: boolean;
    /** Clarifies whether this is gross deal proceeds vs committed fund size (not LP net distribution). */
    basis: "gross_proceeds_vs_committed_capital";
  };
  footballField: ValuationBand[];
  consensus: {
    low: number;
    mid: number;
    high: number;
    verdict: ValuationVerdict;
    askingDeltaPct: number | null;
    suppressed: boolean;
    suppressionReason: string | null;
  };
}

export const STAGE_MEDIAN_PREMONEY_USD_M: Record<string, number> = {
  pre_seed: 4,
  angel: 4,
  seed: 12,
  pre_a: 20,
  series_a: 38,
  series_b: 110,
  growth: 260,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0] ?? 0;
  const idx = (sorted.length - 1) * clamp(p, 0, 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const loVal = sorted[lo] ?? 0;
  const hiVal = sorted[hi] ?? loVal;
  if (lo === hi) return loVal;
  return loVal + (hiVal - loVal) * (idx - lo);
}

/**
 * Failure-risk adjusted discount rate:
 * (1 - z) / (1 + d) = 1 / (1 + rho)  =>  rho = (d + z) / (1 - z)
 */
export function computeFailureAdjustedDiscountRate(baseDiscountRate: number, annualFailureRate: number): number {
  const d = Math.max(0, baseDiscountRate);
  const z = clamp(annualFailureRate, 0, 0.95);
  return (d + z) / (1 - z);
}

export function normalizeStageKey(stage: string): string {
  const s = stage.toLowerCase().replace(/[\s-]+/g, "_");
  if (s.includes("pre_seed") || s.includes("preseed") || s.includes("angel") || s.includes("天使")) return "pre_seed";
  if (s.includes("pre_a") || s.includes("pre_series_a") || s.includes("prea")) return "pre_a";
  if (s.includes("seed")) return "seed";
  if (s.includes("series_b") || s.includes("b轮") || s === "b") return "series_b";
  if (s.includes("series_a") || s.includes("a轮") || s === "a") return "series_a";
  if (s.includes("growth") || /(?:series_?[c-z](?:\b|_)|[c-z]轮|^[c-z]$)/i.test(s)) return "growth";
  return "seed";
}

/** Placeholder multiples: they keep the calculator usable but are not comparables for any deal. */
const DEFAULT_PEER_MULTIPLES = [7.5, 9.2, 11.0, 12.8, 15.5, 24.0];
export const usesDefaultPeers = (peers: number[]) => peers.length === DEFAULT_PEER_MULTIPLES.length && [...peers].sort((a, b) => a - b).every((v, i) => v === DEFAULT_PEER_MULTIPLES[i]);
/** CNY per USD used throughout the calculators. An assumption, always shown next to a converted figure. */
export const ASSUMED_CNY_PER_USD = 7;

export function buildDefaultValuationInput(params: {
  stage: string;
  currency?: string;
  requestedCheckSize?: number | null;
  screeningScore?: number | null;
  currentArr?: number | null;
  scorecardDimensions?: ScorecardDimensionInput[] | undefined;
}): ValuationModelInput {
  const currency = params.currency?.trim().toUpperCase() || "USD";
  const fx = currency.toUpperCase() === "CNY" || currency.toUpperCase() === "RMB" ? ASSUMED_CNY_PER_USD : 1;
  const stageKey = normalizeStageKey(params.stage);
  const stageMedianUsd = STAGE_MEDIAN_PREMONEY_USD_M[stageKey] ?? 12;
  const stageMedian = round2(stageMedianUsd * fx);

  // Deals store cheques in full currency units. dealArr already supplies model millions.
  const investmentM = params.requestedCheckSize != null && Number.isFinite(params.requestedCheckSize) && params.requestedCheckSize > 0
    ? params.requestedCheckSize / 1_000_000 : round2(stageMedian * 0.25);

  const askingPreMoney = round2(stageMedian * 1.15);
  const currentArr = params.currentArr != null && params.currentArr > 0
    ? params.currentArr
    : round2(stageMedian / 12);

  // Stage-calibrated exit projections and failure rates
  const exitYears = stageKey === "pre_seed" || stageKey === "seed" ? 6 : 5;
  const annualFailureRate = stageKey === "pre_seed" ? 0.18 : stageKey === "seed" ? 0.14 : stageKey === "series_a" ? 0.10 : 0.07;
  const expectedFutureDilution = stageKey === "pre_seed" ? 0.45 : stageKey === "seed" ? 0.38 : stageKey === "series_a" ? 0.28 : 0.18;
  const projectedExitMetric = round2(Math.max(currentArr * 8, stageMedian * 1.6));
  const exitMultiple = 8;

  const homeRunExit = round2(projectedExitMetric * exitMultiple * 2.2);
  const quickWinExit = round2(projectedExitMetric * exitMultiple * 0.85);
  const longSlugExit = round2((askingPreMoney + investmentM) * 1.5);

  return {
    currency,
    stage: params.stage || "Seed",
    askingPreMoney,
    investmentAmount: investmentM,
    currentArr,
    stageMedianPreMoney: stageMedian,
    screeningScore: params.screeningScore ?? null,
    scorecardDimensions: params.scorecardDimensions,
    vcm: {
      projectedExitMetric,
      exitMultiple,
      exitYears,
      baseDiscountRate: 0.25,
      annualFailureRate,
      expectedFutureDilution,
      targetMoic: stageKey === "pre_seed" || stageKey === "seed" ? 10 : 6,
    },
    scenarios: [
      { key: "home_run", label: "Home Run", probability: 0.10, exitValue: homeRunExit, exitYears: exitYears + 1, futureDilution: expectedFutureDilution },
      { key: "quick_win", label: "Quick Win", probability: 0.20, exitValue: quickWinExit, exitYears: Math.max(3, exitYears - 1), futureDilution: round2(expectedFutureDilution * 0.65) },
      { key: "long_slug", label: "Long Slug", probability: 0.25, exitValue: longSlugExit, exitYears: exitYears + 2, futureDilution: expectedFutureDilution },
      { key: "big_flop", label: "Big Flop", probability: 0.45, exitValue: 0, exitYears: 3, futureDilution: 0 },
    ],
    scenarioDiscountRate: 0.20,
    comps: {
      metricValue: currentArr,
      metricLabel: "ARR",
      metricBasis: "ltm",
      peerMultiples: [...DEFAULT_PEER_MULTIPLES],
      multipleBasis: "ltm",
      isMaComps: false,
      minorityDiscountPct: 0.30,
      illiquidityDiscountPct: 0.15,
    },
  };
}

/** Reject invalid or out-of-domain assumptions before persistence. No auto-normalization of investor inputs. */
export function validValuationAssumptions(input: ValuationModelInput): boolean {
  const within = (n: number, min: number, max: number) => Number.isFinite(n) && n >= min && n <= max;
  const money = (n: number) => within(n, 0, 1e9);
  const raise = input.roundRaiseAmount ?? input.investmentAmount;
  if (!money(input.askingPreMoney) || input.askingPreMoney <= 0 ||
      !money(input.investmentAmount) || input.investmentAmount <= 0 ||
      !money(raise) || raise < input.investmentAmount) return false;
  const v = input.vcm;
  const c = input.comps;
  if (!money(input.stageMedianPreMoney) || input.stageMedianPreMoney < 0.1
    || (input.currentArr != null && (!money(input.currentArr) || input.currentArr <= 0))
    || !v || !money(v.projectedExitMetric) || !within(v.exitMultiple, .5, 1000) || !within(v.exitYears, 1, 100)
    || !within(v.baseDiscountRate, 0, 10) || !within(v.annualFailureRate, 0, .95)
    || !within(v.expectedFutureDilution, 0, .9) || !within(v.targetMoic, 1, 1000)
    || !within(input.scenarioDiscountRate, 0, 10) || !Array.isArray(input.scenarios) || input.scenarios.length !== 4
    || !input.scenarios.every((s) => s && ["home_run", "quick_win", "long_slug", "big_flop"].includes(s.key)
      && within(s.probability, 0, 1) && money(s.exitValue) && within(s.exitYears, 1, 100) && within(s.futureDilution, 0, .9))
    || new Set(input.scenarios.map((s) => s.key)).size !== 4
    || Math.abs(input.scenarios.reduce((sum, s) => sum + s.probability, 0) - 1) > 1e-8) return false;
  return !!c && (c.metricValue === null ? input.currentArr == null || c.metricBasis === "forward" : money(c.metricValue) && c.metricValue > 0)
    && ["ltm", "forward"].includes(c.metricBasis)
    && ["ltm", "forward"].includes(c.multipleBasis) && typeof c.isMaComps === "boolean"
    && (c.preRoundNetCash == null || money(Math.abs(c.preRoundNetCash)) && Number.isFinite(c.preRoundNetCash))
    && Array.isArray(c.peerMultiples) && c.peerMultiples.length >= 2 && c.peerMultiples.every((m) => within(m, 0, 1e6) && m > 0)
    && within(c.minorityDiscountPct, 0, .7) && within(c.illiquidityDiscountPct, 0, .7);
}

/** A company input must reproduce the reported amount and use the exact
 * original/model FX pair. Standalone what-if calculations have no sources. */
function currentMetricUsable(input: ValuationModelInput) {
  const { arrBasis: basis, currentArr } = input;
  if (currentArr == null || !Number.isFinite(currentArr) || currentArr <= 0) return false;
  if (!basis) return !input.transactionSources;
  const model = input.currency === "RMB" ? "CNY" : input.currency;
  const supported = ["USD", "GBP", "EUR", "SGD", "CNY"];
  if (basis.issue || !supported.includes(model)) return false;
  if (basis.kind === "analyst") return true;
  if (!["verified", "reconciled", "company_stated"].includes(basis.kind)) return false;
  const { originalAmount: amount, originalCurrency: source, fxRate, fxCurrency } = basis;
  if (!source || !supported.includes(source) || !amount || !Number.isFinite(amount) || amount <= 0) return false;
  if (source === model) {
    if (fxRate != null || fxCurrency != null) return false;
  } else {
    const leg = source === "USD" ? model : model === "USD" ? source : null;
    if (!leg || leg !== fxCurrency || !fxRate || !Number.isFinite(fxRate) || fxRate <= 0) return false;
  }
  const restored = currentArr * 1e6 * (fxRate ?? 1);
  return Math.abs(restored - amount) <= Number.EPSILON * 16 * Math.max(1, amount);
}

export function evaluateValuationModel(input: ValuationModelInput): ValuationModelOutput {
  if (!Number.isFinite(input.askingPreMoney) || input.askingPreMoney <= 0 ||
      !Number.isFinite(input.investmentAmount) || input.investmentAmount <= 0 ||
      (input.roundRaiseAmount !== undefined && (!Number.isFinite(input.roundRaiseAmount) ||
      input.roundRaiseAmount < input.investmentAmount))) throw new Error("vc_transaction_amounts_invalid");
  if (!Array.isArray(input.scenarios) || !input.scenarios.length ||
    input.scenarios.some(s => !Number.isFinite(s.probability) || s.probability < 0 || s.probability > 1) ||
    Math.abs(input.scenarios.reduce((sum, s) => sum + s.probability, 0) - 1) > 1e-8)
    throw new Error("vc_scenario_probabilities_invalid");
  const currency = input.currency || "USD";
  const askingPreMoney = Math.max(0, Number(input.askingPreMoney) || 0);
  const investmentAmount = Math.max(0, Number(input.investmentAmount) || 0);
  const roundRaiseAmount = Math.max(investmentAmount, Number(input.roundRaiseAmount ?? investmentAmount) || 0);
  const askingPostMoney = askingPreMoney + roundRaiseAmount;
  const stageMedian = Math.max(0.1, Number(input.stageMedianPreMoney) || 10);

  // 1. Scorecard Valuation Bridge
  // Maps 0..100 quality score to 0.35x..1.65x of stage median (score 50 => 1.00x).
  const scoreToMultiplier = (score: number) => clamp(0.35 + (clamp(score, 0, 100) / 100) * 1.30, 0.35, 1.65);

  let dimensions: ValuationModelOutput["scorecard"]["dimensions"] = [];
  let overallMultiplier = 1.0;

  if (input.scorecardDimensions && input.scorecardDimensions.length > 0) {
    const rawWeightSum = input.scorecardDimensions.reduce((acc, d) => acc + Math.max(0, d.weight), 0) || 1;
    dimensions = input.scorecardDimensions.map((d) => {
      const w = Math.max(0, d.weight) / rawWeightSum;
      const mult = scoreToMultiplier(d.score);
      return {
        dimensionKey: d.dimensionKey,
        label: d.label,
        score: round2(clamp(d.score, 0, 100)),
        weight: w,
        multiplier: mult,
      };
    });
    overallMultiplier = dimensions.reduce((acc, d) => acc + d.weight * d.multiplier, 0);
  } else {
    const fallbackScore = input.screeningScore ?? 50;
    overallMultiplier = scoreToMultiplier(fallbackScore);
    dimensions = [
      {
        dimensionKey: "overall",
        label: "Overall Screening Score",
        score: round2(fallbackScore),
        weight: 1,
        multiplier: overallMultiplier,
      },
    ];
  }

  const scorecardMid = stageMedian * overallMultiplier;
  const scorecardLow = scorecardMid * 0.85;
  const scorecardHigh = scorecardMid * 1.15;

  // 2. Venture Capital Method (VCM)
  const vcmIn = input.vcm;
  const exitYears = Math.max(1, Number(vcmIn.exitYears) || 5);
  const exitMultiple = Math.max(0.5, Number(vcmIn.exitMultiple) || 8);
  const projectedExitMetric = Math.max(0, Number(vcmIn.projectedExitMetric) || 0);
  const retention = clamp(1 - (Number(vcmIn.expectedFutureDilution) || 0), 0.1, 1);

  const rho = computeFailureAdjustedDiscountRate(vcmIn.baseDiscountRate, vcmIn.annualFailureRate);
  const targetCcm = Math.pow(1 + rho, exitYears);
  // All values are millions. Use unrounded economic values for every decision.
  const expectedExitValue = projectedExitMetric * exitMultiple;
  const vcmPostMoney = expectedExitValue * retention / targetCcm;
  const supportsRound = (post: number) => Number.isFinite(post) &&
    post - roundRaiseAmount > Number.EPSILON * 8 * Math.max(post, roundRaiseAmount);
  const vcmPreMoney = supportsRound(vcmPostMoney) ? vcmPostMoney - roundRaiseAmount : null;

  // Sensitivity band: +/- 15% exit multiple & +/- 3% annual failure rate
  const rhoLow = computeFailureAdjustedDiscountRate(vcmIn.baseDiscountRate, Math.max(0, vcmIn.annualFailureRate - 0.03));
  const rhoHigh = computeFailureAdjustedDiscountRate(vcmIn.baseDiscountRate, Math.min(0.95, vcmIn.annualFailureRate + 0.03));
  const vcmPreHigh = Math.max(0, ((expectedExitValue * 1.15 * retention) / Math.pow(1 + rhoLow, exitYears)) - roundRaiseAmount);
  const vcmPreLow = Math.max(0, ((expectedExitValue * 0.85 * retention) / Math.pow(1 + rhoHigh, exitYears)) - roundRaiseAmount);
  const requiredOwnershipPct = vcmPreMoney !== null ? investmentAmount / vcmPostMoney * 100 : null;

  // Reverse-Engineering Asking Price
  const ownershipAtAsk = askingPostMoney > 0 ? investmentAmount / askingPostMoney : 0;
  const dilutedOwnershipAtExit = ownershipAtAsk * retention;
  const targetMoic = Math.max(1, Number(vcmIn.targetMoic) || 10);
  const requiredExitValue = dilutedOwnershipAtExit > 0 ? (investmentAmount * targetMoic) / dilutedOwnershipAtExit : 0;
  const requiredExitRevenue = exitMultiple > 0 ? requiredExitValue / exitMultiple : null;
  let impliedAnnualGrowthPct: number | null = null;
  const usableMetric = currentMetricUsable(input);
  if (usableMetric && input.currentArr != null && requiredExitRevenue != null && requiredExitRevenue > 0) {
    impliedAnnualGrowthPct = round2((Math.pow(requiredExitRevenue / input.currentArr, 1 / exitYears) - 1) * 100);
  }

  // 3. 4-Scenario Probability-Weighted Valuation
  const scenDiscount = Number.isFinite(input.scenarioDiscountRate) ? Math.max(0, input.scenarioDiscountRate) : 0.20;
  const rawProbSum = input.scenarios.reduce((acc, s) => acc + Math.max(0, Number(s.probability) || 0), 0);
  const normDiv = rawProbSum > 0 ? rawProbSum : 1;
  const probabilityNormalized = Math.abs(rawProbSum - 1) > 0.005;

  let scenExpectedExit = 0;
  let scenPostMoney = 0;
  const scenBreakdown = input.scenarios.map((s) => {
    const prob = Math.max(0, Number(s.probability) || 0) / normDiv;
    const ev = Math.max(0, Number(s.exitValue) || 0);
    const yrs = Math.max(1, Number(s.exitYears) || 5);
    const dil = clamp(Number(s.futureDilution) || 0, 0, 0.9);
    const pvContribution = (prob * ev * (1 - dil)) / Math.pow(1 + scenDiscount, yrs);
    scenExpectedExit += prob * ev;
    scenPostMoney += pvContribution;
    return {
      key: s.key,
      label: s.label,
      probability: prob,
      exitValue: ev,
      exitYears: yrs,
      futureDilution: dil,
      discountedContribution: pvContribution,
    };
  });

  const scenPreMoney = supportsRound(scenPostMoney) ? scenPostMoney - roundRaiseAmount : null;
  const scenPreLow = (scenPreMoney ?? 0) * 0.80;
  const scenPreHigh = (scenPreMoney ?? 0) * 1.20;

  // 4. ICM / ECM Median & IQR Comps Valuation
  const compsIn = input.comps;
  const cleanPeers = (compsIn.peerMultiples ?? []).filter((m) => Number.isFinite(m) && m > 0).sort((a, b) => a - b);
  const peersReady = cleanPeers.length >= 2;
  const linked = Boolean(input.transactionSources || input.arrBasis);
  const label = input.arrBasis?.metric === "revenue" ? "revenue" : "arr";
  // Keep standalone scenarios independent. A deal's historical metric cannot
  // be relabelled as a forecast or switched from revenue to ARR by a peer edit.
  const forecast = compsIn.metricBasis === "forward";
  const matchedMetric = !linked || (usableMetric && typeof compsIn.metricLabel === "string" && compsIn.metricLabel.trim().toLowerCase() === label &&
    (forecast ? compsIn.forecastEntered === true : compsIn.metricValue === input.currentArr));
  const compsEnabled = peersReady && matchedMetric && compsIn.metricValue != null && Number.isFinite(compsIn.metricValue) && compsIn.metricValue > 0;

  const rawP25 = peersReady ? round2(percentile(cleanPeers, 0.25)) : 0;
  const rawMedian = peersReady ? round2(percentile(cleanPeers, 0.50)) : 0;
  const rawP75 = peersReady ? round2(percentile(cleanPeers, 0.75)) : 0;
  const rawMean = peersReady ? round2(cleanPeers.reduce((a, b) => a + b, 0) / cleanPeers.length) : 0;

  const minorityFactor = compsIn.isMaComps ? clamp(1 - (Number(compsIn.minorityDiscountPct) || 0), 0.3, 1) : 1;
  const illiqFactor = clamp(1 - (Number(compsIn.illiquidityDiscountPct) || 0), 0.3, 1);
  const totalDiscountFactor = minorityFactor * illiqFactor;

  const effectiveP25 = percentile(cleanPeers, 0.25) * totalDiscountFactor;
  const effectiveMedian = percentile(cleanPeers, 0.50) * totalDiscountFactor;
  const effectiveP75 = percentile(cleanPeers, 0.75) * totalDiscountFactor;

  const metricVal = Math.max(0, Number(compsIn.metricValue) || 0);
  // Multiples calculate EV. Never treat a missing bridge as zero net debt.
  const netCash = compsIn.preRoundNetCash;
  const equityComparable = compsEnabled && compsIn.metricBasis === compsIn.multipleBasis
    && typeof netCash === "number" && Number.isFinite(netCash);
  const enterpriseValue = (quantile: number) => percentile(cleanPeers, quantile) * minorityFactor * illiqFactor * metricVal;
  const equityValue = (quantile: number) => equityComparable ? Math.max(0, enterpriseValue(quantile) + netCash) : 0;
  const compsLow = equityValue(0.25);
  const compsMid = equityValue(0.5);
  const compsHigh = equityValue(0.75);

  const outlierSkewWarning = compsEnabled && rawMedian > 0 && rawMean / rawMedian >= 1.2;
  const basisMismatchWarning = peersReady && compsIn.metricBasis !== compsIn.multipleBasis;
  const compsWarnings: string[] = [];
  if (!matchedMetric) compsWarnings.push("Metric pending verification. Confirm the amount, currency, period and metric before pricing.");
  if (outlierSkewWarning) {
    compsWarnings.push(`Mean (${rawMean}x) exceeds Median (${rawMedian}x) by ${Math.round(((rawMean / rawMedian) - 1) * 100)}% — using Median & IQR to prevent outlier inflation.`);
  }
  if (basisMismatchWarning) {
    compsWarnings.push(`Basis mismatch: applying ${compsIn.multipleBasis.toUpperCase()} peer multiples to ${compsIn.metricBasis.toUpperCase()} company metric.`);
  }
  if (compsIn.isMaComps) {
    compsWarnings.push(`M&A transaction comps adjusted with ${Math.round((compsIn.minorityDiscountPct || 0) * 100)}% Minority Discount to strip control premium.`);
  }

  // 5. Football Field Aggregation
  const footballField: ValuationBand[] = [
    {
      method: "scorecard",
      label: "Scorecard Bridge",
      low: scorecardLow,
      mid: scorecardMid,
      high: scorecardHigh,
      enabled: true,
      note: `${overallMultiplier.toFixed(4)}x of ${stageMedian}${currency}M stage median`,
    },
    {
      method: "vcm",
      label: "VC Method (VCM)",
      low: vcmPreLow,
      mid: vcmPreMoney ?? 0,
      high: vcmPreHigh,
      enabled: vcmPreMoney !== null,
      note: `ρ=${round2(rho * 100)}% (${round2(targetCcm)}x CCM), ${Math.round((1 - retention) * 100)}% future dilution`,
    },
    {
      method: "scenarios",
      label: "4-Scenario Expected",
      low: scenPreLow,
      mid: scenPreMoney ?? 0,
      high: scenPreHigh,
      enabled: scenPreMoney !== null,
      note: `Expected exit ${scenExpectedExit}${currency}M across 4 power-law outcomes`,
    },
    {
      method: "comps",
      label: "Comps Median / IQR",
      low: compsLow,
      mid: compsMid,
      high: compsHigh,
      enabled: equityComparable,
      note: equityComparable ? `Effective ${effectiveP25.toFixed(4)}x–${effectiveP75.toFixed(4)}x (Median ${effectiveMedian.toFixed(4)}x) × ${metricVal}${currency}M ${compsIn.metricLabel} + pre-round net cash` : "Missing comparable inputs or EV-to-equity bridge",
    },
  ];

  const activeBands = footballField.filter((b) => b.enabled && b.high > 0);
  let consensusLow = 0;
  let consensusMid = 0;
  let consensusHigh = 0;
  let verdict: ValuationVerdict = "insufficient_data";
  let askingDeltaPct: number | null = null;
  let suppressed = false;
  let suppressionReason: string | null = null;

  if (vcmPreMoney === null || scenPreMoney === null) {
    suppressed = true;
    suppressionReason = "至少一种方法的隐含投后估值不足以支持本轮融资，暂停综合估值。 / Financing infeasible under at least one method.";
  } else if (basisMismatchWarning) {
    suppressed = true;
    suppressionReason = "可比倍数与目标指标口径不一致（LTM vs Forward），已禁止硬合成综合估值价，请先统一口径后再比较。";
  } else if (!matchedMetric) {
    suppressed = true;
    suppressionReason = "收入金额、币种、期间或指标口径待核实，暂停可比估值。";
  } else if (forecast || input.modelWarning || !input.transactionSources || !usableMetric || usesDefaultPeers(cleanPeers) || !equityComparable
    || !["USD", "CNY", "RMB", "GBP", "EUR", "SGD"].includes(currency)
    || input.transactionSources.roundRaiseAmount.kind === "assumption") {
    suppressed = true;
    suppressionReason = "缺少可靠收入、同口径可比倍数、净现金或整轮募资金额，暂不合成投前估值。";
  } else if (activeBands.length < 2) {
    suppressed = true;
    suppressionReason = "有效估值方法不足 2 种，不合成综合参考价，请直接查看单一方法区间。";
  }

  if (activeBands.length > 0 && !suppressed) {
    consensusLow = percentile(activeBands.map((b) => b.low).sort((a, b) => a - b), 0.5);
    consensusMid = percentile(activeBands.map((b) => b.mid).sort((a, b) => a - b), 0.5);
    consensusHigh = percentile(activeBands.map((b) => b.high).sort((a, b) => a - b), 0.5);

    const comparableAsk = !!input.transactionSources && (input.arrBasis?.kind === "verified"
      && !input.arrBasis.fxRate && Object.values(input.transactionSources).every((source) => source.kind === "analyst" || source.kind === "deal_check"));
    if (comparableAsk && askingPreMoney > 0 && consensusMid > 0) {
      askingDeltaPct = round2(((askingPreMoney - consensusMid) / consensusMid) * 100);
      if (askingPreMoney < consensusLow * 0.92) {
        verdict = "cheap";
      } else if (askingPreMoney > consensusHigh * 1.08) {
        verdict = "expensive";
      } else {
        verdict = "fair";
      }
    }
  }

  return {
    currency,
    askingPreMoney,
    investmentAmount,
    roundRaiseAmount,
    ...(input.transactionSources ? { transactionSources: input.transactionSources } : {}),
    ...(input.arrBasis ? { arrBasis: input.arrBasis } : {}),
    currentArr: usableMetric ? input.currentArr : null,
    peersAssumed: usesDefaultPeers(input.comps.peerMultiples),
    askingPostMoney,
    scorecard: {
      stageMedianPreMoney: stageMedian,
      overallMultiplier,
      impliedPreMoneyLow: scorecardLow,
      impliedPreMoneyMid: scorecardMid,
      impliedPreMoneyHigh: scorecardHigh,
      dimensions,
    },
    vcm: {
      failureAdjustedDiscountRate: round2(rho * 100),
      targetCcm: round2(targetCcm),
      expectedExitValue,
      retentionFactor: retention,
      impliedPostMoney: vcmPostMoney,
      impliedPreMoney: vcmPreMoney,
      impliedPreMoneyLow: vcmPreLow,
      impliedPreMoneyHigh: vcmPreHigh,
      requiredOwnershipPct,
    },
    scenarios: {
      probabilitySum: round2(rawProbSum),
      probabilityNormalized,
      expectedExitValue: scenExpectedExit,
      impliedPostMoney: scenPostMoney,
      impliedPreMoney: scenPreMoney,
      impliedPreMoneyLow: scenPreLow,
      impliedPreMoneyHigh: scenPreHigh,
      breakdown: scenBreakdown,
    },
    comps: {
      enabled: compsEnabled,
      equityComparable,
      enterpriseValueMid: compsEnabled && !basisMismatchWarning ? enterpriseValue(0.5) : null,
      peerCount: cleanPeers.length,
      rawP25,
      rawMedian,
      rawP75,
      rawMean,
      effectiveP25,
      effectiveMedian,
      effectiveP75,
      totalDiscountFactor,
      impliedPreMoneyLow: compsLow,
      impliedPreMoneyMid: compsMid,
      impliedPreMoneyHigh: compsHigh,
      outlierSkewWarning,
      basisMismatchWarning,
      warnings: compsWarnings,
    },
    reverseAsk: {
      askingPreMoney,
      askingPostMoney,
      ownershipAtAskPct: ownershipPct(ownershipAtAsk),
      dilutedOwnershipAtExitPct: ownershipPct(dilutedOwnershipAtExit),
      targetMoic,
      requiredExitValue: requiredExitValue,
      requiredExitRevenue: requiredExitRevenue == null ? null : requiredExitRevenue,
      impliedAnnualGrowthPct,
    },
    returnTheFund: input.fundSize != null && input.fundSize > 0 && dilutedOwnershipAtExit > 0
      ? {
        fundSize: input.fundSize,
        requiredExitValue: input.fundSize / dilutedOwnershipAtExit,
        fundMultipleAtExpectedExit: expectedExitValue > 0 ? round2((expectedExitValue * dilutedOwnershipAtExit) / input.fundSize) : null,
        returnsFundAtExpectedExit: expectedExitValue > 0 && expectedExitValue * dilutedOwnershipAtExit >= input.fundSize,
        basis: "gross_proceeds_vs_committed_capital",
      }
      : null,
    footballField,
    consensus: {
      low: consensusLow,
      mid: consensusMid,
      high: consensusHigh,
      verdict,
      askingDeltaPct,
      suppressed,
      suppressionReason,
    },
  };
}
