import { cleanCitation, formatNativeMoney } from "./text";
import type { ArrBasisDto, TransactionSourceDto, ValuationOutputDto } from "./api";

const millions = (amount: number) => amount.toLocaleString("en-US", { maximumFractionDigits: 6 });

export function formatTransaction(output: ValuationOutputDto, zh: boolean): string {
  if (!transactionGrounded(output)) return partialTransaction(output, zh);
  const money = (value: number) => `${output.currency} ${millions(value)}M`;
  const raise = money(output.roundRaiseAmount ?? output.investmentAmount);
  const stated = Object.values(output.transactionSources ?? {}).some((source) => source.kind === "company_stated");
  const note = stated ? (zh ? " · 公司披露条款待核验" : " · Company terms pending verification") : "";
  return zh
    ? `投前 ${money(output.askingPreMoney)} · 整轮募资 ${raise} · 本基金拟投 ${money(output.investmentAmount)} · 投后 ${money(output.askingPostMoney)} · 本基金入场股比 ${output.reverseAsk.ownershipAtAskPct}%（同价同轮基准）${note}`
    : `Pre-money ${money(output.askingPreMoney)} · Total raise ${raise} · Fund cheque ${money(output.investmentAmount)} · Post-money ${money(output.askingPostMoney)} · Fund entry ownership ${output.reverseAsk.ownershipAtAskPct}% (same-price round)${note}`;
}

export function sourceLabel(source: TransactionSourceDto | undefined, zh: boolean): string {
  switch (source?.kind) {
    case "company_stated": return zh ? "公司披露 · 待独立核验" : "Company disclosure · not independently verified";
    case "analyst": return zh ? "分析师已保存" : "Saved by analyst";
    case "deal_check": return zh ? "来自项目拟投金额" : "From the deal's requested cheque";
    default: return zh ? "模型假设 · 请核对" : "Model assumption · review required";
  }
}

/** Where the ARR in a model comes from, in its original currency, including any conversion. */
export function arrBasisLabel(basis: ArrBasisDto | undefined, zh: boolean, opts?: { publicFiling?: boolean }): string {
  if (basis?.kind === "analyst_cleared") return zh ? "分析师已清空模型收入，原始披露仍保留。" : "The analyst cleared the model input. Source disclosures are unchanged.";
  if (basis?.issue === "run_rate") return zh ? "待核实 · 同月 ARR 与 MRR 年化值不一致，请核对日期、币种和订阅范围。" : "Check the date, currency and subscription scope. Reported ARR differs from annualized MRR for the same month.";
  if (basis?.issue === "period") return zh ? "待核实 · 请核对收入期间，不能以单季代替全年。" : "Verify the reporting period. A partial year cannot stand in for annual revenue.";
  if (basis?.issue === "currency") return zh ? "待核实 · 请确认收入的原始币种。" : "Verify the original currency of the reported amount.";
  if (basis?.issue === "unclear") return zh ? "待核实 · 请确认收入金额、单位和期间。" : "Verify the revenue amount, units and period.";
  if (!basis || basis.kind === "assumption") return zh ? "待核实 · 材料中没有可采用的 ARR 或全年营收。" : "No usable ARR or full-year revenue. Verify the source.";
  if (basis.kind === "unverified_conflict" || (basis.kind === "fx_missing" && basis.settled === "unverified_conflict")) {
    return zh ? "收入资料存在未核实的口径差异，请先对账，暂不展示单一金额。" : "Conflicting revenue figures. Reconcile the sources before using one amount.";
  }
  if (basis.kind === "fx_missing") {
    if (basis.originalAmount == null || !basis.originalCurrency) return zh ? "缺汇率或原始金额，不能折算" : "Original amount or exchange rate missing; not converted.";
    const figure = formatNativeMoney(basis.originalAmount, basis.originalCurrency, zh);
    if (basis.metric === "mrr") {
      const monthly = formatNativeMoney(basis.originalAmount / 12, basis.originalCurrency, zh);
      return zh ? `材料披露 MRR ${monthly}/月，按 12 倍年化为 ${figure}，不是材料披露的 ARR；待填汇率`
        : `Source MRR: ${monthly}/mo. Annualized run rate: ${figure}/yr (MRR × 12, not reported ARR). Enter an exchange rate to convert it.`;
    }
    return zh ? `缺汇率：材料披露 ${figure}，暂未折算为基金币种；请在「估值」页填写汇率` : `The source reports ${figure}. Enter an exchange rate in Valuation to convert it.`;
  }
  if (basis.kind === "analyst") return zh ? "分析师手动输入" : "Entered by analyst";
  const metric = basis.metric === "mrr" ? "MRR × 12" : basis.metric === "revenue" ? (zh ? "营业收入" : "Revenue") : "ARR";
  const status = basis.kind === "reconciled" ? (zh ? `对账后暂用（${basis.author ?? "—"}），合同和流水待独立核实` : `Provisional, reconciled from company documents by ${basis.author ?? "—"}`)
    : basis.kind === "verified" ? (zh ? `人工已核实（${basis.author ?? "—"}）` : `Verified by ${basis.author ?? "—"}`)
      : opts?.publicFiling ? (zh ? "公开披露 · 待核实" : "Public disclosure · unverified") : (zh ? "公司提供 · 未核实" : "Company-stated · unverified");
  const amount = basis.originalAmount ? (basis.metric === "mrr" ? basis.originalAmount / 12 : basis.originalAmount).toLocaleString("en-US") : "—";
  const fxCurrency = basis.fxCurrency ?? (basis.originalCurrency === "USD" ? undefined : basis.originalCurrency);
  const rate = basis.fxRate && basis.originalCurrency === "USD" ? 1 / basis.fxRate : basis.fxRate;
  const fx = rate && fxCurrency ? (zh ? `，按假设汇率 1 美元兑换 ${Number(rate.toPrecision(8))} ${fxCurrency}` : `, converted at an assumed ${Number(rate.toPrecision(8))} ${fxCurrency}/USD`) : "";
  const raw = basis.metric === "mrr" ? (zh ? `原始 MRR ${amount} ${basis.originalCurrency ?? ""}/月，按 12 倍年化` : `source MRR ${amount} ${basis.originalCurrency ?? ""}/mo, annualized × 12`) : `${metric} ${amount} ${basis.originalCurrency ?? ""}`;
  return `${status} · ${raw}${fx}${basis.citation ? ` · ${cleanCitation(basis.citation)}` : ""}`;
}

/** Why a valuation range is only a trial calculation; empty when its inputs support a cheap/fair/expensive call. */
export function trialReasons(output: ValuationOutputDto, zh: boolean): string[] {
  const reasons: string[] = [];
  const kind = output.arrBasis?.kind;
  const metricName = output.arrBasis?.metric === "revenue" ? (zh ? "营业收入" : "Revenue")
    : output.arrBasis?.metric === "mrr" ? (zh ? "MRR 年化" : "Annualized MRR") : "ARR";
  if (!transactionGrounded(output)) reasons.push(zh ? "投前报价、整轮募资或拟投金额有待核对" : "transaction terms are incomplete");
  if (transactionGrounded(output) && Object.values(output.transactionSources ?? {}).some((source) => source.kind === "company_stated")) {
    reasons.push(zh ? "公司披露条款待核验" : "company terms are unverified");
  }
  if (kind === "company_stated" || kind === "analyst") reasons.push(zh ? `${metricName} 未独立核实` : `${metricName} is not independently verified`);
  if (kind === "analyst_cleared") reasons.push(arrBasisLabel(output.arrBasis, zh));
  if (!kind || kind === "assumption") reasons.push(zh ? `${metricName} 待核实` : `${metricName} needs verification`);
  if (kind === "fx_missing") reasons.push(zh ? `缺汇率，${metricName} 还没折算` : `no exchange rate to convert ${metricName}`);
  if (kind === "reconciled") reasons.push(zh ? `${metricName} 是暂用值，待独立核实` : `${metricName} is provisional`);
  if (kind === "unverified_conflict") reasons.push(zh ? `${metricName} 冲突未核实` : `the ${metricName} conflict is unresolved`);
  if (output.peersAssumed !== false) reasons.push(zh ? "可比公司倍数是模型默认值" : "peer multiples are model defaults");
  if (output.comps?.equityComparable !== true) reasons.push(zh ? "可比倍数的口径或净现金待补齐" : "peer basis or pre-round net cash is missing");
  if (output.arrBasis?.fxRate) reasons.push(zh ? "汇率为人工假设" : "exchange rate is assumed");
  return reasons;
}

/**
 * Iron rule: a valuation number is only shown when the figures it rests on come from the materials.
 * arr  — ARR / revenue basis comes from a document or an analyst, not a placeholder, missing FX or an open conflict.
 * ask  — the pre-money ask is stated in the materials (or saved by an analyst), not a model default.
 * range — a model range additionally needs real comparable multiples, not the model's default peers.
 */
export function valuationGrounding(output: ValuationOutputDto | null | undefined, zh: boolean): { arr: boolean; ask: boolean; range: boolean; missing: string[] } {
  if (!output) return { arr: false, ask: false, range: false, missing: [zh ? "还没有估值输入" : "no valuation inputs yet"] };
  const kind = output.arrBasis?.kind;
  const validCurrency = supportedCurrency(output.currency);
  const original = output.arrBasis?.originalCurrency;
  const model = output.currency === "RMB" ? "CNY" : output.currency;
  const pair = original === "USD" ? model : model === "USD" ? original : undefined;
  const conversionSafe = !original || original === model || (supportedCurrency(original) && !!pair
    && output.arrBasis?.fxCurrency === pair && positive(output.arrBasis.fxRate));
  const arr = !output.arrBasis?.issue && validCurrency && conversionSafe && positive(output.currentArr) && (kind === "company_stated" || kind === "reconciled" || kind === "verified" || kind === "analyst");
  const askKind = output.transactionSources?.askingPreMoney?.kind;
  const ask = validCurrency && positive(output.askingPreMoney) && (askKind === "company_stated" || askKind === "analyst");
  const missing: string[] = [];
  if (!validCurrency) missing.push(zh ? "基金币种缺失或暂不支持，请在基金设置核对" : "Review the missing or unsupported currency in fund settings");
  if (kind === "analyst_cleared" || output.arrBasis?.issue) missing.push(arrBasisLabel(output.arrBasis, zh));
  else if (!kind || kind === "assumption" || (!positive(output.currentArr) && kind !== "fx_missing" && kind !== "unverified_conflict")) missing.push(zh ? "未取得可用于估值的 ARR 或全年营收" : "confirm annual recurring revenue or annual turnover");
  if (kind !== "fx_missing" && !conversionSafe) missing.push(zh ? "历史汇率与收入币种不匹配，请重新填写" : "The recorded FX pair does not match the revenue currency");
  if (kind === "fx_missing") missing.push(zh ? "收入币种与基金币种不同，还没填汇率" : "no exchange rate for the revenue currency");
  if (kind === "unverified_conflict" && !output.arrBasis?.issue) missing.push(zh ? "ARR / 收入在材料间有冲突，尚未核实" : "reconcile the conflicting revenue figures");
  if (!raiseGrounded(output)) missing.push(zh ? "整轮募资金额待核对" : "check the round size and proposed investment in the model currency");
  if (!output.comps || output.comps.peerCount < 2) missing.push(zh ? "缺少有效可比倍数" : "insufficient comparable multiples");
  else if (output.comps.basisMismatchWarning) missing.push(zh ? "可比倍数与目标指标的期间不一致" : "peer and company periods differ");
  else if (output.comps.enabled !== true) {
    if (arr) missing.push(zh ? "可比估值指标与已采用的收入金额或口径不一致" : "check the comparable metric against the adopted amount and basis");
  }
  else if (output.comps.equityComparable !== true) missing.push(zh ? "需填融资前净现金，将企业价值折算为股权价值" : "confirm pre-round net cash");
  if (output.peersAssumed !== false) missing.push(zh ? "可比公司倍数仍为默认值" : "replace the default multiples with comparable company data");
  const consensus = output.consensus;
  if (!missing.length && (!consensus || consensus.suppressed || !positive(consensus.mid)
    || !Number.isFinite(consensus.low) || !Number.isFinite(consensus.high) || consensus.low > consensus.mid || consensus.mid > consensus.high)) {
    missing.push(zh ? "综合估值依据不足，请核对模型输入" : "insufficient data for a valid range");
  }
  const range = arr && missing.length === 0;
  if (!ask) missing.push(zh ? "材料没有给出本轮投前报价" : "no usable pre-money ask in the model currency");
  return { arr, ask, range, missing };
}

/** The fund cheque counts only when it was entered for this deal; the fund-wide default is an assumption and is not printed. */
export function chequeGrounded(output: ValuationOutputDto | null | undefined): boolean {
  const kind = output?.transactionSources?.investmentAmount?.kind;
  return !!output && supportedCurrency(output.currency) && positive(output.investmentAmount)
    && (kind === "deal_check" || kind === "analyst");
}

const supportedCurrency = (currency: string) => ["CNY", "RMB", "USD", "GBP", "SGD", "EUR"].includes(currency);
const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

function raiseGrounded(output: ValuationOutputDto): boolean {
  const kind = output.transactionSources?.roundRaiseAmount?.kind;
  return supportedCurrency(output.currency) && (kind === "company_stated" || kind === "analyst")
    && positive(output.roundRaiseAmount) && (!chequeGrounded(output) || output.roundRaiseAmount >= output.investmentAmount);
}

export function transactionGrounded(output: ValuationOutputDto | null | undefined): boolean {
  return !!output && valuationGrounding(output, true).ask && chequeGrounded(output) && raiseGrounded(output)
    && positive(output.askingPostMoney) && Math.abs(output.askingPostMoney - output.askingPreMoney - output.roundRaiseAmount!) < 1e-8;

}
export function chequeText(output: ValuationOutputDto, zh: boolean): string {
  return chequeGrounded(output) ? `${output.currency} ${millions(output.investmentAmount)}M` : (zh ? "未填写" : "not entered");
}

/** ARR line for memos and exports: the figure only when it comes from the materials or an analyst; never the model placeholder. */
export function arrLine(output: ValuationOutputDto, zh: boolean, opts?: { publicFiling?: boolean }): string {
  const metricName = output.arrBasis?.metric === "revenue" ? (zh ? "营业收入" : "Revenue")
    : output.arrBasis?.metric === "mrr" ? (zh ? "MRR 年化" : "Annualized MRR") : "ARR";
  if (!supportedCurrency(output.currency)) return zh ? "基金币种缺失或暂不支持，未折算收入" : "Revenue unavailable in this fund currency";
  if (output.arrBasis?.kind === "analyst_cleared" || output.arrBasis?.issue) return `${metricName} · ${arrBasisLabel(output.arrBasis, zh)}`;
  if (output.arrBasis?.kind === "unverified_conflict") return zh ? `${metricName}：材料间有冲突，尚未核实，不填数字` : `${metricName} figures conflict. No single figure has been adopted.`;
  if (valuationGrounding(output, zh).arr) return `${metricName} ${output.currency} ${millions(output.currentArr!)}M · ${arrBasisLabel(output.arrBasis, zh, opts)}`;
  if (output.arrBasis?.originalCurrency && output.arrBasis.kind !== "fx_missing" && positive(output.currentArr)) {
    return zh ? "收入汇率口径待核对，未采用折算金额" : "The exchange rate requires review. Converted revenue withheld.";
  }
  if (output.arrBasis?.kind === "fx_missing") return `${metricName} · ${arrBasisLabel(output.arrBasis, zh, opts)}`;
  return zh ? `${metricName}：材料未给出` : `No supported ${metricName} figure is available for the model.`;
}

/** Transaction line that never states a default pre-money or a default cheque as if it were the deal's. */
export function groundedTransaction(output: ValuationOutputDto, zh: boolean): string {
  return formatTransaction(output, zh);
}

function partialTransaction(output: ValuationOutputDto, zh: boolean): string {
  if (!supportedCurrency(output.currency)) return zh ? "请在基金设置核对币种，暂停交易测算" : "Check fund currency before calculating the transaction";
  const raise = raiseGrounded(output) ? `${output.currency} ${millions(output.roundRaiseAmount!)}M` : (zh ? "模型未采用" : "not in model");
  const ask = valuationGrounding(output, zh).ask ? `${output.currency} ${millions(output.askingPreMoney)}M` : (zh ? "模型未采用" : "not in model");
  return zh
    ? `本轮投前报价：${ask} · 整轮募资：${raise} · 本基金拟投：${chequeText(output, zh)}`
    : `Pre-money ask: ${ask} · Total raise: ${raise} · Fund cheque: ${chequeText(output, zh)}`;
}

/** Model range line, or the reason no range is shown. */
export function groundedRange(output: ValuationOutputDto, zh: boolean): string {
  const g = valuationGrounding(output, zh);
  if (!g.range) {
    const reasons = g.missing.filter((m) => !/报价|ask/.test(m));
    if (zh) return "缺依据，不出估值：" + reasons.join("；");
    return "Valuation range withheld. " + reasons.map(reason => reason[0]!.toUpperCase() + reason.slice(1) + ".").join(" ");
  }
  if (output.consensus.suppressed) return output.consensus.suppressionReason ?? (zh ? "口径不一致，未合成综合价" : "Consensus suppressed");
  const trial = trialReasons(output, zh).length > 0;
  const bounds = `${output.currency} ${Number(output.consensus.low.toFixed(6))}M – ${Number(output.consensus.high.toFixed(6))}M`;
  return zh ? `${trial ? "模型试算区间" : "模型估值区间"}：${bounds}（中位 ${Number(output.consensus.mid.toFixed(6))}M）`
    : `${trial ? "Illustrative range" : "Model range"} ${bounds} (midpoint ${Number(output.consensus.mid.toFixed(6))}M)`;
}
