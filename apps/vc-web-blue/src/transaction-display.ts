import type { ValuationInputDto, ValuationOutputDto } from "./api";
import { ownershipPct } from "../../gateway/src/modules/vc-screening/ownership";

// The browser demo and the desktop IC memo must apply the same disclosure rules.
export {
  arrBasisLabel, arrLine, chequeGrounded, chequeText, formatTransaction, groundedRange,
  groundedTransaction, sourceLabel, transactionGrounded, trialReasons, valuationGrounding,
} from "../../vc-web/src/transaction-display";

const millions = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

export function currencyUnit(currency: string): string {
  return ({ CNY: "¥", RMB: "¥", GBP: "£", EUR: "€", USD: "$", SGD: "S$", HKD: "HK$" } as Record<string, string>)[currency] ?? `${currency} `;
}

export function fmtMoneyM(val: number | null | undefined, currency: string): string {
  if (val == null || !Number.isFinite(val)) return "—";
  const display = val !== 0 && Math.abs(val) < 1e-6 ? Number(val.toPrecision(3)) : millions.format(val);
  return `${currencyUnit(currency)}${display}M`;
}

/** Keep fractions of a basis point and half-way rounding consistent with the saved cap table. */
export function entryPreview(input: Pick<ValuationInputDto, "roundRaiseAmount" | "investmentAmount" | "askingPreMoney">): string {
  const { investmentAmount: cheque, askingPreMoney: pre } = input;
  const round = input.roundRaiseAmount ?? cheque;
  if (!(cheque > 0 && pre > 0 && round >= cheque && Number.isFinite(pre + round))) return "—";
  return ownershipPct(cheque / (pre + round)) + "%";
}

export function percentValue(fraction: number): number {
  return Number((fraction * 100).toPrecision(12));
}

/** Never silently discard a mistyped multiple, which can change the median. */
export function peerInputs(text: string): number[] | null {
  const values = text.trim().split(/[,，\s]+/).map(Number);
  if (values.length < 2 || values.some(n => !Number.isFinite(n) || n <= 0 || n > 1e6)) return null;
  return values;
}

export function comparableValues(comps: ValuationOutputDto["comps"], currency: string) {
  const usable = comps.enabled && !comps.basisMismatchWarning;
  return {
    enterprise: fmtMoneyM(usable ? comps.enterpriseValueMid : null, currency),
    equity: fmtMoneyM(usable && comps.equityComparable ? comps.impliedPreMoneyMid : null, currency),
  };
}
