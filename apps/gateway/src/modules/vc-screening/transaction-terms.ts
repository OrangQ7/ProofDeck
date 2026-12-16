import type { VcEvidenceItem } from "./types.js";

export interface TransactionSource {
  kind: "company_stated" | "analyst" | "assumption" | "deal_check";
  evidenceId?: string;
  citation?: string;
}

export interface TransactionSources {
  askingPreMoney: TransactionSource;
  roundRaiseAmount: TransactionSource;
  investmentAmount: TransactionSource;
}

/** Where the model's ARR comes from, in its original currency, so a converted or unverified figure never passes as a plain fact. */
export interface ArrBasis {
  evidenceId?: string;
  /** "reconciled": settled by an analyst from the company's own documents only, so still provisional. */
  kind: "verified" | "reconciled" | "company_stated" | "unverified_conflict" | "analyst" | "assumption" | "fx_missing";
  /** For "fx_missing": the basis the figure would have had with a rate. */
  settled?: ArrBasis["kind"];
  /** Original amount in full units, before any conversion. */
  originalAmount?: number;
  originalCurrency?: string;
  /** Units of original currency per unit of model currency; entered by a person in the valuation draft. */
  fxRate?: number;
  /** Non-USD leg of the explicitly supplied exchange rate. */
  fxCurrency?: string;
  metric?: "arr" | "mrr" | "revenue";
  citation?: string;
  author?: string;
}

type QuotedTerm = { amount: number; source: TransactionSource };
export const quotedFields = {
  askingPreMoney: /(?:投前估值|\bpre[- ]money(?: valuation)?\b)/i,
  roundRaiseAmount: /(?:本轮\s*(?:(?:pre-?)?(?:seed|[a-d]|种子|天使)\+?\s*轮?\s*)?(?:拟|计划|目标)?(?:融资|募资)(?:金额|总额)?(?:拟融|拟募)?|整轮(?:融资|募资)(?:金额|总额)?|\b(?:total (?:round|raise)|round size|round target|raising)\b)/i,
};

const currencyToken = "USD|US\\$|\\$|美元|CNY|RMB|人民币|[¥￥]|GBP|£|EUR|€|SGD";
const amountPattern = new RegExp(`^(?:${currencyToken})?\\s*(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?\\s*(million\\b|billion\\b|thousand\\b|bn\\b|[kmb]\\b|千万|百万|万|亿)?\\s*(?:${currencyToken})?(?![\\d,%]|\\.\\d|\\s*%)`, "i");
const amountBeforePattern = new RegExp(`(?:^|[\\s(（@:,，;；])((?:${currencyToken})\\s*(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?\\s*(?:million\\b|billion\\b|thousand\\b|bn\\b|[kmb]\\b|千万|百万|万|亿)?|(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?\\s*(?:million\\b|billion\\b|thousand\\b|bn\\b|[kmb]\\b|千万|百万|万|亿)?\\s*(?:${currencyToken}))\\s*$`, "i");
const amountScale: Record<string, number> = { thousand: .001, k: .001, million: 1, m: 1, billion: 1000, bn: 1000, b: 1000, 万: .01, 百万: 1, 千万: 10, 亿: 100 };
const currencyAliases: Record<string, string> = { "$": "USD", "US$": "USD", 美元: "USD", RMB: "CNY", 人民币: "CNY", "¥": "CNY", "￥": "CNY", "£": "GBP", "€": "EUR" };
const normalizeCurrency = (token: string) => currencyAliases[token] ?? token;

/** Amounts stated right after (or right before, e.g. "$2.5M pre-money valuation") a label, with an explicit currency. Ranges and bare numbers are skipped. */
export function quotedAmounts(text: string, label: RegExp): Array<{ millions: number; amount: number; currency: string }> {
  const found: Array<{ millions: number; amount: number; currency: string }> = [];
  const parse = (raw: string) => {
    const amount = amountPattern.exec(raw);
    if (!amount) return null;
    const codes = [...new Set([...amount[0].matchAll(new RegExp(currencyToken, "gi"))].map((code) => normalizeCurrency(code[0].toUpperCase())))];
    if (codes.length !== 1) return null;
    const millions = Number(amount[1]!.replace(/,/g, "") + (amount[2] ?? "")) * (amountScale[amount[3]?.toLowerCase() ?? ""] ?? .000001);
    return millions > 0 && Number.isFinite(millions) ? { millions, amount: Math.round(millions * 1e6), currency: codes[0]!, len: amount[0].length } : null;
  };
  for (const match of text.matchAll(new RegExp(label.source, "gi"))) {
    const rest = text.slice(match.index + match[0].length).replace(/^\s*(?:[:：=]|为|约|is|of)?\s*/i, "");
    const after = parse(rest);
    if (after) {
      if (!/^\s*(?:[~～–—-]|至|到|or\b|to\b)/i.test(rest.slice(after.len))) found.push({ millions: after.millions, amount: after.amount, currency: after.currency });
      continue;
    }
    const prefix = text.slice(Math.max(0, match.index - 40), match.index);
    const beforeMatch = amountBeforePattern.exec(prefix);
    if (!beforeMatch) continue;
    const beforePrefix = prefix.slice(0, beforeMatch.index);
    if (/(?:[~～–—<>≤≥-]=?|至|到|至少|超过|不低于|\b(?:to|or|over|above|under|at least|up to|more than|less than)\b)\s*$/i.test(beforePrefix)) continue;
    const before = parse(beforeMatch[1]!.trim());
    if (before) found.push({ millions: before.millions, amount: before.amount, currency: before.currency });
  }
  return found;
}

/** Use explicit, same-currency terms. Competing quotes require analyst selection. */
export function extractQuotedTransaction(evidence: VcEvidenceItem[], currency: string) {
  const matches: Record<keyof typeof quotedFields, Map<number, TransactionSource>> = {
    askingPreMoney: new Map(), roundRaiseAmount: new Map(),
  };
  for (const item of evidence) {
    if (item.disabledAt || item.publicLead || item.evidenceType === "analyst_note") continue;
    for (const key of Object.keys(quotedFields) as Array<keyof typeof quotedFields>) {
      for (const quote of quotedAmounts(item.quotedText, quotedFields[key])) {
        if (quote.currency !== normalizeCurrency(currency.toUpperCase()) || matches[key].has(quote.millions)) continue;
        matches[key].set(quote.millions, { kind: "company_stated", evidenceId: item.id, citation: `${item.materialTitle} · ${item.locationValue}` });
      }
    }
  }
  const unique = (key: keyof typeof quotedFields): QuotedTerm | undefined => {
    const quote = matches[key].size === 1 ? matches[key].entries().next().value : undefined;
    return quote && { amount: quote[0], source: quote[1] };
  };
  return { askingPreMoney: unique("askingPreMoney"), roundRaiseAmount: unique("roundRaiseAmount") };
}

/** Compare recurring-revenue snapshots of the same granularity. A year-only
 * observation cannot be presumed to be December or silently discarded. */
export function currentRunRates<T extends { period: string | null }>(items: T[]): T[] {
  const year = (item: T) => Number(/20\d{2}/.exec(item.period ?? "")?.[0] ?? 0);
  const latest = items.reduce((y, item) => Math.max(y, year(item)), 0);
  const current = items.filter(item => !year(item) || year(item) === latest);
  const snapshot = (item: T) => /^(?:20\d{2})-(Q?)(\d{1,2})$/.exec(item.period ?? "");
  const last = new Map<string, number>();
  for (const item of current) {
    const m = snapshot(item);
    if (m) last.set(m[1]!, Math.max(last.get(m[1]!) ?? 0, Number(m[2])));
  }
  return current.filter(item => {
    const m = snapshot(item);
    return !m || Number(m[2]) === last.get(m[1]!);
  });
}


/** Show a unique disclosure in source currency, even if the fund model needs FX.
 * No implicit conversion or inference from investor cheques. */
export function originalTransaction(evidence: VcEvidenceItem[]) {
  const unique = (label: RegExp) => {
    const quotes = new Map<string,{ amount:number; currency:string; evidenceId:string }>();
    for (const item of evidence) {
      if (item.disabledAt || item.publicLead || item.evidenceType === "analyst_note") continue;
      for (const {amount,currency} of quotedAmounts(item.quotedText,label)) {
        quotes.set(currency + ":" + amount, {amount,currency,evidenceId:item.id});
      }
    }
    return quotes.size===1 ? [...quotes.values()][0] : undefined;
  };
  return { pre:unique(quotedFields.askingPreMoney), round:unique(quotedFields.roundRaiseAmount) };
}
