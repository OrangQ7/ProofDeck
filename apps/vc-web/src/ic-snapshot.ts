import type { ValuationOutputDto, WaterfallResponseDto } from "./api";
import { transactionGrounded } from "./transaction-display";

/** Equal ownership alone is not enough: e.g. 2/24 and 4/48 are different deals. */
export function consistentBaseline(waterfall: WaterfallResponseDto, valuation: ValuationOutputDto): boolean {
  const { input, scenario } = waterfall;
  return !!scenario && !!input && !!valuation.reverseAsk
    && Number.isFinite(scenario.baselineExitOwnershipPct)
    && scenario.baselineExitOwnershipPct > 0 && scenario.baselineExitOwnershipPct <= 100
    && input.currency === valuation.currency
    && input.preMoneyValuation === valuation.askingPreMoney
    && input.roundRaiseAmount === valuation.roundRaiseAmount
    && input.investmentAmount === valuation.investmentAmount
    && scenario.baselineExitOwnershipPct === valuation.reverseAsk.dilutedOwnershipAtExitPct;
}

export function eligibleForMemo(waterfall: WaterfallResponseDto, valuation: ValuationOutputDto): boolean {
  return consistentBaseline(waterfall, valuation)
    && transactionGrounded(valuation)
    && waterfall.persisted
    && waterfall.input.termsStatus === "verified"
    && !waterfall.scenario.assumedFields?.length
    && !waterfall.scenario.recoveryReason
    && Number.isFinite(valuation.reverseAsk.requiredExitValue)
    && valuation.reverseAsk.requiredExitValue > 0;
}
