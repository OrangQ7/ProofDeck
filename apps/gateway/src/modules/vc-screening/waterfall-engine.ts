/**
 * ProofDeck Cap Table Dilution & Preferred Stock Exit Waterfall Engine
 *
 * Implements early-stage VC deal structuring math:
 * 1. Pre-Money vs Post-Money ESOP Option Pool Shuffle (exact founder dilution & effective pre-money)
 * 2. SAFE / Convertible Note conversion (better of Valuation Cap vs Discount)
 * 3. Multi-round recursive dilution: F_i(r) = F_i(r-1) * (1 - F_r(r))
 * 4. Preferred Stock Exit Waterfall:
 *    - Convertible Preferred: PT = M*I + DIV, CT = PT / F_inv
 *    - Participating Preferred ("Double Dip") with optional Cap C*I:
 *      X_CAP = PT + (C*I - PT) / F_inv, X_COM = (C*I) / F_inv
 *    - Prior Senior Liquidation Stack overhang
 * 5. Headline Valuation Illusion detector.
 */

import { ownershipPct } from "./ownership.js";

export type EsopTiming = "pre_money" | "post_money";
export type LiquidationSeniority = "senior" | "pari_passu";

export interface SafeNoteInput {
  /** Legacy contracts use a pre-money cap. Only a single instrument is modelled. */
  capBasis?: "pre_money" | "post_money";
  amount: number;
  valuationCap: number | null;
  discountPct: number;
}

export interface FutureRoundInput {
  name: string;
  /** New investor ownership % in that future round (decimal e.g. 0.20) */
  dilutionPct: number;
}

export type WaterfallTermsStatus = "hypothetical" | "entered" | "verified";
export const termEvidenceFields = ["seniority", "conversion", "participation", "cap"] as const;
export type WaterfallTermEvidence = Partial<Record<typeof termEvidenceFields[number], string>>;

export interface WaterfallModelInput {
  termsStatus?: WaterfallTermsStatus;
  termEvidence?: WaterfallTermEvidence;
  dilutionMode?: "baseline" | "local";
  localFutureRounds?: FutureRoundInput[];

  currency: string;
  /** Headline Pre-Money Valuation (currency millions) */
  preMoneyValuation: number;
  /** New Investor investment amount I (currency millions) */
  investmentAmount: number;
  /** Total primary capital across all investors. */
  roundRaiseAmount?: number;
  /** Target ESOP option pool % of Post-Money (decimal e.g. 0.10) */
  esopPoolPct: number;
  /** Whether ESOP pool is carved out of Pre-Money (founder bears dilution) or Post-Money (pro-rata) */
  esopTiming: EsopTiming;
  /** Existing investors' pre-round ownership % (decimal e.g. 0.15) */
  existingInvestorPct: number;
  /** Optional converting SAFE / Convertible Note */
  safeNote: SafeNoteInput | null;
  /** Planned future financing rounds */
  futureRounds: FutureRoundInput[];
  /** Liquidation preference multiple M (e.g. 1.0, 1.5, 2.0) */
  liquidationMultiple: number;
  /** Participating preferred ("Double Dip") vs Convertible preferred */
  participating: boolean;
  /** Participation cap multiple of I (e.g. 3.0 means 3x cap; null means uncapped) */
  participationCapMultiple: number | null;
  /** Annual cumulative dividend rate (decimal, e.g. 0.08) */
  annualDividendPct: number;
  /** Expected holding years until exit (for accrued dividend calculation) */
  holdingYears: number;
  /** Existing senior liquidation preference stack ahead of or pari-passu with this round */
  priorLiquidationStack: number;
  /** Seniority of this round relative to prior stack */
  seniority: LiquidationSeniority;
}

export interface CapTableStakeholder {
  key: "founders" | "existing_investors" | "safe_holders" | "esop" | "new_investor" | "other_current_investors" | "future_investors";
  label: string;
  preRoundPct: number;
  postRoundPct: number;
  finalExitPct: number;
}

export interface WaterfallPoint {
  exitValue: number;
  newInvestorPayoff: number;
  founderPayoff: number;
  otherCommonAndPriorPayoff: number;
  newInvestorMoic: number;
  newInvestorEffectivePct: number;
  regime: "preference_waterfall" | "participating_double_dip" | "capped_participating" | "converted_to_common";
}

export interface HeadlineIllusionAlert {
  severity: "critical" | "warning" | "info";
  code: string;
  title: string;
  detail: string;
}

export interface WaterfallModelOutput {
  currency: string;
  headlinePreMoney: number;
  headlinePostMoney: number;
  effectivePreMoneyForFounders: number;
  optionPoolShuffleFounderCostPct: number;
  safeConversionValuation: number | null;
  safeOwnershipPct: number;
  newInvestorPostRoundPct: number;
  newInvestorFinalExitPct: number;
  founderPostRoundPct: number;
  founderFinalExitPct: number;
  capTable: CapTableStakeholder[];
  roundByRoundDilution: Array<{
    roundName: string;
    newRoundDilutionPct: number;
    founderPct: number;
    newInvestorPct: number;
    esopPct: number;
  }>;
  thresholds: {
    /** Preference Threshold PT = M * I + DIV */
    preferenceThreshold: number;
    /** Accrued dividend DIV */
    accruedDividends: number;
    /** Conversion Threshold CT = PT / F_inv (for convertible preferred) */
    conversionThreshold: number | null;
    /** Exit value where participating preferred hits cap */
    capHitThreshold: number | null;
    /** Exit value where converting to common beats capped participating */
    commonSwitchThreshold: number | null;
  };
  curve: WaterfallPoint[];
  illusionAlerts: HeadlineIllusionAlert[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// The public unit is millions. Rounding a cheque to two decimals here would
// silently turn a 5,000 cheque into a 10,000 cheque before computing ownership.
function money(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function buildDefaultWaterfallInput(params: {
  currency?: string;
  preMoneyValuation?: number;
  investmentAmount?: number;
}): WaterfallModelInput {
  const currency = params.currency?.trim() || "USD";
  const preMoney = params.preMoneyValuation ?? 12;
  const inv = params.investmentAmount ?? preMoney * 0.25;

  return {
    currency,
    preMoneyValuation: preMoney,
    investmentAmount: inv,
    esopPoolPct: preMoney / (preMoney + inv) >= 0.10 ? 0.10 : 0,
    esopTiming: "pre_money",
    existingInvestorPct: 0.15,
    safeNote: null,
    futureRounds: [
      { name: "Series A", dilutionPct: 0.22 },
      { name: "Series B", dilutionPct: 0.15 },
    ],
    liquidationMultiple: 1.0,
    participating: false,
    participationCapMultiple: 3.0,
    annualDividendPct: 0,
    holdingYears: 5,
    priorLiquidationStack: 0,
    seniority: "pari_passu",
  };
}

export function waterfallDilutionPct(rounds: FutureRoundInput[]): number {
  const retention = rounds.reduce((retained, round) =>
    retained * (1 - clamp(Number(round.dilutionPct) || 0, 0, 0.70)), 1);
  return Number(((1 - retention) * 100).toFixed(6));
}

export function baselineDilutionRounds(expected: number): FutureRoundInput[] {
  const dilution = clamp(Number(expected) || 0, 0, 0.9);
  if (dilution <= 0.7) return [{ name: "Baseline", dilutionPct: dilution }];
  const perRound = 1 - Math.sqrt(1 - dilution);
  return [1, 2].map((round) => ({ name: `Baseline ${round}`, dilutionPct: perRound }));
}

/** The same validation is used before persistence and in the live preview. */
export function validateWaterfallInput(input: WaterfallModelInput): void {
  const bounded = (v: number, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(v) && v >= 0 && v <= max;
  const positive = (v: number) => bounded(v) && v > 0;
  if (!positive(input.preMoneyValuation) || !positive(input.investmentAmount) ||
      (input.roundRaiseAmount !== undefined && (!positive(input.roundRaiseAmount) || input.roundRaiseAmount < input.investmentAmount))) {
    throw new Error("vc_invalid_waterfall_transaction");
  }
  if (!bounded(input.esopPoolPct, 0.40) || !bounded(input.existingInvestorPct, 1) ||
      !["pre_money", "post_money"].includes(input.esopTiming)) throw new Error("vc_invalid_waterfall_equity");
  if (!positive(input.liquidationMultiple) || !bounded(input.annualDividendPct) || !bounded(input.holdingYears) ||
      !bounded(input.priorLiquidationStack) || !["senior", "pari_passu"].includes(input.seniority) ||
      typeof input.participating !== "boolean") throw new Error("vc_invalid_waterfall_terms");
  if (input.safeNote !== null && (!input.safeNote || !positive(input.safeNote.amount) ||
      (input.safeNote.capBasis !== undefined && !["pre_money","post_money"].includes(input.safeNote.capBasis)) ||
      (input.safeNote.capBasis === "post_money" && (input.safeNote.valuationCap == null ||
        input.safeNote.valuationCap <= input.safeNote.amount)) ||
      (input.safeNote.valuationCap !== null && !positive(input.safeNote.valuationCap)) ||
      !bounded(input.safeNote.discountPct, 0.6))) throw new Error("vc_invalid_waterfall_safe");
  for (const rounds of [input.futureRounds, ...(input.localFutureRounds !== undefined ? [input.localFutureRounds] : [])]) {
    if (!Array.isArray(rounds) || rounds.some(r => !r || typeof r.name !== "string" || !bounded(r.dilutionPct, 0.70))) {
      throw new Error("vc_invalid_waterfall_schedule");
    }
  }
  const prefMultiple = input.liquidationMultiple + input.annualDividendPct * input.holdingYears;
  if (input.participating && input.participationCapMultiple !== null &&
      (!positive(input.participationCapMultiple) || input.participationCapMultiple + 1e-10 < prefMultiple)) {
    throw new Error("vc_invalid_waterfall_cap");
  }
}

export function evaluateWaterfallModel(input: WaterfallModelInput): WaterfallModelOutput {
  validateWaterfallInput(input);
  const preMoney = input.preMoneyValuation;
  const investment = input.investmentAmount;
  const roundRaise = input.roundRaiseAmount ?? investment;
  const postMoney = preMoney + roundRaise;
  const totalRoundFrac = roundRaise / postMoney;
  const otherRoundFrac = Math.max(0, (roundRaise - investment) / postMoney);
  const esopTarget = input.esopPoolPct;
  const existingPre = input.existingInvestorPct;
  const founderPre = Math.max(0, 1 - existingPre);

  // SAFE / Convertible note conversion (effective valuation = min(cap, preMoney*(1-discount)))
  let safeConversionVal: number | null = null;
  let safePostFrac = 0;
  if (input.safeNote && input.safeNote.amount > 0) {
    const discVal = preMoney * (1 - clamp(input.safeNote.discountPct || 0, 0, 0.6));
    const capVal = input.safeNote.valuationCap && input.safeNote.valuationCap > 0 ? input.safeNote.valuationCap : Infinity;
    // Convert a post-money cap to the equivalent pre-money basis before
    // comparing to the discounted round price. Assumes one instrument only.
    const amount = input.safeNote.amount;
    const capPre = input.safeNote.capBasis === "post_money" ? capVal - amount : capVal;
    safeConversionVal = Math.min(discVal, capPre);
    const safePreFrac = amount / (safeConversionVal + amount);
    safePostFrac = safePreFrac * (preMoney / postMoney);
  }

  // New investor ownership
  const newInvBaseFrac = investment / postMoney;

  let newInvPostFrac = newInvBaseFrac;
  let otherRoundPostFrac = otherRoundFrac;
  let esopPostFrac = esopTarget;
  let founderPostFrac = 0;
  let existingPostFrac = 0;
  let effectivePreMoneyForFounders = preMoney;
  let optionPoolShuffleFounderCostPct = 0;

  if (input.esopTiming === "pre_money") {
    // Classic Option Pool Shuffle: ESOP is created out of pre-money so new investor keeps exact I / V_post
    newInvPostFrac = newInvBaseFrac;
    esopPostFrac = esopTarget;
    const available = 1 - totalRoundFrac - safePostFrac;
    if (esopPostFrac > available + 1e-10) throw new Error("vc_waterfall_equity_exceeds_100");
    const remainingForPreRound = Math.max(0, available - esopPostFrac);
    founderPostFrac = remainingForPreRound * founderPre;
    existingPostFrac = remainingForPreRound * existingPre;
    effectivePreMoneyForFounders = money(Math.max(0, preMoney - esopTarget * postMoney));

    // Compare against post-money ESOP to quantify exact founder cost of the shuffle
    const postMoneyFounderIfProRata = (1 - totalRoundFrac - safePostFrac) * (1 - esopTarget) * founderPre;
    optionPoolShuffleFounderCostPct = round2(Math.max(0, (postMoneyFounderIfProRata - founderPostFrac) * 100));
  } else {
    // Post-money ESOP: everyone (including new investor) is diluted pro-rata by ESOP
    const keepFactor = 1 - esopTarget;
    newInvPostFrac = newInvBaseFrac * keepFactor;
    otherRoundPostFrac = otherRoundFrac * keepFactor;
    safePostFrac = safePostFrac * keepFactor;
    esopPostFrac = esopTarget;
    const remainingForPreRound = Math.max(0, (1 - totalRoundFrac - (safePostFrac / keepFactor)) * keepFactor);
    founderPostFrac = remainingForPreRound * founderPre;
    existingPostFrac = remainingForPreRound * existingPre;
    effectivePreMoneyForFounders = preMoney;
    optionPoolShuffleFounderCostPct = 0;
  }

  // Multi-round recursive dilution: F_i(r) = F_i(r-1) * (1 - d_r)
  let fFounders = founderPostFrac;
  let fExisting = existingPostFrac;
  let fSafe = safePostFrac;
  let fEsop = esopPostFrac;
  let fNewInv = newInvPostFrac;
  let fOtherRound = otherRoundPostFrac;
  let fFuture = 0;

  const roundByRoundDilution: WaterfallModelOutput["roundByRoundDilution"] = [
    {
      roundName: "Current Round (Post)",
      newRoundDilutionPct: round2((newInvPostFrac + otherRoundPostFrac) * 100),
      founderPct: round2(fFounders * 100),
      newInvestorPct: ownershipPct(fNewInv),
      esopPct: round2(fEsop * 100),
    },
  ];

  for (const r of input.futureRounds ?? []) {
    const d = r.dilutionPct;
    const keep = 1 - d;
    fFounders *= keep;
    fExisting *= keep;
    fSafe *= keep;
    fEsop *= keep;
    fNewInv *= keep;
    fOtherRound *= keep;
    fFuture = fFuture * keep + d;
    roundByRoundDilution.push({
      roundName: r.name || "Follow-on",
      newRoundDilutionPct: round2(d * 100),
      founderPct: round2(fFounders * 100),
      newInvestorPct: ownershipPct(fNewInv),
      esopPct: round2(fEsop * 100),
    });
  }

  const capTable: CapTableStakeholder[] = [
    { key: "founders", label: "Founders", preRoundPct: round2(founderPre * 100), postRoundPct: round2(founderPostFrac * 100), finalExitPct: round2(fFounders * 100) },
    { key: "existing_investors", label: "Existing Investors", preRoundPct: round2(existingPre * 100), postRoundPct: round2(existingPostFrac * 100), finalExitPct: round2(fExisting * 100) },
    ...(safePostFrac > 0 ? [{ key: "safe_holders" as const, label: "SAFE / Note Holders", preRoundPct: 0, postRoundPct: round2(safePostFrac * 100), finalExitPct: round2(fSafe * 100) }] : []),
    { key: "esop", label: "ESOP Pool", preRoundPct: 0, postRoundPct: round2(esopPostFrac * 100), finalExitPct: round2(fEsop * 100) },
    { key: "new_investor", label: "New Investor (This Round)", preRoundPct: 0, postRoundPct: ownershipPct(newInvPostFrac), finalExitPct: ownershipPct(fNewInv) },
    ...(otherRoundPostFrac > 0 ? [{ key: "other_current_investors" as const, label: "Other Investors (This Round)", preRoundPct: 0, postRoundPct: round2(otherRoundPostFrac * 100), finalExitPct: round2(fOtherRound * 100) }] : []),
    ...(fFuture > 0 ? [{ key: "future_investors" as const, label: "Future Round Investors", preRoundPct: 0, postRoundPct: 0, finalExitPct: round2(fFuture * 100) }] : []),
  ];

  // Preferred Stock Exit Waterfall Math (evaluated at post-dilution exit ownership fNewInv, or post-round if no future rounds)
  const fInvExit = fNewInv;
  if (!(fInvExit > 0 && fInvExit < 1)) throw new Error("vc_invalid_waterfall_transaction");
  const fFounderShareOfResidual = fFounders / (1 - fInvExit);
  const mult = input.liquidationMultiple;
  const accruedDividends = investment * input.annualDividendPct * input.holdingYears;
  const PT = mult * investment + accruedDividends;
  const priorStack = input.priorLiquidationStack;
  const totalPref = PT + priorStack;
  const capMult = input.participating ? input.participationCapMultiple : null;
  const capDollar = capMult == null ? null : Math.max(PT, capMult * investment);
  // Seniority controls allocation *inside* the preference tier only. Converting
  // to common forfeits that priority. Participating shares split only the
  // remainder after both preferences. The prior stack is a fixed claim.
  const CT = !input.participating ? priorStack + PT / fInvExit : null;
  const X_CAP = capDollar == null ? null : totalPref + (capDollar - PT) / fInvExit;
  const X_COM = capDollar == null ? null : priorStack + capDollar / fInvExit;

  const evaluateAtExit = (X: number): WaterfallPoint => {
    const preference = input.seniority === "senior"
      ? Math.min(PT, X) : Math.min(PT, X * (PT / totalPref));
    const common = Math.max(0, X - totalPref);
    const converted = Math.max(0, X - priorStack) * fInvExit;
    let newInvPay = preference;
    let regime: WaterfallPoint["regime"] = "preference_waterfall";
    if (input.participating && common > 0) {
      const participatingPay = PT + common * fInvExit;
      newInvPay = Math.min(participatingPay, capDollar ?? Infinity);
      regime = capDollar !== null && participatingPay >= capDollar
        ? "capped_participating" : "participating_double_dip";
    }
    if (converted > newInvPay) {
      newInvPay = converted;
      regime = "converted_to_common";
    }

    // Founder and other common shares split the remaining common proceeds.
    // Balance rounding on the other bucket, never against the preference.
    const exitValue = money(X);
    const newInvestorPayoff = money(newInvPay);
    const residualAfterNewInv = Math.max(0, X - newInvPay - priorStack);
    const founderPayoff = money(Math.min(exitValue - newInvestorPayoff, residualAfterNewInv * fFounderShareOfResidual));
    return {
      exitValue,
      newInvestorPayoff,
      founderPayoff,
      otherCommonAndPriorPayoff: money(Math.max(0, exitValue - newInvestorPayoff - founderPayoff)),
      newInvestorMoic: round2(newInvPay / investment),
      newInvestorEffectivePct: X > 0 ? ownershipPct(newInvPay / X) : 0,
      regime,
    };
  };

  // Include each break point so the chart never interpolates through a kink.
  const maxExit = Math.max(postMoney * 4, (CT ?? 0) * 1.5, (X_COM ?? 0) * 1.35, totalPref * 3);
  if (!Number.isFinite(maxExit)) throw new Error("vc_invalid_waterfall_transaction");
  const points = new Set(Array.from({ length: 41 }, (_, i) => maxExit * (i / 40)));
  for (const point of [PT, totalPref, CT, X_CAP, X_COM]) {
    if (point != null) points.add(point);
  }
  const curve = [...points].sort((x, y) => x - y).map(evaluateAtExit);

  // Headline Valuation Illusion Alerts
  const illusionAlerts: HeadlineIllusionAlert[] = [];
  if (mult > 1) {
    illusionAlerts.push({
      severity: mult >= 2 ? "critical" : "warning",
      code: "liq_pref_above_1x",
      title: `${mult}x Liquidation Preference Overhang`,
      detail: `Investor has a preference of ${money(PT)}${input.currency}M before common holders see $1. Headline post-money (${postMoney}${input.currency}M) overstates true founder economic value in sub-${money(CT ?? (priorStack + PT / fInvExit))}${input.currency}M exits.`,
    });
  }
  if (input.participating) {
    illusionAlerts.push({
      severity: capMult == null ? "critical" : "warning",
      code: capMult == null ? "uncapped_double_dip" : "capped_double_dip",
      title: capMult == null ? "Uncapped Participating Preferred (Double Dip)" : `Participating Preferred (${capMult}x Cap)`,
      detail: capMult == null
        ? `Investor takes ${money(PT)}${input.currency}M off the top AND still claims ${ownershipPct(fInvExit)}% of the residual after the whole preference tier.`
        : `Investor double-dips until exit reaches ${money(X_CAP!)}${input.currency}M, then caps out until converting to common at ${money(X_COM!)}${input.currency}M.`,
    });
  }
  if (input.esopTiming === "pre_money" && optionPoolShuffleFounderCostPct >= 1.5) {
    illusionAlerts.push({
      severity: "warning",
      code: "option_pool_shuffle",
      title: `Pre-Money Option Pool Shuffle (-${optionPoolShuffleFounderCostPct}% Founder Equity)`,
      detail: `Carving the ${round2(esopTarget * 100)}% ESOP out of pre-money reduces effective founder pre-money valuation from ${preMoney}${input.currency}M to ${effectivePreMoneyForFounders}${input.currency}M.`,
    });
  }
  if (priorStack > 0) {
    illusionAlerts.push({
      severity: priorStack >= postMoney * 0.4 ? "critical" : "warning",
      code: "liquidation_stack_overhang",
      title: `Prior Liquidation Stack (${priorStack}${input.currency}M, ${input.seniority === "senior" ? "Junior to New Round" : "Pari Passu"})`,
      detail: `Total preference stack reaches ${round2(PT + priorStack)}${input.currency}M (${round2(((PT + priorStack) / postMoney) * 100)}% of headline post-money).`,
    });
  }

  return {
    currency: input.currency,
    headlinePreMoney: money(preMoney),
    headlinePostMoney: money(postMoney),
    effectivePreMoneyForFounders,
    optionPoolShuffleFounderCostPct,
    safeConversionValuation: safeConversionVal == null ? null : money(safeConversionVal),
    safeOwnershipPct: round2(safePostFrac * 100),
    newInvestorPostRoundPct: ownershipPct(newInvPostFrac),
    newInvestorFinalExitPct: ownershipPct(fNewInv),
    founderPostRoundPct: round2(founderPostFrac * 100),
    founderFinalExitPct: round2(fFounders * 100),
    capTable,
    roundByRoundDilution,
    thresholds: {
      preferenceThreshold: money(PT),
      accruedDividends: money(accruedDividends),
      conversionThreshold: CT == null ? null : money(CT),
      capHitThreshold: X_CAP == null ? null : money(X_CAP),
      commonSwitchThreshold: X_COM == null ? null : money(X_COM),
    },
    curve,
    illusionAlerts,
  };
}
