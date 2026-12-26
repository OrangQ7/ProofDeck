import { cleanCitation, formatNativeMoney } from "./text";
import type { ArrBasisDto, TransactionSourceDto, ValuationOutputDto } from "./api";

const millions = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

export function fmtMoneyM(val: number | null | undefined, currency: string): string {
  if (val == null || !Number.isFinite(val)) return "—";
  const unit = ({ CNY: "¥", RMB: "¥", GBP: "£", EUR: "€", USD: "$" } as Record<string, string>)[currency] ?? `${currency} `;
  return `${unit}${millions.format(val)}M`;
}

export function formatTransaction(output: ValuationOutputDto, zh: boolean): string {
  const money = (value: number) => `${output.currency} ${value}M`;
  const raise = money(output.roundRaiseAmount ?? output.investmentAmount);
  const assumed = Object.values(output.transactionSources ?? {}).some((source) => source.kind === "assumption");
  const note = assumed ? (zh ? " · 含待核对的模型假设" : " · Includes unconfirmed model assumptions") : "";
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
  if (!basis || basis.kind === "assumption") return zh ? "模型占位值 · 材料里没有可用的 ARR" : "Placeholder · no usable ARR in the materials";
  if (basis.kind === "fx_missing") {
    const figure = formatNativeMoney(basis.originalAmount ?? 0, basis.originalCurrency, zh);
    return zh ? `缺汇率：材料披露 ${figure}，暂未折算为基金币种；请在「估值」页填写汇率` : `No exchange rate: materials state ${figure}; enter FX rate in Valuation to convert`;
  }
  if (basis.kind === "analyst") return zh ? "分析师手动输入" : "Entered by analyst";
  const metric = basis.metric === "mrr" ? "MRR × 12" : basis.metric === "revenue" ? (zh ? "营业收入" : "Revenue") : "ARR";
  const status = basis.kind === "reconciled" ? (zh ? `对账后暂用（${basis.author ?? "—"}），合同和流水待独立核实` : `Provisional, reconciled from company documents by ${basis.author ?? "—"}`)
    : basis.kind === "verified" ? (zh ? `人工已核实（${basis.author ?? "—"}）` : `Verified by ${basis.author ?? "—"}`)
    : basis.kind === "unverified_conflict" ? (zh ? "材料有冲突，暂取最低值试算，未核实" : "Sources conflict; lowest figure used for a trial run")
      : opts?.publicFiling ? (zh ? "公开披露" : "Public filing") : (zh ? "公司提供 · 未核实" : "Company-stated · unverified");
  const rawAmt = basis.originalAmount ? (basis.metric === "mrr" ? basis.originalAmount / 12 : basis.originalAmount) : null;
  const amount = rawAmt != null ? formatNativeMoney(rawAmt, basis.originalCurrency, zh) : "—";
  const fx = basis.fxRate ? (zh ? `，按假设汇率 ${basis.fxRate >= 1 ? basis.fxRate : (1 / basis.fxRate).toFixed(1)} 人民币/美元换算` : `, converted at an assumed ${basis.fxRate >= 1 ? basis.fxRate : (1 / basis.fxRate).toFixed(1)} CNY/USD`) : "";
  return `${status} · ${metric} ${amount}${fx}${basis.citation ? ` · ${cleanCitation(basis.citation)}` : ""}`;
}

/** Why a valuation range is only a trial calculation; empty when its inputs support a cheap/fair/expensive call. */
export function trialReasons(output: ValuationOutputDto, zh: boolean): string[] {
  const reasons: string[] = [];
  const kind = output.arrBasis?.kind;
  const metricName = output.arrBasis?.metric === "revenue" ? (zh ? "营业收入" : "Revenue") : "ARR";
  if (kind === "assumption") reasons.push(zh ? `${metricName} 是占位值` : `${metricName} is a placeholder`);
  if (kind === "fx_missing") reasons.push(zh ? `缺汇率，${metricName} 还没折算` : `no exchange rate, so ${metricName} is a placeholder`);
  if (kind === "reconciled") reasons.push(zh ? `${metricName} 是暂用值，待独立核实` : `${metricName} is provisional`);
  if (kind === "unverified_conflict") reasons.push(zh ? `${metricName} 冲突未核实` : `the ${metricName} conflict is unresolved`);
  if (output.peersAssumed) reasons.push(zh ? "可比公司倍数是模型默认值" : "peer multiples are model defaults");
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
  const arr = kind === "company_stated" || kind === "reconciled" || kind === "verified" || kind === "analyst";
  const askKind = output.transactionSources?.askingPreMoney?.kind;
  const ask = Boolean(askKind) && askKind !== "assumption";
  const missing: string[] = [];
  if (!kind || kind === "assumption") missing.push(zh ? "材料里没有可用的 ARR / 收入" : "no usable ARR or revenue in the materials");
  if (kind === "fx_missing") missing.push(zh ? "收入币种与基金币种不同，还没填汇率" : "no exchange rate for the revenue currency");
  if (kind === "unverified_conflict") missing.push(zh ? "ARR / 收入在材料间有冲突，尚未核实" : "ARR / revenue conflicts across materials");
  if (output.peersAssumed) missing.push(zh ? "可比公司倍数还是模型默认值，没有填真实可比" : "comparable multiples are model defaults");
  if (!ask) missing.push(zh ? "材料没有给出本轮投前报价" : "no pre-money ask in the materials");
  return { arr, ask, range: arr && !output.peersAssumed, missing };
}

/** The fund cheque counts only when it was entered for this deal; the fund-wide default is an assumption and is not printed. */
export function chequeGrounded(output: ValuationOutputDto | null | undefined): boolean {
  const kind = output?.transactionSources?.investmentAmount?.kind;
  return Boolean(kind) && kind !== "assumption";
}
export function chequeText(output: ValuationOutputDto, zh: boolean): string {
  return chequeGrounded(output) ? `${output.currency} ${output.investmentAmount}M` : (zh ? "未填写" : "not entered");
}

/** ARR line for memos and exports: the figure only when it comes from the materials or an analyst; never the model placeholder. */
export function arrLine(output: ValuationOutputDto, zh: boolean, opts?: { publicFiling?: boolean }): string {
  const metricName = output.arrBasis?.metric === "revenue" ? (zh ? "营业收入" : "Revenue") : "ARR";
  if (valuationGrounding(output, zh).arr) return arrBasisLabel(output.arrBasis, zh, opts);
  if (output.arrBasis?.kind === "fx_missing") return `${metricName} · ${arrBasisLabel(output.arrBasis, zh, opts)}`;
  if (output.arrBasis?.kind === "unverified_conflict") return zh ? `${metricName}：材料间有冲突，尚未核实，不填数字` : `${metricName}: sources conflict and are unverified; no figure used`;
  return zh ? `${metricName}：材料未给出` : `${metricName}: not in the materials`;
}

/** Transaction line that never states a default pre-money or a default cheque as if it were the deal's. */
export function groundedTransaction(output: ValuationOutputDto, zh: boolean): string {
  if (valuationGrounding(output, zh).ask && chequeGrounded(output)) return formatTransaction(output, zh);
  const ask = valuationGrounding(output, zh).ask ? `${output.currency} ${output.askingPreMoney}M` : (zh ? "材料未给出" : "not in the materials");
  return zh
    ? `本轮投前报价：${ask} · 本基金拟投：${chequeText(output, zh)}`
    : `Pre-money ask: ${ask} · Fund cheque: ${chequeText(output, zh)}`;
}

/** Model range line, or the reason no range is shown. */
export function groundedRange(output: ValuationOutputDto, zh: boolean): string {
  const g = valuationGrounding(output, zh);
  if (!g.range) return `${zh ? "缺依据，不出估值" : "No valuation without evidence"}：${g.missing.filter((m) => !/报价|ask/.test(m)).join(zh ? "；" : "; ")}`;
  if (output.consensus.suppressed) return output.consensus.suppressionReason ?? (zh ? "口径不一致，未合成综合价" : "Consensus suppressed");
  const trial = trialReasons(output, zh).length > 0;
  return `${zh ? (trial ? "模型试算区间" : "模型估值区间") : trial ? "Trial model range" : "Model range"}：${output.currency} ${output.consensus.low}M – ${output.consensus.high}M（${zh ? "中位" : "Mid"} ${output.consensus.mid}M）`;
}
