import { transactionClauses } from "./transaction-scope.js";
export { transactionClauses } from "./transaction-scope.js";
import { extractAllClaimFields } from "./claim-service.js";
import type { VcDealSummary, VcEvidenceItem } from "./types.js";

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
  /** Machine-readable reason for withholding the metric before any ARR-dependent calculation. */
  issue?: "unclear" | "currency" | "period" | "run_rate";
  evidenceId?: string;
  /** "reconciled": settled by an analyst from the company's own documents only, so still provisional. */
  kind: "verified" | "reconciled" | "company_stated" | "unverified_conflict" | "analyst" | "analyst_cleared" | "assumption" | "fx_missing";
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
  roundRaiseAmount: /(?:本轮\s*(?:(?:pre-?)?(?:seed|[a-d]|种子|天使)\+?\s*轮?\s*)?(?:拟|计划|目标)?(?:融资|募资)(?:金额|总额)?(?:拟融|拟募)?|整轮(?:融资|募资)(?:金额|总额)?|\b(?:total (?:round(?: size)?|raise)|round size|round target|raising)\b)/i,
};

const currencyToken = "USD|US\\$|SGD|SG?\\$|新加坡元|新币|\\$|美元|CNY|RMB|人民币|[¥￥]|GBP|£|EUR|€";
const amountUnit = String.raw`(?:(?:million|billion|thousand|[bm]n|mm|[kmb])\b|十亿|千万|百万|千|万|亿)`;
const amountDigits = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)`;
const amountPattern = new RegExp(String.raw`^(?:${currencyToken})?\s*(${amountDigits})(\.\d+)?\s*(${amountUnit})?\s*(?:${currencyToken})?(?![\d%a-z]|[.,]\d|\s*%)`, "i");
const amountBeforePattern = new RegExp(String.raw`(?:^|[\s(（@:,，;；])((?:${currencyToken})\s*${amountDigits}(?:\.\d+)?\s*${amountUnit}?|${amountDigits}(?:\.\d+)?\s*${amountUnit}?\s*(?:${currencyToken}))\s*$`, "i");
const amountScale: Record<string, number> = { thousand: .001, k: .001, million: 1, mn: 1, mm: 1, m: 1, billion: 1000, bn: 1000, b: 1000, 千: .001, 十亿: 1000, 万: .01, 百万: 1, 千万: 10, 亿: 100 };
const currencyAliases: Record<string, string> = { "$": "USD", "US$": "USD", "S$": "SGD", "SG$": "SGD", 新加坡元: "SGD", 新币: "SGD", 美元: "USD", RMB: "CNY", 人民币: "CNY", "¥": "CNY", "￥": "CNY", "£": "GBP", "€": "EUR" };
const normalizeCurrency = (token: string) => currencyAliases[token] ?? token;

/** Amounts stated right after (or right before, e.g. "$2.5M pre-money valuation") a label, with an explicit currency. Ranges and bare numbers are skipped. */
export function quotedAmounts(text: string, label: RegExp, options: { signedBalance?: boolean } = {}): Array<{ millions: number; amount: number; currency: string }> {
  const found: Array<{ millions: number; amount: number; currency: string }> = [];
  const parse = (raw: string) => {
    // A signed balance such as net cash can be zero or negative; an asking price or round cannot.
    const mark = options.signedBalance ? new RegExp(`^(?:(${currencyToken})\\s*)?([+−-])\\s*`, "i").exec(raw) : null;
    const retainedCurrency = mark?.[1] ?? "";
    const unsigned = mark ? retainedCurrency + raw.slice(mark[0].length) : raw;
    const amount = amountPattern.exec(unsigned);
    // MM denotes millions with an explicit currency. Never reinterpret "mm"
    // (millimetres) as a monetary scale or fall back to the leading digits.
    if (!amount || (amount[3]?.toLowerCase() === "mm" && amount[3] !== "MM")) return null;
    if (/^[千百万亿]/.test(unsigned.slice(amount[0].length).trimStart())) return null;
    const codes = [...new Set([...amount[0].matchAll(new RegExp(currencyToken, "gi"))].map((code) => normalizeCurrency(code[0].toUpperCase())))];
    if (codes.length !== 1) return null;
    const sign = mark && mark[2] !== "+" ? -1 : 1;
    const millions = sign * Number(amount[1]!.replace(/,/g, "") + (amount[2] ?? "")) * (amountScale[amount[3]?.toLowerCase() ?? ""] ?? .000001);
    return (options.signedBalance || millions > 0) && Number.isFinite(millions)
      ? { millions, amount: Math.round(millions * 1e6), currency: codes[0]!, len: amount[0].length + (mark?.[0].length ?? 0) - retainedCurrency.length }
      : null;
  };
  for (const match of text.matchAll(new RegExp(label.source, "gi"))) {
    const rest = text.slice(match.index + match[0].length).replace(/^\s*(?:[:：=]|为|(?:is|of|an?)\b)?\s*/i, "");
    if (/^(?:约|大约|[~≈]|\b(?:about|approximately|around|roughly|circa|approx\.?)\b)/i.test(rest)) continue;
    const after = parse(rest);
    if (after) {
      if (!/^\s*(?:[+~～–—-]|至|到|左右|上下|or\b|to\b)/i.test(rest.slice(after.len))) found.push({ millions: after.millions, amount: after.amount, currency: after.currency });
      continue;
    }
    const prefix = text.slice(Math.max(0, match.index - 40), match.index);
    const beforeMatch = amountBeforePattern.exec(prefix);
    if (!beforeMatch) continue;
    const beforePrefix = prefix.slice(0, beforeMatch.index);
    if (/(?:[~～–—<>≤≥≈-]=?|至|到|至少|超过|不低于|约|大约|\b(?:to|or|over|above|under|at least|up to|more than|less than|about|approximately|around|roughly)\b)\s*$/i.test(beforePrefix)) continue;
    const before = parse(beforeMatch[1]!.trim());
    if (before) found.push({ millions: before.millions, amount: before.amount, currency: before.currency });
  }
  return found;
}

const postLabel = /(?:投后估值|\bpost[- ]money(?: valuation)?\b)/i;
function stagesOf(text: string): string[] {
  const matches = text.match(/\b(?:pre[- ]?)?seed\b|\bseries\s+[a-l]\b|(?:种子|天使|(?:pre[- ]?)?[a-l]\+?)\s*轮/gi) ?? [];
  return [...new Set(matches.map(label => label.toLowerCase().replace(/[-\s]/g,"")
    .replace("种子轮","seed").replace(/^([a-l])轮$/,"series$1")))];
}

// Bind a term to the named round in its own clause. A following unlabeled
// price may continue that list, but never fills a different round's gap.
function financingClauses(text:string) {
  let stage: string | undefined;
  return transactionClauses(text).map(({clause,scope})=>{
    const labels=stagesOf(clause);
    if(scope!=="current") stage=undefined;
    else if(labels.length) stage=labels.length===1 ? labels[0] : "ambiguous";
    else if(!quotedFields.askingPreMoney.test(clause) && !quotedFields.roundRaiseAmount.test(clause) &&
      !postLabel.test(clause) && !/\b(?:fund|our) (?:investment|cheque|check)\b|本基金/i.test(clause)) stage=undefined;
    return {clause,scope,stage};
  });
}

// A headline amount that explicitly includes selling shareholders is not
// the cash received by the company, even if the split is on another line.
export function includesSecondary(evidence: VcEvidenceItem[]) {
  return evidence.some(item=>!item.disabledAt && !item.publicLead && item.evidenceType!=="analyst_note" &&
    transactionClauses(item.quotedText).some(({clause})=>{
      if(/\b(?:previous|prior|last|hypothetical|example|competitor|without|no|excludes?)\b|上(?:一)?轮|去年|假设|友商|不含|不包括|不涉及/i.test(clause))return false;
      return /\b(?:round|raise|financing|funding|proceeds|transaction|total)\b.{0,50}\b(?:includes?|including|contains?|comprises?|consists? of|of which)\b.{0,55}\bsecondary\b|(?:本轮|整轮|融资|募资|交易总额).{0,30}(?:包含|含有|包括|其中|含).{0,24}老股/i.test(clause);
    }));
}

export function mixedActiveRounds(evidence: VcEvidenceItem[]) {
  const stages=new Set<string>();
  for(const item of evidence){
    if(item.disabledAt || item.publicLead || item.evidenceType==="analyst_note") continue;
    for(const {clause,scope,stage} of financingClauses(item.quotedText)){
      if(scope!=="current" || !stage || !/\d/.test(clause) ||
        !/money|raising|round|funding|financing|cheque|check|investment|估值|募资|融资|本基金|轮/i.test(clause))continue;
      stages.add(stage);
      if(stages.size>1 || stage==="ambiguous")return true;
    }
  }
  return false;
}

function inRound(stage:string|undefined, selected:string|undefined, mixed:boolean){
  if(!stage)return !mixed;
  return selected ? stage===selected : !mixed;
}

/** Use explicit, same-currency terms. Competing quotes require analyst selection. */
export function extractQuotedTransaction(evidence: VcEvidenceItem[], currency: string, stage?:string) {
  const selected=stagesOf(stage??"")[0], mixed=mixedActiveRounds(evidence);
  const post=new Set<string>();
  const conflictingCurrency=new Set<string>();
  const matches: Record<keyof typeof quotedFields, Map<number, TransactionSource>> = {
    askingPreMoney: new Map(), roundRaiseAmount: new Map(),
  };
  for (const item of evidence) {
    if (item.disabledAt || item.publicLead || item.evidenceType === "analyst_note") continue;
    const current = financingClauses(item.quotedText)
      .filter(item => item.scope === "current" && inRound(item.stage,selected,mixed)).map(item => item.clause).join("; ");
    for(const q of quotedAmounts(current,postLabel))post.add(q.currency+":"+q.amount);
    for (const key of Object.keys(quotedFields) as Array<keyof typeof quotedFields>) {
      const amounts = key === "roundRaiseAmount" ? primaryRoundAmounts(current) : quotedAmounts(current, quotedFields[key]);
      for (const quote of amounts) {
        if (quote.currency !== normalizeCurrency(currency.toUpperCase())) {
          conflictingCurrency.add(key);
          continue;
        }
        if (matches[key].has(quote.millions)) continue;
        matches[key].set(quote.millions, { kind: "company_stated", evidenceId: item.id, citation: `${item.materialTitle} · ${item.locationValue}` });
      }
    }
  }
  const unique = (key: keyof typeof quotedFields): QuotedTerm | undefined => {
    const quote = !conflictingCurrency.has(key) && matches[key].size === 1 ? matches[key].entries().next().value : undefined;
    return quote && { amount: quote[0], source: quote[1] };
  };
  const pre=unique("askingPreMoney"), round=unique("roundRaiseAmount");
  // A stated post-money inconsistent with the primary proceeds needs review.
  // Keep the ask visible, without presenting a derived stake as grounded.
  if(round && includesSecondary(evidence)) return {askingPreMoney:pre,roundRaiseAmount:undefined};
  if(pre && round && post.size && (post.size!==1 ||
    !post.has(normalizeCurrency(currency.toUpperCase())+":"+Math.round((pre.amount+round.amount)*1e6)))) {
    return {askingPreMoney:pre,roundRaiseAmount:undefined};
  }
  return {askingPreMoney:pre,roundRaiseAmount:round};
}

/** Compare recurring-revenue snapshots of the same granularity. A year-only
 * observation cannot be presumed to be December or silently discarded. */
export function currentRunRates<T extends { period: string | null }>(items: T[]): T[] {
  const year = (item: T) => Number(/20\d{2}/.exec(item.period ?? "")?.[0] ?? 0);
  const latest = items.reduce((y, item) => Math.max(y, year(item)), 0);
  const current = items.filter(item => !year(item) || year(item) === latest);
  // Keep fiscal and calendar snapshots separate, and compare a half-year
  // only to another half-year, a quarter only to a quarter, etc.
  const snapshot = (item: T) => /^((?:FY)?20\d{2}-[QH]?)(\d{1,2})$/.exec(item.period ?? "");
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


type RoundContext = Pick<VcDealSummary, "stage" | "companyName">;

// Intake and the model accept a direct seed term. Only the disclosure view
// (with a selected deal) also reports completed financings by that issuer.
function disclosedRounds(text: string, deal?: RoundContext) {
  if (!/\b(?:seed|series\s+[a-l])\b/i.test(text)) return [];
  const seedLabel = /\b(?:in\s+)?(?:pre[- ]?)?seed\s+(?:(?:funding|financing)(?:\s+round)?|round)\b/i;
  const seriesLabel = /\b(?:in\s+)?series\s+[a-l](?:\s+(?:(?:funding|financing)\s+)?round|\s+fundrais(?:ing|e))?\b/i;
  const directRound = new RegExp(String.raw`^(?:(?:[•*-]|our|(?:we (?:are )?)?raising|(?:current |our )?(?:raise|funding|round|ask|target))\s*[:=]?\s*)?(?:an?\s+)?(?:(?:${currencyToken})\s*[\d,.]+\s*${amountUnit}?\s+)?(?:(?:pre[- ]?)?seed|series\s+[a-l])\s+(?:round|funding|financing)\b`, "i");
  return text.split(/[;；\n]|\.\s+(?=[A-Z])/).flatMap(sentence => {
    const series = sentence.match(/\bseries\s+[a-l]\b|\b(?:pre[- ]?)?seed(?=\s+(?:funding|financing|round)\b)/gi);
    if (series?.length !== 1 || (deal && series[0]!.toLowerCase().replace(/^pre[- ]?seed$/,"pre-seed") !== deal.stage.toLowerCase())) return [];
    const seed = /\bseed$/i.test(series[0]!);
    const lead = sentence.trim().replace(/^#*\s*(?:today,\s*)?/i,"");
    const firstPerson = /\bwe(?:['’](?:re|ve)|\s+(?:are|have))?\s+(?:(?:pleased|excited|happy)\s+to\s+)?(?:announc(?:e|ing)|raised|completed|closed)\b/i;
    const namedIssuer = deal && lead.toLowerCase().startsWith(deal.companyName.toLowerCase()) &&
      /^\s+(?:(?:has|is)\s+)?(?:announc(?:es|ed|ing)|raised|completed|closed)\b/i.test(lead.slice(deal.companyName.length));
    // Standalone terms can appear after a KPI on the same slide.
    const terms = /\b(?:arr|mrr|customers?|clients?|pre[- ]money)\b/i.test(lead) ? lead.split(/[|•]|,(?!\d)/).map(part => part.trim()) : [lead];
    const directTerms = terms.some(clause => directRound.test(clause));
    if (!directTerms && (!deal || (!namedIssuer && !firstPerson.test(sentence)))) return [];
    if (/\b(?:last year|previously|prior|previous|historical|ago|about|approximately|around|roughly)\b|\+/i.test(sentence)) return [];
    const amounts = quotedAmounts(sentence, seed ? seedLabel : seriesLabel);
    if (!amounts.length) return [];
    const fields = extractAllClaimFields(sentence);
    return amounts.filter(q => fields.some(f => f.metricKey === "funding_raised" &&
      f.normalizedValueNumeric === q.amount && f.normalizedUnit === q.currency));
  });
}

/** Only call on current issuer clauses. Include explicit "£2m seed round" wording
 * alongside labeled amounts, regardless of which consumer needs the total. */
export function primaryRoundAmounts(clause: string) {
  return [...quotedAmounts(clause, quotedFields.roundRaiseAmount), ...disclosedRounds(clause)];
}

/** Show a unique disclosure in source currency, even if the fund model needs FX.
 * No implicit conversion or inference from investor cheques. */
export function originalTransaction(evidence: VcEvidenceItem[], deal: RoundContext) {
  const selected=stagesOf(deal.stage)[0], mixed=mixedActiveRounds(evidence);
  const unique = (label: RegExp) => {
    const quotes = new Map<string,{ amount:number; currency:string; evidenceId:string }>();
    for (const item of evidence) {
      if (item.disabledAt || item.publicLead || item.evidenceType === "analyst_note") continue;
      const amounts = financingClauses(item.quotedText).flatMap(({clause, scope, stage}) => {
        if(scope==="current" && !inRound(stage,selected,mixed))return [];
        // A completed, issuer-matched round can be reported as history, never used as an active ask.
        if (scope !== "current" && scope !== "completed") return [];
        const terms = scope === "current" ? quotedAmounts(clause, label) : [];
        if (label === quotedFields.roundRaiseAmount) terms.push(...disclosedRounds(clause, deal));
        return terms;
      });
      for (const {amount,currency} of amounts) {
        quotes.set(currency + ":" + amount, {amount,currency,evidenceId:item.id});
      }
    }
    return quotes.size===1 ? [...quotes.values()][0] : undefined;
  };
  return { pre:unique(quotedFields.askingPreMoney), round:includesSecondary(evidence)?undefined:unique(quotedFields.roundRaiseAmount) };
}
