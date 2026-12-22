import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { statementClaims, summaryStep, calendarSpan } from "./statement-claims.js";
import { transactionClauses } from "./transaction-scope.js";
import { isPublicLead, PUBLIC_LEAD_SOURCE_KIND } from "./extraction-source.js";
import { ambiguousMeasure, ambiguousSubperiod, countScope, employeeSubset, explicitSubperiod, separateMeasure, withoutSubperiods } from "./extraction-boundaries.js";
import { companyCustomers, companySales, notCompanySales } from "./operating-measure-scope.js";
import { VcImportError } from "./import-service.js";
import type { VcClaimConflict, VcClaimItem, VcEvidenceItem, VcMissingInformation } from "./types.js";

type ClaimType = VcClaimItem["claimType"];
type EvidenceType = VcEvidenceItem["evidenceType"];
interface ExtractedFields { dimensionKey: string | null; criterionKey: string | null; metricKey: string | null; valueType: string | null; normalizedValueNumeric: number | null; normalizedValueText: string | null; normalizedUnit: string | null; periodLabel: string; }
interface EvidenceRow { location_type: VcEvidenceItem["locationType"]; material_id:string; material_title:string; content_hash:string; transcribed:number|null; block_index: number; location_value: string; id: string; deal_id: string; quoted_text: string; evidence_type: EvidenceType; source_kind: string; source_version_id: string; }

const DIMENSIONS: Array<[string, RegExp]> = [
  ["team", /founder|cofounder|team|hiring|创始人|联合创始人|团队|招聘/i],
  ["problem", /problem|pain point|workflow|痛点|问题|工作流/i],
  ["market", /\b(?:tam|sam|som|market)\b|市场|赛道/i],
  ["product", /product|platform|technology|deployment|产品|平台|技术|部署/i],
  ["traction", /\b(?:arr|mrr|nrr|revenue|retention|churn|customer|client|growth)\b|收入|营收|留存|流失|客户|增长/i],
  ["business_gtm", /\b(?:gtm|sales|channel|pricing|pipeline)\b|go.to.market|渠道|销售|定价/i],
  ["competition_moat", /competitor|competition|moat|patent|竞争|壁垒|专利/i],
  ["financing_deal", /funding|fundraise|raised|valuation|financing|round|融资|募资|估值/i],
];

function hash(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }
function claimTypeForEvidence(type: EvidenceType): ClaimType { return type === "external_evidence" ? "verified_fact" : type; }
function baseState(type: ClaimType): VcClaimItem["verificationState"] { return type === "verified_fact" ? "confirmed" : type === "founder_claim" ? "plausible" : "unknown"; }
function confidence(type: ClaimType): number | null { return type === "verified_fact" ? 0.95 : type === "founder_claim" ? 0.8 : type === "analyst_note" ? 0.7 : null; }
function parseNumber(raw: string, suffix?: string): number {
  const number = Number(raw.replace(/,/g, "")); const token = (suffix ?? "").toLowerCase();
  const multiplier = token === "k" || token === "thousand" || token === "千" ? 1_000 : token === "m" || token === "mn" || token === "million" || token === "百万" ? 1_000_000 : token === "千万" ? 10_000_000 : token === "b" || token === "bn" || token === "billion" || token === "十亿" ? 1_000_000_000 : token === "万" ? 10_000 : token === "亿" ? 100_000_000 : 1;
  const scaled = number * multiplier;
  return Math.abs(scaled) > 1e9 ? Number(scaled.toFixed(4)) : Math.round(scaled * 1e6) / 1e6;
}
// Only carry a trailing magnitude across a plain list of amounts. Mixed
// explicit units (e.g. 8000万元、1.2亿元) still belong to their own values.
function sharedSeriesSuffix(text: string): string | undefined {
  return /分别(?:为|是)\s*(?:-?\d[\d,]*(?:\.\d+)?\s*(?:、|，|及|和)\s*)+-?\d[\d,]*(?:\.\d+)?\s*(千万|百万|十亿|千|万|亿)\s*(?:美元|人民币|元)/.exec(text)?.[1];
}
// MM is a financial scale only in a denominated amount. Lowercase "mm"
// is a length and cannot fall back to an unscaled MRR or purchase price.
// Keep the source quotation untouched and preserve the span for lookups.
const mmUnit = /((?:\b(?:USD|GBP|EUR|SGD|CNY|RMB|HKD|AUD|CAD|NZD)|(?:US|SG|S|HK|AU?|CA?|NZ)?\$|[£€¥￥]|美元|英镑|欧元|人民币|港币|港元)\s*)?(-?\d[\d,]*(?:\.\d+)?\s*)(mm)(?![a-z])(\s*(?:(?:USD|GBP|EUR|SGD|CNY|RMB|HKD|AUD|CAD|NZD)\b|美元|英镑|欧元|人民币|港币|港元))?/gi;
function monetaryMillions(text: string): string {
  if(!/\d\s*mm(?![a-z])/i.test(text))return text;
  // A shared trailing MM or two separately scaled endpoints still describe
  // a range. Mask the whole range before either endpoint can be reused.
  const range = /\d[\d,]*(?:\.\d+)?\s*(?:mm)?\s*(?:USD|GBP|EUR|SGD|CNY|RMB|美元|英镑|欧元|人民币)?\s*(?:[-–—~～]|to\b|or\b|至|到)\s*(?:USD|GBP|EUR|SGD|CNY|RMB|美元|英镑|欧元|人民币|(?:US|SG|S|HK|AU?|CA?|NZ)?\$|[£€¥￥])?\s*\d[\d,]*(?:\.\d+)?\s*(?:mm)?/gi;
  return text.replace(range, span => /mm/i.test(span) ? ";".repeat(span.length) : span)
    .replace(mmUnit, (span, before="", amount, scale, after="") => {
      if (scale !== "MM" || (!before && !after) || (before && after && currency(before) !== currency(after)))
        return ";".repeat(span.length);
      return before + amount + "mn" + after;
    });
}

// Derive the displayed precision from the quotation, not trailing zeros in
// the normalized value. 97.41 亿 is rounded to millions, 97.410 亿 to 100,000.
export function reportedStep(quote: string, value: number): number {
  quote = monetaryMillions(quote);
  const compact = summaryStep(quote,value);
  if(compact)return compact;
  let best = Infinity;
  const rowUnit = unitMeaning(/[（(]\s*((?:千|万|百万|亿)元|(?:USD|CNY|RMB|SGD|GBP|EUR|[$£€¥￥])\s*(?:[KMB]|[MB]N|['’]000))\s*[）)]/i.exec(quote)?.[1]);
  const sharedScale = sharedSeriesSuffix(quote);
  for (const m of quote.matchAll(/(-?\d[\d,]*(?:\.\d+)?)\s*(千万|百万|十亿|千|万|亿|thousand|million|billion|[bm]n|[kmb])?(?![a-z])/gi)) {
    const scale = m[2] ?? rowUnit.suffix ?? sharedScale;
    const printed=parseNumber(m[1]!,scale);
    if (printed!==value && !(value<0 && printed===-value && /(?:\bnet loss\b|净亏损)/i.test(quote)))continue;
    const decimals = m[1]!.split(".")[1]?.length ?? 0;
    best = Math.min(best, parseNumber("1", scale) / 10 ** decimals);
  }
  return Number.isFinite(best) ? best : 0;
}
function normalizePdfText(raw: string): string {
  // Chrome/macOS Chinese PDFs often emit Kangxi/CJK compatibility radicals (e.g. ⼊ U+2F0A, ⽑ U+2F51, ⺟ U+2E9F, ⼈ U+2F08).
  // Normalize only radical codepoints so full-width CJK punctuation (，：（）) is preserved.
  return raw.replace(/[\u2E80-\u2FDF０-９％]/g, (ch) => ch.normalize("NFKC"))
    .replace(/(?<=\d)[，．](?=\d)/g, ch => ch.normalize("NFKC"))
    .replace(/(?<=\d)[\u00a0\u2009\u202f](?=\d{3}(?!\d))/g, ",");
}
/** Currency written right after (万元人民币, million USD) or right before ($, ¥, USD) the number itself. */
function adjacentCurrency(text: string, start: number, end: number): string {
  const after = text.slice(end, end + 8); const before = text.slice(Math.max(0, start - 5), start);
  const tail = currency(after.split(/[，,（(；;。|\n]/)[0] ?? "");
  if (tail !== "currency_unspecified") return tail;
  const head = currency(before.split(/[，,；;。|\n]/).pop() ?? "");
  return head;
}
// Chinese names are checked before the bare 元 so 美元 and 新加坡元 are not read as CNY.
// Test qualified dollar symbols before the bare dollar fallback.
const regionalDollarCodes: Record<string,string> = {
  "HK$":"HKD", "A$":"AUD", "AU$":"AUD", "C$":"CAD", "CA$":"CAD", "NZ$":"NZD",
};
function regionalDollar(text: string): string | undefined {
  const token = /\b(?:HK|AU?|CA?|NZ)\$/i.exec(text)?.[0];
  return token ? regionalDollarCodes[token.toUpperCase()] : undefined;
}
function currency(text: string): string {
  const regional = regionalDollar(text);
  if (regional) return regional;
  const explicit = /\b(HKD|AUD|CAD|NZD|JPY|CHF|INR)(?=\b|\d)/i.exec(text);
  if (explicit) return explicit[1]!.toUpperCase();
  if (/港(?:元|币)/.test(text)) return "HKD";
  if (/日(?:元|圆)/.test(text)) return "JPY";
  if (/澳(?:元|币)/.test(text)) return "AUD";
  if (/加(?:元|币)/.test(text)) return "CAD";
  if (/\beuros?\b/i.test(text)) return "EUR";
  if (/\bSGD(?=\b|\d)|\bS(?:G)?\$|新加坡元|新币/i.test(text)) return "SGD"; if (/\bGBP(?=\b|\d)|£|英镑/i.test(text)) return "GBP"; if (/\bEUR(?=\b|\d)|€|欧元/i.test(text)) return "EUR"; if (/\b(?:CNY|RMB)(?=\b|\d)|[¥￥]|人民币/i.test(text)) return "CNY"; if (/\bUSD(?=\b|\d)|US\$|\$|美元|美金/i.test(text)) return "USD"; if (/元/i.test(text)) return "CNY"; return "currency_unspecified"; }
const MONTH_MAP: Record<string, string> = {
  jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03",
  apr: "04", april: "04", may: "05", jun: "06", june: "06",
  jul: "07", july: "07", aug: "08", august: "08", sep: "09", sept: "09", september: "09",
  oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12",
};
// Capture day-first dates before stripping digits from the measurement text.
// Otherwise "31 March 2026 ARR £1.2m" can be read as "31 ARR".
const dayFirst = /\b(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[.,]?\s+(20\d{2})\b/i;
const monthFirst = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i;
const daySlash = /\b(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])\/(20\d{2})\b/;
function period(text: string): string {
  // Year-to-date figures ("2025 年 1—9 月", "2025 年前三季度", "9M 2025") are not full-year figures.
  const ytd = /(20\d{2})\s*年\s*1\s*[—–\-~至到]\s*(1[0-2]|[2-9])\s*月/.exec(text) ?? null;
  if (ytd) return `${ytd[1]}-YTD${ytd[2]!.padStart(2, "0")}`;
  const ytdQ = /(20\d{2})\s*年\s*前\s*(三|二|一)\s*季度/.exec(text);
  if (ytdQ) return `${ytdQ[1]}-YTD${({ 一: "03", 二: "06", 三: "09" } as Record<string, string>)[ytdQ[2]!]}`;
  const subperiod = explicitSubperiod(text);
  if (subperiod) return subperiod;
  const namedDate = dayFirst.exec(text) ?? monthFirst.exec(text);
  const numericDate = daySlash.exec(text);
  const dmy = namedDate ?? (numericDate && (Number(numericDate[1])>12 || /£|\bGBP\b/i.test(text)) ? numericDate : null);
  if (dmy) {
    const month = namedDate ? MONTH_MAP[namedDate[1]!.toLowerCase()]! : dmy[2]!.padStart(2, "0");
    const year = namedDate ? namedDate[2]! : dmy[3]!;
    const span = /\b(year|quarter|three months|six months|nine months|twelve months)\s+(?:ended|ending|to)\s*$/i.exec(text.slice(0,dmy.index))?.[1]?.toLowerCase();
    const partial = /\b(two|four|five|seven|eight|ten|eleven|1[01]|[2-9])\s+months\s+(?:ended|ending|to)\s*$/i.exec(text.slice(0,dmy.index));
    if(partial){
      const names=["","","two","","four","five","","seven","eight","","ten","eleven"];
      const length=Number(partial[1])||names.indexOf(partial[1]!.toLowerCase());
      return year+"-"+month+"-"+length+"M";
    }
    if (span === "year" || span === "twelve months") return year;
    return year + "-" + month + (span ? (span === "six months" ? "-6M" : span === "nine months" ? "-9M" : "-3M") : "");
  }
  const ytdEn = /\b(9|6|3)M\s*['’]?(20\d{2}|\d{2})\b/i.exec(text);
  if (ytdEn) return (ytdEn[2]!.length === 2 ? "20" : "") + ytdEn[2] + "-YTD0" + ytdEn[1];
  // Month-level snapshots must stay distinct (e.g. Jan 2025 vs Dec 2025 / end of 2025) so sequential growth is never flagged as a conflict.
  const zhMonth = /(20\d{2})\s*年\s*(1[0-2]|0?[1-9])\s*月/.exec(text);
  if (zhMonth) return `${zhMonth[1]}-${zhMonth[2]!.padStart(2, "0")}`;
  const enMonth = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?(?:(?:\s+\d{1,2}(?:st|nd|rd|th)?)?\s*,?\s*|-)(20\d{2})\b/i.exec(text);
  if (enMonth) return `${enMonth[2]}-${MONTH_MAP[enMonth[1]!.toLowerCase()]!}`;
  const isoMonth = /\b(20\d{2})-(0[1-9]|1[0-2])\b/.exec(text);
  if (isoMonth) return `${isoMonth[1]}-${isoMonth[2]}`;
  const endOfYear = /\bend\s+of\s+(20\d{2})\b|(20\d{2})\s*年底/i.exec(text);
  if (endOfYear) return `${endOfYear[1] ?? endOfYear[2]}-12`;
  const fiscal = /\bFY\s*['’]?(\d{2,4})\b/i.exec(text); if (fiscal) return `FY${fiscal[1]!.length === 2 ? `20${fiscal[1]}` : fiscal[1]}`;
  // A four-digit amount such as GBP 2000 万 is not the year of disclosure.
  const year = /\b(20\d{2})\b(?!\s*(?:千万|百万|十亿|千|万|亿|[kmb]n?\b|million\b|billion\b|thousand\b|%|美元|元))/i.exec(text);
  return year?.[1] ?? "unspecified";
}
function numericMatch(text: string, metricPattern: string, allowNegative = false): { raw: string; suffix?: string; index: number; end: number; matched: string } | null {
  // Latin magnitude letters must end the word, otherwise "12 months" would read as 12 million.
  // Never match a percentage (e.g. "58%" or "115%") or backtrack into a prefix digit ("5" from "58%").
  const sign = allowNegative ? "-?" : "";
  const number = `(?<![\\d.])(?<!\\d,)(${sign}\\d+(?:,\\d{3})*(?:\\.\\d+)?)(?!\\d|[,.]\\d|\\s*%)\\s*((?:k|m|b|mn|bn|thousand|million|billion)(?![a-z])|千万|百万|十亿|千|万|亿)?`;
  const currencyToken = "(?:USD|SGD|GBP|EUR|CNY|RMB|(?:US|SG|S)\\$|[$£€¥￥])?";
  const result = (match: RegExpExecArray | null) => match ? { raw: match[1]!, ...(match[2] ? { suffix: match[2] } : {}), index: match.index, end: match.index + match[0].length, matched: match[0] } : null;
  // When negatives are allowed, the gap after a label must not swallow the minus sign ("净利润 -3,200 万元").
  const gap = allowNegative ? "[^\\d。.;；|\\n\\-−]" : "[^\\d。.;；|\\n]";
  // A comma can introduce a qualifier, but not a separate named field.
  const nextField = String.raw`(?:[,，]\s*(?:(?:and|while|but)\s+)?(?:${monetaryLabel}|\b(?:rais(?:e[sd]?|ing)|funding|round size|cash(?: balance)?|net burn)\b|本轮融资|月净消耗|现金余额))`;
  const labelGap = `(?:(?!${nextField})(?:${gap}|\\.(?=\\d)))`;
  // "grew from X to Y" / "从 X 增长到 Y": the latest value is the one the claim asserts.
  const growth = new RegExp(`${metricPattern}(?:[^。.;；\\n]|\\.(?=\\d)){0,40}?(?:\\bto\\b|增长到|提升到|达到|到)[ \\t]*${currencyToken}[ \\t]*${number}`, "i").exec(text);
  if (growth) return result(growth);
  const before = new RegExp(`${number}[ \\t]*(?:USD|SGD|GBP|EUR|CNY|RMB|美元|英镑|欧元|人民币|新加坡元|新币|元|家(?:年度|企业|付费|活跃|标杆)*|个|名)?[ \\t]*(?:(?:in|of)[ \\t]+)?${metricPattern}`, "i").exec(text);
  if (before) return result(before);
  // Never cross sentence boundaries (. / 。 / ; / ；) when scanning after a metric label.
  return result(new RegExp(`${metricPattern}${labelGap}{0,30}${currencyToken}[ \\t]*${number}`, "i").exec(text));
}
/**
 * The round being raised, never a valuation: "$900 million Series C brings the valuation to $9.9 billion"
 * must give 900M. An amount right after "valuation (of|to|at)" / "valued at" / 估值, or right before "valuation", is skipped.
 */
function fundingMatch(text: string): { raw: string; suffix?: string; index: number; end: number; matched: string } | null {
  const amount = /(?:\b(?:US|SG|S)\$|[$£€¥￥]|\b(?:USD|GBP|EUR|CNY|RMB|SGD)\s*)?(?<!\d)(\d[\d,]*(?:\.\d+)?)(?![\d,]|\.\d|\s*%)\s*((?:k|m|b|mn|bn|thousand|million|billion)(?![a-z])|千万|百万|十亿|千|万|亿)?\s*(?:美元|人民币|新加坡元|新币|元|英镑|欧元)?/gi;
  const funding = /\b(?:raise[sd]?|raising|funding|financing|round|series\s+[a-l]|seed)\b|融资|募资|领投|(?<![a-z])[a-l]?\+?\s*轮/i;
  for (const m of text.matchAll(amount)) {
    if (!m[2] && !/[$£€¥￥]|USD|GBP|EUR|CNY|RMB|SGD|美元|人民币|元|英镑|欧元/i.test(m[0])) continue;
    const start = m.index ?? 0; const end = start + m[0].length;
    const before = text.slice(Math.max(0, start - 40), start); const after = text.slice(end, end + 30);
    if (/(?:valu(?:ation|ed|es)\b[^$\d]{0,25}|估值[^\d]{0,8})$/i.test(before) || /^\s*(?:(?:pre|post)[- ]?money\b|valuation|估值)/i.test(after)) continue;
    // In a one-line deck the ARR, cheque and round often sit side by side.
    // A nearby financing keyword cannot turn operating metrics into a raise.
    if (/\b(?:arr|mrr|turnover|revenue|cash|burn|profit|pre[- ]?money|post[- ]?money)\s*(?:is|of|was|[:=])?\s*$/i.test(before)
      || /^\s*(?:in\s+)?(?:arr|mrr|turnover|(?:annual recurring |monthly recurring )?revenue|cash|burn|profit)\b/i.test(after)) continue;
    if (/\b(?:in total|total of|to date|since inception|cumulative)\b|累计|合计|共计/i.test(before + after)) continue;
    // A cheque within a round is not the size of that round, even when the
    // second clause mentions the round again.
    if (/(?:拟投(?:入)?|认购(?:额|金额)?|单家机构(?:投资)?|本基金出资|(?:our |fund )?(?:cheque|check)(?: size)?|we (?:will |plan to )?invest)\s*(?:为|约|of|is|[:：])?\s*(?:人民币|美元|USD|RMB|CNY)?\s*$/i.test(before)
      || /^\s*(?:(?:[,，、]\s*)?(?:包含在本轮|计入本轮|included in (?:this|the) round)|(?:cheque|check)\b)/i.test(after)) continue;
    // Bind the amount to its printed currency before looking at nearby
    // equivalents. A lower bound or a range is not a precise round size.
    if (boundPrefix.test(before) || approximateTermPrefix.test(before)
        || /^\s*(?:\+|(?:[-–—~～]|to\b|至|到)\s*(?:[$£€¥￥\d]|GBP|USD|EUR))/i.test(after)) return null;
    if (funding.test(before) || funding.test(after)) return { raw: m[1]!, matched: m[0], ...(m[2] ? { suffix: m[2] } : {}), index: start, end };
  }
  return null;
}
function headcountMatch(text: string): { raw: string; suffix?: string } | null {
  const num = "(?<![a-zA-Z\\d])(\\d[\\d,]*(?:\\.\\d+)?)(?![\\d,]|\\.\\d|\\s*%)\\+?\\s*((?:k|thousand)(?![a-z])|千|万)?";
  const result = (match: RegExpExecArray | null) => match ? { raw: match[1]!, ...(match[2] ? { suffix: match[2] } : {}) } : null;
  const enBefore = new RegExp(`${num}\\s+(?:full[- ]time\\s+|total\\s+|active\\s+|current\\s+)?(?:employees?|staff|team\\s+members?|people|headcount)\\b`, "i").exec(text);
  if (enBefore) return result(enBefore);
  const zhBefore = new RegExp(`${num}\\s*(?:名|位|人)\\s*(?:全职|在职|正式)?(?:员工|团队成员)`).exec(text);
  if (zhBefore) return result(zhBefore);
  const zhLabelFirst = new RegExp(`(?:^|[，,。；;\\s])(?:现有|目前|公司|共有|拥有|现)?(?:全职|在职|正式)?(?:团队|员工)\\s*(?:共|约|超过|达到?|有)?\\s*${num}\\s*(?:名|位|余?人)`).exec(text);
  if (zhLabelFirst) return result(zhLabelFirst);
  const enTeamOf = new RegExp(`\\bteam\\s+of\\s+${num}\\b`, "i").exec(text);
  if (enTeamOf) return result(enTeamOf);
  const labeled = new RegExp(`(?:员工(?:总?数|人数|规模)|团队(?:人数|规模)|在职人数|headcount|employee\\s+count|employees?|staff\\s+size)\\s*(?:达到|为|约|超过|共|有|:|：|is|are|of|~)?\\s*${num}\\s*(?:名|位|人|employees?|staff)?(?![次天周月年%倍万元亿])`, "i").exec(text);
  return result(labeled);
}
/** What earlier passages of the same document tell us about the next one (table header years, units, series years). */
export interface ExtractionContext {
  yearColumns?: string[]; seriesYears?: string[]; unitHint?: string;
  tableSpanHints?: string[]; statement?: "group" | "standalone"; parentProfitLabel?: boolean;
  filingYear?: string; quarter?: number; section?: "summary" | "ytd" | "quarters" | "other";
  trailingLabel?: string; partialHeader?: string[]; pendingMonth?: string;
  dates?: string[]; suppressTable?: boolean; ambiguousColumns?: boolean;
}

const quarterNumber = (n: string) => Number(n) || "一二三四".indexOf(n) + 1;
const closePeriod = (year: string, q: number) => year + "-YTD" + String(q * 3).padStart(2, "0");
const summaryMetric = /^(?:营业总?收入|归属于上市公司股东的(?:扣除非经常性损益后?的)?净利润|扣除非经常性损益后?的净利润|净利润|归母净利润)$/;
const profitPrefix = /^(?:归属于上市公司股东的|扣除非经常性损益)/;
function headerContext(ctx: ExtractionContext, text: string, next: ExtractionContext) {
  const heading = /(20\d\d)\s*年\s*(年度|第[一二三四1-4]季度)报告(?:摘要)?$/.exec(text);
  if (heading && !ctx.filingYear) {
    next.filingYear = heading[1]!;
    if (heading[2]!.startsWith("第")) next.quarter = quarterNumber(heading[2]![1]!);
  }
  if (/^(?:UNAUDITED )?(?:CONDENSED )?CONSOLIDATED (?:BALANCE SHEETS?|STATEMENTS? OF )/i.test(text) ||
      /^RECONCILIATION OF .*NON-GAAP/i.test(text)) {
    delete next.yearColumns;
    delete next.tableSpanHints;
    delete next.ambiguousColumns;
    delete next.dates;
    delete next.pendingMonth;
    delete next.unitHint;
    next.suppressTable = /RECONCILIATION|CASH FLOWS|BALANCE SHEETS?/i.test(text);
  }
  // Deduplication can leave a single pair of date labels for parallel quarter and year columns.
  if (ctx.tableSpanHints?.length && !ctx.suppressTable) {
    const month = /^([A-Za-z]+)\.?\s+\d{1,2},?$/.exec(text);
    if (month && MONTH_MAP[month[1]!.toLowerCase()]) next.pendingMonth = MONTH_MAP[month[1]!.toLowerCase()]!;
    else if (ctx.pendingMonth && /^20\d\d$/.test(text)) {
      const dates = [...(ctx.dates ?? []), text + "-" + ctx.pendingMonth];
      next.dates = dates;
      delete next.pendingMonth;
      if (dates.length === 2 && dates[0]!.slice(0,4) !== dates[1]!.slice(0,4)) {
        next.yearColumns = ctx.tableSpanHints.flatMap(span => dates.map(d =>
          span === "FY" ? d.slice(0,4) : d + "-" + span));
        delete next.tableSpanHints;
        delete next.dates;
      }
    }
  }
  if (!ctx.filingYear) return;
  const year = ctx.filingYear;
  const compact = text.replace(/\s/g, "");
  delete next.trailingLabel;
  if (ctx.quarter && /年初至报告期末/.test(compact) && /增减|报告期末比/.test(compact)) next.section = "summary";
  if (/^(?:\d+、)?合并年初(?:至|到)报告期末利润表$/.test(compact)) {
    next.section = "ytd";
    next.statement = "group";
    delete next.yearColumns;
  }
  if (ctx.section === "ytd" && ctx.quarter && /^项目本期发生额上期发生额/.test(compact)) {
    next.yearColumns = [closePeriod(year,ctx.quarter), closePeriod(String(Number(year)-1),ctx.quarter)];
  }
  if (/^(?:\d+、)?合并年初(?:至|到)报告期末现金流量表/.test(compact)) {
    next.section = "other";
    delete next.statement;
    delete next.yearColumns;
  }
  if (/^分?第一季度(?:第二季度第三季度第四季度)?$/.test(compact) && !ctx.quarter) {
    next.section = "quarters";
    next.yearColumns = [1,2,3,4].map(q => year + "-Q" + q);
  }
  if (/^(?:主要会计数据)?20\d\d年20\d\d年本[年期]比上年/.test(compact)) {
    next.section = "summary";
    next.partialHeader = [...compact.matchAll(/20\d\d/g)].map(m => m[0]);
  } else if (ctx.partialHeader?.length === 2 && /增减.*20\d\d年$/.test(compact)) {
    next.partialHeader = [...ctx.partialHeader, compact.slice(-5,-1)];
  }
  if (/^(?:基本每股收益|稀释每股收益|加权平均净资产收益率|20\d\d年末|非经常性损益项目)/.test(compact)) {
    next.section = "other";
    delete next.partialHeader;
    delete next.yearColumns;
  }
  if (ctx.section === "summary" || ctx.section === "quarters") {
    const candidate = (ctx.trailingLabel ?? "") + compact;
    if (candidate.length < 45 && !/\d/.test(candidate) && (profitPrefix.test(candidate) || /^归属/.test(candidate))) {
      next.trailingLabel = candidate;
    }
  }
}

// The sign convention is boilerplate, not evidence of a loss. Leave the actual number's sign intact.
const signInstruction = /[（(]\s*(?:净)?亏损以\s*[“"‘']?\s*[-－−–—]\s*[”"’']?\s*号?填列\s*[）)]/g;
const cleanStatementText = (text: string) => text.replace(signInstruction, "")
  .replace(/[－−]\s*(?=[$£€¥￥\d]|USD|CNY|GBP|EUR|RMB|SGD)/gi, "-")
  .replace(/-((?:HK|AU?|CA?|NZ|SG?|US)?[$£€¥￥]|USD|CNY|GBP|EUR|RMB|SGD)\s*(?=\d)/gi, "$1-");
function profitMetric(label: string): string {
  if (/扣非净利润|(?:扣除)?非经常性损益后?的?净利润/.test(label)) return "net_income_adjusted";
  if (/(?:公司)?所有者的净利润|归母净利润|归属于(?:母公司|上市公司)(?:所有者|股东)的?净利润/.test(label)) return "net_income_parent";
  return "net_income";
}
const parentProfit = /^(?:\d+[.、]\s*)?归属于(?:母公司|上市公司)(?:所有者|股东)的?净利润$/;


const YEAR_TOKEN = /(?:FY\s*['’]?)?20\d{2}(?:\s*年)?/gi;
function yearsIn(fragment: string): string[] {
  const range = /(20\d{2})\s*年?\s*(?:至|到|~|—|-)\s*(20\d{2})\s*年?/.exec(fragment);
  if (range) {
    const start = Number(range[1]); const end = Number(range[2]);
    if (end >= start && end - start <= 8) return Array.from({ length: end - start + 1 }, (_, i) => String(start + i));
  }
  return [...fragment.matchAll(/\b(20\d{2})\b/g)].map((m) => m[1]!);
}

/** Carry header years, the stated unit and series years from one passage to the next passage of the same document. */
export function updateExtractionContext(ctx: ExtractionContext, rawText: string): ExtractionContext {
  const text = normalizePdfText(rawText).trim();
  const next: ExtractionContext = { ...ctx };
  headerContext(ctx, text, next);
  const statement = /^(合并|母公司)?(利润表|资产负债表|现金流量表|所有者权益变动表)$/.exec(text);
  if (statement) return statement[2] === "利润表" ? { statement: statement[1] === "母公司" ? "standalone" : "group" } : {};
  if (/^(?:[一二三四五六七八九十]+、)?(?:财务报表附注|公司基本情况|公司基本信息)$/.test(text)) return {};
  delete next.parentProfitLabel;
  if (ctx.statement === "group" && ctx.yearColumns && parentProfit.test(text)) next.parentProfitLabel = true;
  const header = /^(?:指标|项目(?:\s*附注)?|科目|年份|年度|metric|item|year|单位[:：]?\S{0,4})?\s*((?:(?:FY\s*['’]?)?20\d{2}\s*(?:年度?)?(?:\s+|$)){2,8})$/i.exec(text);
  const spanHits = [...text.matchAll(/\b(three|six|nine|twelve)\s+months\s+ended(?:\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?)?|\b(quarter|year)\s+ended(?:\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?)?/gi)].map((m) => {
    const w = (m[1] ?? m[3] ?? "").toLowerCase();
    const monRaw = (m[2] ?? m[4] ?? "").replace(/\.$/, "").toLowerCase();
    const mon = monRaw ? MONTH_MAP[monRaw] : undefined;
    const span = w === "three" || w === "quarter" ? "3M" : w === "six" ? "6M" : w === "nine" ? "9M" : "FY";
    return mon && span !== "FY" ? `${mon}-${span}` : span;
  });
  // The first fiscal quarter often has just a single pair of comparison
  // columns. Keep the actual end month, even when it is in the prior year.
  const singleSpan = spanHits.length === 1 && !next.suppressTable &&
    /^(?:(?:three|six|nine|twelve) months|quarter|year) ended\s*$/i.test(text);
  if (spanHits.length >= 2 || singleSpan) {
    next.tableSpanHints = spanHits;
    delete next.ambiguousColumns;
    delete next.dates;
    delete next.pendingMonth;
    delete next.yearColumns;
  }
  if (header) {
    delete next.ambiguousColumns;
    const rawCols = [...header[1]!.matchAll(YEAR_TOKEN)].map((m) => m[0].replace(/\s|年/g, "").toUpperCase().replace(/^FY['’]?/, "FY"));
    if (new Set(rawCols).size < rawCols.length) {
      const spans = next.tableSpanHints;
      // Identical years can also denote actual vs forecast, restated figures
      // or currency translations. Only assign periods with a complete header.
      if (!spans || spans.length < 2 || rawCols.length % spans.length || new Set(spans).size !== spans.length) {
        next.ambiguousColumns = true;
        delete next.yearColumns;
      } else {
        const groupSize = rawCols.length / spans.length;
        next.yearColumns = rawCols.map((yr, idx) => {
          const span = spans[Math.floor(idx / groupSize)]!;
          return span === "FY" ? yr : yr + "-" + span;
        });
      }
    } else {
      const span = next.tableSpanHints?.length === 1 ? next.tableSpanHints[0] : undefined;
      next.yearColumns = span && span !== "FY" ? rawCols.map(y => y + "-" + span) : rawCols;
    }
    delete next.tableSpanHints;
  }
  const unit = /单位\s*[:：]\s*((?:人民币\s*)?(?:十亿|千万|百万|亿|万|千)?(?:美元|人民币|元)|USD\s*M|\$M|USD\s*K|\$K)/i.exec(text);
  if (unit) {
    next.unitHint = unit[1]!;
  }
  // Annual accounts commonly put €m or £'000 in a separate column header.
  const moneyUnit = /^(?:\(?\s*)?((?:GBP|EUR|USD|CNY|RMB|SGD|[$£€¥￥])\s*(?:['’]000|k|mn?|bn?|thousands?|millions?|billions?))(?:\s*\)?)(?:\s+\1)*$/i.exec(text);
  if (moneyUnit) next.unitHint = moneyUnit[1]!;
  const enUnit = /\(\s*(?:all\s+)?(?:amounts?\s+)?(?:in\s+)?(?:(?:USD|GBP|EUR|CNY|RMB|SGD|[$£€¥￥])\s*)?(thousands|millions|billions)\b/i.exec(text);
  if (enUnit) {
    const explicit = currency(text);
    const curPrefix = explicit === "currency_unspecified" ? "" : explicit + " ";
    const s = enUnit[1]!.toLowerCase();
    next.unitHint = `${curPrefix}${s.toUpperCase()}`;
  }
  const seriesYears = /分别为|分别是|respectively/i.test(text) ? yearsIn(text.split(/分别为|分别是|respectively/i)[0] ?? "") : yearsIn(text.slice(0, 40));
  if (seriesYears.length >= 2) next.seriesYears = seriesYears;
  return next;
}

/** Monetary multiplier and currency implied by a unit label such as 亿元, 万元, USD M. */
function unitMeaning(label: string | undefined): { suffix?: string; currency?: string } {
  if (!label) return {};
  const l = label.replace(/\s/g, "").toUpperCase();
  if (/^(?:K|THOUSANDS?|M|MILLIONS?|B|BILLIONS?)$/.test(l)) return { suffix: l.startsWith("B") ? "b" : l.startsWith("M") ? "m" : "k" };
  const scaled = /^(GBP|EUR|USD|CNY|RMB|SGD|[$£€¥￥])(K|['’]000|MN?|BN?|THOUSANDS?|MILLIONS?|BILLIONS?)?$/.exec(l);
  if (scaled) {
    const scale = scaled[2];
    return { currency: currency(scaled[1]!), suffix: scale ? (scale.startsWith("B") ? "b" : scale.startsWith("M") ? "m" : "k") : undefined };
  }
  const cur = /美元|USD|\$/.test(l) ? "USD" : /CNY|RMB|元/.test(l) ? "CNY" : undefined;
  const withCur = (suffix?: string) => ({ ...(suffix ? { suffix } : {}), ...(cur ? { currency: cur } : {}) });
  if (/USDB|CNYB|\$B/.test(l)) return withCur("b");
  if (/十亿|千万/.test(l)) return withCur(l.includes("十亿") ? "十亿" : "千万");
  if (/百万/.test(l) || /USDM|CNYM|\$M/.test(l)) return withCur("m");
  if (/亿/.test(l)) return withCur("亿");
  if (/万/.test(l)) return withCur("万");
  if (/千|USDK|CNYK|\$K/.test(l)) return withCur("k");
  return withCur();
}

const ROW_METRICS: Array<[string, RegExp, string]> = [
  ["gross_margin", /^(?:主营业务)?(?:综合)?毛利率$|^gross\s*margin$/i, "percent"],
  ["revenue", /^(?:营业总?收入|营业收入|总营收|营收|总收入|收入|total\s+net\s+sales|(?:group\s+)?turnover|(?:total\s+|net\s+|total\s+net\s+)?revenues?)$/i, "money"],
  ["net_income_adjusted", /^(?:扣非净利润|扣除非经常性损益后?的?净利润)$/, "money"],
  ["net_income_parent", /^(?:归母净利润|归属于(?:母公司|上市公司)(?:所有者|股东)的?净利润)$/, "money"],
  ["net_income", /^(?:净利润|净亏损|net\s+income|net\s+profit|net\s+loss|(?:profit|loss)\s+(?:after\s+tax(?:ation)?|for\s+the\s+year))$/i, "money"],
  ["customer_count", /^(?:付费客户(?:数)?|客户数(?:量)?|paying\s+customers|customers)$/i, "count"],
  ["headcount", /^(?:员工(?:人数|总数)?|团队人数|headcount|employees)$/i, "count"],
  ["arr", /^(?:ARR|annual recurring revenue|年度?经常性收入)$/i, "money"],
  ["mrr", /^(?:MRR|monthly recurring revenue|月度?经常性收入)$/i, "money"],
];

// A dash or n/a occupies its column; it is not a zero or a reason to
// recast the neighbouring observation as undated.
const emptyTableCell = /^(?:[–—-]|n\/?a|\(n\/?a\)|not (?:reported|disclosed))$/i;
const statementCode = String.raw`(?:USD|GBP|EUR|SGD|CNY|RMB|(?:US|SG|S)\$|[$£€¥￥])`;
const statementAmount = String.raw`(?:${statementCode}\s*)?[-−]?\d[\d,]*(?:\.\d+)?(?:\s*%|\s*(?:[mb]n|[kmb]|thousand|million|billion)\b|\s*(?:千万|百万|十亿|[千亿万]))?`;
const statementCell = String.raw`(?:\(\s*${statementAmount}\s*\)|${statementAmount}|[–—-]|n\/?a|\(n\/?a\)|not (?:reported|disclosed))`;
const isStatementCell = new RegExp(`^${statementCell}$`,"i");
const amountPrefix = new RegExp(`^${statementCode}\\s*`,"i");
const amountValue = /^(-?\d[\d,]*(?:\.\d+)?)\s*(%|[mb]n|[kmb]|thousand|million|billion|千万|百万|十亿|[千亿万])?$/i;

function tableCellFields(label: string, cells: string[], years: string[], ctx: ExtractionContext, unitHint?: string): ExtractedFields[] {
  const spec = ROW_METRICS.find(([, re]) => re.test(label));
  if (!spec || cells.length !== years.length) return [];
  const kind = spec[2];
  const metricKey = ctx.statement === "standalone" && (spec[0] === "revenue" || spec[0] === "net_income")
    ? spec[0] + "_standalone" : spec[0];
  const defined = cells.filter(v => v && !emptyTableCell.test(v));
  // A row may state its unit once instead of repeating it in every cell.
  // A statement-wide currency or scale applies to money, never to headcount.
  const rowUnit = unitHint?.trim() ?? "";
  const explicitUnit = unitMeaning(rowUnit);
  const percentUnit = /^(?:%|pct\.?|per\s*cent(?:age)?|百分比)$/i.test(rowUnit);
  if (/‰|\b(?:bps|basis points?)\b|基点|百分点/i.test(rowUnit)) return [];
  if (kind !== "percent" && (/%|\b(?:pct|per\s*cent(?:age)?)\b|百分比|占比/i.test(rowUnit) || defined.some(v => v.includes("%")))) return [];
  if (kind === "percent" && /^gross margin$/i.test(label) && !percentUnit && !defined.every(v => v.endsWith("%"))) return [];
  if (kind !== "money" && (explicitUnit.currency || currency(rowUnit) !== "currency_unspecified" || defined.some(v => amountPrefix.test(v)))) return [];
  const unit = kind === "money" && !rowUnit ? unitMeaning(ctx.unitHint) : explicitUnit;
  const loss = /亏损|loss/i.test(label);
  return cells.flatMap((raw, i) => {
    if (!raw || emptyTableCell.test(raw)) return [];
    const isParenNeg = /^\(.*\)$/.test(raw);
    const clean = raw.replace(/[()]/g, "").trim().replace(amountPrefix,"").replace("−", "-");
    const number = amountValue.exec(clean);
    if (!number) return [];
    // The printed currency belongs to this cell, not the row's other cells.
    const cellCurrency = currency(raw);
    const currencyName = cellCurrency === "currency_unspecified" ? unit.currency ?? cellCurrency : cellCurrency;
    if (kind === "count" && isParenNeg) return [];
    if (kind === "percent" && number[2] && number[2] !== "%") return [];
    let numeric = parseNumber(number[1]!, kind === "percent" ? undefined : number[2] ?? unit.suffix);
    if (kind === "count" && (!Number.isSafeInteger(numeric) || numeric < 0)) return [];
    if ((loss || isParenNeg) && numeric > 0) numeric = -numeric;
    const dimensionKey = metricKey === "headcount" ? "team" : "traction";
    const cadence = metricKey === "arr" ? "/year" : metricKey === "mrr" ? "/month" : "";
    const normalizedUnit = kind === "percent" ? "percent" : kind === "count" ? "count" : currencyName + cadence;
    return [{ dimensionKey, criterionKey: `${dimensionKey}.overall`, metricKey, valueType: "number", normalizedValueNumeric: numeric, normalizedValueText: null, normalizedUnit, periodLabel: years[i]! }];
  });
}

/** Read explicit cells against the adjacent comparative statement header. */
function extractTableRow(text: string, ctx: ExtractionContext): ExtractedFields[] | null {
  const years = ctx.yearColumns;
  if (!years || years.length < 2) return null;
  // Some embedded fonts decode the currency glyph as "!". Accept it only
  // between a statement label and a numeric cell with an explicit table unit.
  const normalizedRow = ctx.unitHint ? text.replace(/\s+!\s+(?=[(\d])/g," ") : text;
  const cleaned = cleanStatementText(normalizedRow).replace(/\.{3,}|…+/g, " ").trim().replace(/^(Total net sales|Revenues?|Net income)\s+\(\d{1,2}\)(?=\s)/i,"$1");
  const continued = ctx.parentProfitLabel && /^[（(]净亏损以/.test(text.trim()) && /^-?\d/.test(cleaned);
  const row = new RegExp(`^(.{1,40}?)\\s*(?:[（(]\\s*([^()（）]{1,12})\\s*[)）])?\\s+((?:${statementCell}\\s+){1,7}${statementCell})\\s*$`,"i").exec(continued ? "归母净利润 " + cleaned : cleaned);
  if (!row) return null;
  const label = row[1]!.trim().replace(/^(?:[一二三四五六七八九十]+、|\d+[.、]|其中[:：]|加[:：]|减[:：])\s*/, "").replace(/[:：]$/, "");
  const cells = [...row[3]!.matchAll(new RegExp(statementCell,"gi"))].map(m => m[0].trim());
  if (cells.length !== years.length || /\d/.test(label)) {
    return ctx.section === "summary" || ctx.section === "quarters" || ctx.statement || ctx.dates || ROW_METRICS.some(([,re])=>re.test(label)) ? [] : null;
  }
  // A wrapped continuation like "revenue" after "Cost of" is not a revenue row in a PDF.
  if (/^revenues?$/i.test(label) && /^[a-z]/.test(label)) return [];
  return tableCellFields(label,cells,years,ctx,row[2]);
}

const forecastVerbEn = String.raw`(?:expect(?:s|ed|ing)?|forecast(?:s|ed|ing)?|guidance|outlook|project(?:ed|ing)|target(?:s|ing)?|anticipat(?:e|es|ed|ing))`;
const forecastVerbZh = String.raw`(?:预计|预测|预估|估计|展望|预期|预算|目标)`;
const operatingLabel = String.raw`(?:\b(?:[AM]RR|revenues?|sales|gross margin|net (?:income|profit)|customers?|headcount)\b|营业总?收入|营收|收入|毛利率|净利润|客户数|员工数)`;
const datedPrefix = String.raw`(?:(?:FY\s*)?20\d{2}(?:\s*年(?:度)?|\s+)\s*)?`;
// Bare "projects" is normally a noun; require a financial object or a subject.
const projectVerb = String.raw`(?:\bproject(?:s)?\s+(?=${datedPrefix}${operatingLabel})|\b(?:we|it|management|(?:our|the)\s+(?:board|group|company|team))\s+projects?\s+that\b)`;
const budgetSubject = String.raw`(?:\bbudget(?:ed)?\s*(?:for\s+|[:：]\s*)?(?:total\s+|net\s+)?${operatingLabel}|${operatingLabel}\s+budget\b|(?:目标|预算|估计)\s*(?:为|是|[:：])?\s*(?:总)?${operatingLabel}|${operatingLabel}\s*(?:目标|预算)|${operatingLabel}[^;；，。]{0,42}[（(]\s*(?:目标|预算|budget)\s*[）)])`;
const forecastCue = new RegExp(String.raw`\b${forecastVerbEn}\b|${projectVerb}|预计|预测|预估|展望|预期|${budgetSubject}`, "i");

// Do not turn a target into actual performance, including outside AI review.
// "Beat our target" / "超过预期" describe results, not guidance.
function operatingForecast(text: string): boolean {
  const subject = text.replace(/\b(?:surpass(?:ed|ing)?|exceed(?:ed|ing)?|beat)\s+(?:our\s+)?(?:original\s+|prior\s+)?(?:guidance|budget|target|expectations?)\b|\b(?:below|above|under|over|within|in line with)\s+(?:the\s+)?budget\b|(?:超过|超出|超|低于|符合|达到|好于|不及|高于|较)(?:预期|预算)/gi, "");
  return forecastCue.test(subject);
}

const reportingDate = String.raw`(?:(?:in|for|as of)\s+)?(?:(?:\b(?:Q[1-4]|H[12])\s+(?:FY\s*)?|${Object.keys(MONTH_MAP).join("|")})\.?\s*20\d{2}|(?:FY\s*)?20\d{2}(?:\s*年(?:度|\s*(?:1[0-2]|0?[1-9])\s*月)?|-\d\d|\s*Q[1-4])?)(?:\s*[:：]\s*|\s*)`;
const leadingReportingDate = new RegExp("^(?:" + reportingDate + ")", "i");
function leadingPeriod(first: string): string | undefined {
  const lead = leadingReportingDate.exec(first)?.[0];
  if (!lead || period(first.slice(lead.length)) !== "unspecified") return undefined;
  const value = period(lead);
  return value === "unspecified" ? undefined : value;
}
const clauseLead = String.raw`^\s*(?:(?:and|but|while|whereas|with)\s+|(?:而|并|但|同时)\s*)?(?:(?:we|it|management|(?:our|the)\s+(?:board|group|company|team))\s+|(?:公司|管理层|本公司|本集团)\s*)?(?:${reportingDate})?`;
const forecastLead = new RegExp(String.raw`${clauseLead}(?:${budgetSubject}|(?:${operatingLabel}\s*(?:(?:is|was|were|are)\s+|[:：]\s*)?)?(?:\b${forecastVerbEn}\b|${projectVerb}|${forecastVerbZh}))`, "i");
const reportedLead = new RegExp(String.raw`${clauseLead}(?:\b(?:actual|reported|recorded|recogni[sz]ed|revenues?\s+recogni[sz]ed)\b|实际|已确认|确认收入|已实现|已披露)`, "i");

// Split only at an explicit change of basis. A list of targets remains one
// forecast, and commas within dates or numbers are not clause boundaries.
function splitForecastDisclosures(text: string): string[] {
  if (!operatingForecast(text) && !notCompanySales(text) && !separateMeasure.test(text)) return [text];
  const parts: string[] = [];
  let start = 0;
  for (const mark of text.matchAll(/[,，、]\s*|[。！？]\s*|\.\s+|\s+(?:and|but|while|whereas)\s+|(?:而|并|但)(?=\s*(?:预计|预测|预估|实际|20\d{2}))/gi)) {
    const left = text.slice(start, mark.index).trim();
    if (!left || /^(?:and|but|while|whereas|而|并|但)$/i.test(left)) continue;
    const rightStart = mark.index + mark[0].length;
    const right = text.slice(rightStart);
    if (operatingForecast(left) || notCompanySales(left) || separateMeasure.test(left)) {
      if (!reportedLead.test(right)) continue;
    } else if (!forecastLead.test(right)) continue;
    parts.push(left);
    start = rightStart;
  }
  return parts.length ? [...parts, text.slice(start)] : [text];
}

function extractParallelSeries(text: string, inheritedYears?: string[]): ExtractedFields[] {
  // Handles Chinese prospectus/BP parallel series:
  // "2023 年、2024 年及 2025 年，公司营业收入分别为 1.59 亿元、3.93 亿元及 16.99 亿元"
  // "2022 年至 2025 年营收分别为 1.23 亿元、1.59 亿元、3.92 亿元、17.08 亿元"
  if (!/分别为|分别是/.test(text) || operatingForecast(text)) return [];
  const [before, after] = text.split(/分别为|分别是/, 2);
  if (!before || !after) return [];
  const metricSpec: Array<[string, RegExp, string]> = [
    ["net_income", /归母净利润|扣非净利润|净利润|净亏损/, "traction"],
    ["revenue", /营业总?收入|年营收|总营收|营收|收入/, "traction"],
    ["gross_margin", /毛利率?/, "traction"],
  ];
  const spec = metricSpec.find(([, re]) => re.test(before));
  if (!spec) return [];
  const [, , dimensionKey] = spec;
  const metricKey = spec[0] === "net_income" ? profitMetric(before) : spec[0];
  if (separateMeasure.test(before) || (metricKey === "revenue" &&
      (notCompanySales(before) || /(?:利息|营业外|手续费及佣金|非应税|经常性)收入/.test(before)))) return [];
  let years: string[] = [];
  const rangeMatch = /(20\d{2})\s*年?\s*(?:至|到|-|~|—)\s*(20\d{2})\s*年?/.exec(before);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]); const end = Number(rangeMatch[2]);
    if (end >= start && end - start <= 8) {
      for (let y = start; y <= end; y += 1) years.push(String(y));
    }
  } else {
    years = [...before.matchAll(/\b(20\d{2})\b/g)].map((m) => m[1]!);
  }
  if (years.length < 2 && inheritedYears && inheritedYears.length >= 2) years = inheritedYears;
  if (years.length < 2) return [];
  const valueSlice = cleanStatementText(after.split(/[。;；\n]/)[0] ?? after);
  const valRe = metricKey === "gross_margin"
    ? /(-?\d[\d,]*(?:\.\d+)?)\s*%/g
    : /(-?\d[\d,]*(?:\.\d+)?)\s*(千万|百万|十亿|千|万|亿)?\s*(?:美元|人民币|英镑|欧元|港元|元)?/g;
  const values = [...valueSlice.matchAll(valRe)].filter((m) => m[1] !== undefined);
  if (values.length !== years.length) return [];
  const sharedScale = sharedSeriesSuffix(text);
  return years.map((yr, idx) => {
    const m = values[idx]!;
    if (metricKey === "gross_margin") {
      return { dimensionKey, criterionKey: `${dimensionKey}.overall`, metricKey, valueType: "number", normalizedValueNumeric: Number(m[1]!.replace(/,/g, "")), normalizedValueText: null, normalizedUnit: "percent", periodLabel: yr };
    }
    const unitCur = currency(m[0]) !== "currency_unspecified" || !sharedScale ? currency(m[0]) : currency(valueSlice);
    const amount = parseNumber(m[1]!, m[2] ?? sharedScale);
    return { dimensionKey, criterionKey: `${dimensionKey}.overall`, metricKey, valueType: "number", normalizedValueNumeric: /净亏损/.test(before) ? -Math.abs(amount) : amount, normalizedValueText: null, normalizedUnit: unitCur, periodLabel: yr };
  });
}
function customerCountMatch(text: string): { raw: string; suffix?: string } | null {
  // A payment from customers is not a customer count. Mask just that
  // amount, so "£2m from 85 customers" still reports 85.
  text = text.replace(/(?:[$€£¥￥]|\b(?:USD|GBP|EUR|CNY|RMB|SGD))\s*\d[\d,]*(?:\.\d+)?\s*(?:(?:[kmb]|[bm]n|thousand|million|billion)(?![a-z])|千万|百万|十亿|千|万|亿)?/gi," ");
  // A top-N list and investor relations attendance are not a count of paying customers.
  text = text.replace(/(?:\b(?:more than|over|at least|up to|nearly|under)\s+|超过|至少|逾)\s*[\d,.]+\s*(?:[km]?\s+(?:business |enterprise |paying |active )?(?:customers?|clients?)|[万千]?家(?:企业|付费)?客户)/gi," ")
    .replace(/\b(?:customers?|clients?|customer count)\s*[:=]?\s*[\d,.]+\s*[km]?\s*\+/gi, " ")
    .replace(/[\d,]+\s*家\s*机构投资者/g, " ");
  // Grounded customer_count extraction: requires an explicit customer-count unit or structured table row
  // so percentages ("58%"), durations ("2 周"), or usage counts ("180 次") are never misread as customer counts.
  const num = "(?<![a-zA-Z\\d])(\\d[\\d,]*(?:\\.\\d+)?)(?![\\d,]|\\.\\d|\\s*%)\\s*((?:k|m|b|thousand|million|billion)(?![a-z])|千万|百万|十亿|千|万|亿)?";
  const result = (match: RegExpExecArray | null) => match ? { raw: match[1]!, ...(match[2] ? { suffix: match[2] } : {}) } : null;
  // Distinguish a move from (or by) a count from a move to the final count.
  const closing = new RegExp(String.raw`(?:客户数(?:量)?\s*(?:从|由|较上月)?\s*\d[\d,]*\s*家?\s*(?:增长|上升|下降|减少|增|降)?(?:至|到)|\b(?:customer count|customers?|clients?)\s+(?:rose|fell|grew|increased|decreased|declined)\s+(?:from|by)\s+[\d,]+%?\s+to)\s*`+num,"i").exec(text);
  if(closing)return result(closing);
  // 1. Structured spreadsheet row: "Metric: Paying Customers | FY2025 18" or "Unit: count"
  const sheet = new RegExp(`(?:^\\s*|[|:.]\\s*)(?:paying\\s+)?(?:customers?|clients?|客户数?)\\s*(?:\\|\\s*(?:FY\\s*)?|[:=]\\s*)${num}`, "i").exec(text);
  if (sheet) return result(sheet);
  // 2. Chinese count + unit before 客户: "18 家年度付费客户", "60 家企业客户"
  const zhBefore = new RegExp(`${num}\\s*(?:家|个|名|位)\\s*(?:年度|企业|付费|活跃|标杆|核心|签约|B2B|SaaS|大型|头部)*\\s*(?:客户|customers?|clients?)`, "i").exec(text);
  if (zhBefore) return result(zhBefore);
  // A bare count of organisations could describe investors, peers or suppliers.
  // Require a service relationship when the noun itself does not say 客户.
  const zhInstitutions = new RegExp(`(?:服务|覆盖|签约|接入)(?:了|达|共计|累计)?\\s*${num}\\s*家\\s*[\\u4e00-\\u9fa5]{0,4}?(?:医院|学校|高校|门店|工厂|银行|车企|机构|企业|品牌|商户|诊所)`, "i").exec(text);
  if (zhInstitutions) return result(zhInstitutions);
  // 2c. English count + a few qualifying words + customers: "41 NHS and private clinic customers"
  const enQualified = new RegExp(`${num}\\s+(?:[A-Za-z&-]+\\s+){1,4}(?:customers?|clients?)\\b`, "i").exec(text);
  if (enQualified && !/\b(?:users?|downloads?|calls?|visits?|employees?|people|staff|workers?|serving|supporting|from)\b/i.test(enQualified[0])) return result(enQualified);
  // 3. English count + customer noun: "18 paying customers", "120 enterprise clients"
  const enBefore = new RegExp(`${num}\\s+(?:paying|active|enterprise|annual|subscribed|b2b|core)?\\s*(?:customers?|clients?|logos)\\b`, "i").exec(text);
  if (enBefore) return result(enBefore);
  // 4. Explicit customer-count label followed by number (+ optional 家/个/名, never 次/天/周/月/年/%)
  const labeled = new RegExp(`(?:客户数(?:量)?|付费客户(?:数)?|企业客户(?:数)?|customer\\s+count|(?:total|paying|active)\\s+customers?|number\\s+of\\s+customers?)(?:\\s+(?:at|as\\s+of|in))?\\s*(?:达到|为|约|超过|共计?|合计|有|:|：|is|are|of|reached|to)?\\s*${num}\\s*(?:家|个|名|位)?(?![次天周月年%倍])`, "i").exec(text);
  return result(labeled);
}
// A lower or upper bound cannot safely be compared as an exact measurement.
const boundPrefix = /(?:\b(?:over|above|under|below|exceeds?|exceeded|at least|up to|more than|less than|greater than|surpassed|nearly)\b|[<>≤≥]=?|超过|高于|低于|至少|不低于|不超过|接近|近似|将近|逾)\s*(?:US\$|[$£€¥￥]|USD|RMB|CNY|EUR|GBP|SGD|人民币)?\s*$/i;
// Indicative numbers are not exact financing terms.
const approximateTermPrefix = /(?:\b(?:between|about|approximately|approx\.?|around|roughly|circa)|[~≈]|至多|约|大约|左右)\s*(?:为|是)?\s*(?:S(?:G)?\$|US\$|[$£€¥￥]|USD|GBP|EUR|SGD|CNY|RMB|人民币)?\s*[:：]?\s*$/i;
function percentMatch(text: string, metricPattern: string): number | null {
  // Bind the sign to the figure. A greedy label gap swallowed the minus in
  // "gross margin: -8.5%" even after the PDF minus had been normalized.
  const percentage = "(-?(?:\\d[\\d,]*(?:\\.\\d+)?|\\.\\d+))\\s*%";
  const label = new RegExp(metricPattern,"i").exec(text);
  const tail = label ? text.slice(label.index + label[0].length).split(/[;,；，。|]|\.(?!\d)/)[0]! : "";
  // Only interpret accounting parentheses in an explicit label: (value%)
  // field. Parenthetical commentary in prose need not indicate a loss.
  if (/^\s*(?:(?:is |are )?to be|will be|estimated at|in (?:the )?range of)\b/i.test(tail))return null;
  if (/^\s*(?:is|was|of|between|为|介于|[:：])?\s*(?:between|介于)?\s*-?[\d.]+\s*%?\s*(?:至|到|~|～|–|—|-|to|and)\s*-?[\d.]+\s*%/i.test(tail))return null;
  const accounting = /^\s*(?:\(\s*\)\s*)?[:：]\s*\(\s*(-?\d+(?:\.\d+)?)\s*%\s*\)/.exec(tail);
  if (accounting) return -Math.abs(Number(accounting[1]));
  // "Margin rose 15% to 45%" discloses 45% margin, not 15%.
  // If only a change is printed, keep the quote but do not invent a level.
  if (/^\s*(?:[:：]\s*)?(?:(?:has|had|have|was|is)\s+)?(?:rose|grew|fell|dropped|increas(?:ed|es)|decreas(?:ed|es)|declin(?:ed|es)|improv(?:ed|es)|chang(?:ed|es)\b|同比(?:提升|增长|上升|下滑|下降)|上升|上涨|增加|提升|下降|下滑|降低|从|由)/i.test(tail)) {
    const final = new RegExp("(?:\\bto\\b|至|到)\\s*" + percentage,"i").exec(tail);
    return final ? Number(final[1]!.replace(/,/g,"")) : null;
  }
  const before = new RegExp(percentage + "\\s*(?:" + metricPattern + ")", "i").exec(text);
  const after = new RegExp("(?:" + metricPattern + ")[^\\d]{0,30}?" + percentage, "i").exec(text);
  const match = before ?? after;
  if (!match) return null;
  const context = text.slice(Math.max(0, match.index - 16), match.index + match[0].lastIndexOf(match[1]!));
  if (boundPrefix.test(context)) return null;
  return Number(match[1]!.replace(/,/g, ""));
}

// A missing field is a boundary, not a label for the next amount on the line.
// Mask only explicit gaps, never "ARR - £1.2m". Keep the source passage intact.
const monetaryLabel = String.raw`(?:\b(?:[AM]RR|(?:annual|monthly)\s+recurring\s+revenue(?:\s*\([AM]RR\))?|(?:total\s+|net\s+)?revenues?|turnover|net\s+(?:income|profit|loss)|(?:pre[- ]money\s+)?valuation)(?![a-z0-9_])|(?:年度?|月度?)经常性收入|营业总?收入|营收|收入|净利润|净亏损|(?:投前)?估值)`;
const missingAmount = String.raw`(?:(?:(?:is|was|were|are)\s+)?(?:not\s+(?:yet\s+)?(?:disclosed|reported|available|provided|applicable|stated|published|released|given)|undisclosed|unreported|unavailable|unknown|confidential|withheld|n\s*\/?\s*a|tbd|tbc)\b|(?:尚|暂)?未(?:披露|提供|公布|透露|公开|列示)|(?:暂不|不)(?:披露|公布|公开)|暂无(?:数据)?|[-–—]+(?=\s*(?:[,，;；|。]|$)))`;
const missingField = new RegExp(
  String.raw`${monetaryLabel}\s*(?:[:：=]\s*)?${missingAmount}|(?:\b(?:did|do|does)\s+not\s+(?:disclose|report|provide)\s+|(?:(?:尚|暂)?未|暂不|不)(?:披露|提供|公布|透露|公开|列示)\s*)${monetaryLabel}`,
  "gi",
);

const growthPoint = String.raw`((?:US|SG|S)\$|[$£€¥￥]|USD|GBP|EUR|SGD|CNY|RMB)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m|b|mn|bn|thousand|million|billion)?\s+in\s+((?:FY\s*)?20\d{2})\b`;
const growthComparison = new RegExp(
  String.raw`\b(ARR|MRR|revenue|sales)\b[^.;|\n]{0,30}?\b(?:grew|increased|rose|went)\s+(?:(from|to)\s+)?${growthPoint}\s+(from|to)\s+${growthPoint}`,
  "i",
);

function discardScopedClauses(text: string, scope: RegExp): string {
  if (!scope.test(text)) return text;
  return text.split(/[,，](?=\s*[A-Za-z\u4e00-\u9fff])|[;；。|\n]|\.(?=\s+)/)
    .filter(clause => !scope.test(clause)).join("; ");
}

const perCustomerRunRate = /\b(?:[AM]RR|(?:annual|monthly) recurring revenue)\s*(?:per|\/|by|for each)\s*(?:customer|client|account|contract|seat)s?\b|\b(?:average|median|avg\.?)\s+(?:customer|client|account|contract|seat)\s+(?:[AM]RR|(?:annual|monthly) recurring revenue)\b|\b(?:customers?|clients?)\b[^,;|.]{0,18}?\b(?:spend|pay)\b[^,;|.]{0,28}\baverage\b[^,;|.]{0,28}\b[AM]RR\b|(?:单(?:一|个)?客户|客户平均|每(?:个)?客户)\s*(?:的)?\s*(?:[AM]RR|[年月]度?经常性收入)/i;
const addressableCustomers = /^\s*(?:(?:the|our)\s+)?(?:addressable market|(?:tam|sam|som)\b\s*[:=]|(?:total\s+)?potential customers?)|市场潜在客户|可触达客户|目标市场的客户/i;

function skipCountRanges(text: string): string {
  const count = String.raw`\d[\d,]*(?:\.\d+)?\s*(?:k\b|thousand\b|千|万)?`;
  return text.replace(new RegExp(String.raw`\bbetween\s+${count}\s+and\s+${count}|${count}\s*(?:[-–—~～]|to\b|至|到)\s*${count}`,"gi"),
    (range, index: number) => /\b(?:grew|rose|fell|increased|decreased|declined)\s+(?:from|by)\s*$/i.test(text.slice(Math.max(0,index-25),index)) ? range : " ");
}

const cumulativePeriod = /\b(?:ytd|year[ -]to[ -]date|cumulative)\b|累计/i;
const yearToDate = /\b(?:ytd|year[ -]to[ -]date)\b|(?:年内|年初至今|本年|今年|年初以来|当年)累计/i;
const incomeMeasure = /\b(?:revenues?|net (?:income|loss|profit))\b|收入|营收|净利润|净亏损/i;
function extractMetricsFromText(rawText: string, fallbackPeriod?: string, ctx: ExtractionContext = {}): ExtractedFields[] {
  // Normalize Kangxi/CJK compatibility radicals and strip URLs & ranking idioms ("Fortune 500", "世界500强").
  // Keep the range separator in "$4 MM-$6 MM" ahead of sign normalisation.
  const original = cleanStatementText(monetaryMillions(normalizePdfText(rawText)))
    .replace(/\bvaluation allowance(?:s)?\b|\b(?:tax|deferred tax) valuation\b/gi, " ")
    .replace(/\bnet (?:income|profit|loss) (?:before|from operations|attributable to (?:a )?non[- ]?controlling interests?)\b/gi, " ")
    .replace(/\b(?:net |total )?revenues?\s*\(including [^()]*\brelated part(?:y|ies)\b[^)]*(?:\)|$)/gi, " ")
    // Only explicit recognition licenses a contract disclosure as revenue.
    // Normalise the search label, never the underlying evidence quotation.
    .replace(/(?<!未)(?:已确认|确认入账)(?:的)?合同收入|合同收入(?:已确认|确认入账)/g, "已确认收入")
    .replace(/\bcontract revenues? (?:was |were )?recogni[sz]ed\b/gi, "recognized revenue")
    .replace(/(?<!\bnot )(?<!\bnot yet )\b(recogni[sz]ed)\s+contract\s+revenues?\b/gi, "$1 revenue")
    .replace(/\b(recogni[sz]ed revenues?) from contracts with customers\b/gi, "$1")
    .replace(/\b(revenues? recogni[sz]ed) under (?:the |signed |customer )?contracts?\b/gi, "$1")
    .replace(/(?:营业外|主营业务|利息|手续费及佣金|投资|其他业务|租赁|补贴|政府补助|非应税|(?:境内|境外|海外|内销|外销)(?:主营业务)?)收入/g, " ")
    .replace(/https?:\/\/\S+|www\.\S+/gi, " ")
    .replace(/\b(?:Fortune|Forbes|Global|Inc\.?)\s+\d+\b|世界\s*500\s*强|中国\s*500\s*强/gi, " ");
  const disclosures = splitForecastDisclosures(original);
  if (disclosures.length > 1) {
    // Only a leading date can govern the following "actual" in the same
    // sentence. Its own date always wins, and a later forecast is never
    // retroactively assigned to an earlier undated result.
    const shared = !/[。！？](?=.)|\.\s+/.test(original) ? leadingPeriod(disclosures[0]!) : undefined;
    const reported = disclosures.flatMap((clause,index) => extractMetricsFromText(clause,
      index && shared ? shared : fallbackPeriod, ctx).filter(field => field.metricKey !== null));
    if (reported.length) return reported;
  }
  // Give each monthly or cumulative disclosure its own scope. Only an
  // explicit leading date can be shared with a later undated clause.
  if(cumulativePeriod.test(original)){
    const parts=original.split(/[，,](?!\d{3}\b)|\s+(?:and|while|whereas)\s+/i);
    if(parts.filter(p=>incomeMeasure.test(p)).length>1 && parts.some(p=>cumulativePeriod.test(p)&&incomeMeasure.test(p))){
      const shared=leadingPeriod(parts[0]!)??fallbackPeriod;
      return parts.flatMap(part=>extractMetricsFromText(part,shared,ctx).filter(f=>f.metricKey!==null));
    }
  }
  const text = original.replace(missingField, ";");
  const nonReportedRevenue = /\b(?:(?:(?:annual|monthly)\s+)?(?:annuali[sz]ed|recurring|run[- ]rate) revenues?|revenues? run[- ]rate|net revenue retention)\b|(?:年度?|月度?)经常性收入/gi;
  const series = extractParallelSeries(text, ctx.seriesYears);
  if (series.length > 0) return series;
  // Keep source offsets stable when skipping run-rate revenue, so removing the
  // matched pair cannot re-feed it to the recursive tail scan.
  const topLineText = companySales(text).replace(nonReportedRevenue, value => " ".repeat(value.length));
  const guidance = operatingForecast(text);
  const change = guidance ? null : growthComparison.exec(topLineText);
  const fromFirst = change?.[2]?.toLowerCase() === "from";
  if (change && change[7]!.toLowerCase() === (fromFirst ? "to" : "from")) {
    const [phrase, label, , firstCurrency, firstRaw, firstScale, firstYear, , secondCurrency, secondRaw, secondScale, secondYear] = change;
    const metricKey = /arr/i.test(label!) ? "arr" : /mrr/i.test(label!) ? "mrr" : "revenue";
    const cadence = metricKey === "arr" ? "/year" : metricKey === "mrr" ? "/month" : "";
    const point = (cur: string | undefined, raw: string, scale: string | undefined, year: string): ExtractedFields => ({
      dimensionKey: "traction", criterionKey: "traction.overall", metricKey, valueType: "number",
      normalizedValueNumeric: parseNumber(raw, scale), normalizedValueText: null,
      normalizedUnit: currency(cur ?? "") + cadence, periodLabel: period(year),
    });
    const pair = [point(firstCurrency, firstRaw!, firstScale, firstYear!), point(secondCurrency, secondRaw!, secondScale, secondYear!)];
    if (fromFirst) pair.reverse(); // Emit the destination first, as extractClaimFields returns the first match.
    const rest = text.slice(0, change.index) + " " + text.slice(change.index + phrase!.length);
    return [...pair, ...extractMetricsFromText(rest, fallbackPeriod, ctx).filter((item) => item.metricKey !== null && item.metricKey !== metricKey)];
  }
  const dimensionKey = DIMENSIONS.find(([, pattern]) => pattern.test(original))?.[0] ?? null;
  // Split off comparative prior-period tails ("compared to $85.9M in Q3 2025", "up from 462 a year ago", "from the same period of 2025")
  // so neither the prior-period number nor the prior-period date hijacks the current-period claim.
  const primaryClause = text.split(/(?:,\s*|\s+)(?:compared\s+(?:to|with)\b|up\s+from\b|down\s+from\b|versus\b|\bvs\.?\s+(?:a\s+year|prior|Q[1-4]|FY|20\d{2}|the\s+(?:first|second|third|fourth)\s+quarter)|representing\s+an?\s+(?:increase|decrease)\s+of\b|from\s+the\s+same\s+(?:period|quarter)\s+of\b|(?:increased|decreased)\s+by\s+[\d,.]+%\s+(?:year[- ]over[- ]year\s+)?from\b)/i)[0] ?? text;
  // A workforce or customer total between 1,900 and 2,099 is not a date.
  const datedClause = primaryClause
    .replace(/(?<![a-z\d,.])((?:19|20)\d\d)(?=\s*[名位家个])/gi, value => value[0] + "," + value.slice(1))
    .replace(/((?:员工|客户)总数\s*(?:为|是|[:：])\s*)((?:19|20)\d\d)(?![\d,.年])/g,
      (_, prefix, value) => prefix + value[0] + "," + value.slice(1));
  const detectedPeriod = period(datedClause);
  const periodLabel = detectedPeriod !== "unspecified" ? detectedPeriod : (fallbackPeriod ?? "unspecified");
  // Period tokens are context, not metric values (for example FY25 must not become ARR=25).
  // Bare years are dropped too ("2025 ARR 120 万" or "... in 2025." must not become ARR=2025), unless a magnitude or currency follows ("收入 2025 万元").
  // Durations ("18 months", "6 个月") are never metric values.
  // Multiples ("10x ARR", "估值倍数 7.5") are ratios, never an ARR or a valuation amount.
  const withoutMultiples = datedClause
    .replace(/(?:估值倍数|(?:EV\s*\/\s*)?ARR\s*(?:估值)?倍数|(?:ARR|revenue|valuation)\s+multiple)[^\d|\n]{0,12}\d+(?:\.\d+)?\s*(?:x|×|倍)?/gi, " ")
    .replace(/\d+(?:\.\d+)?\s*(?:x(?![a-z])|×|倍)\s*(?:EV\s*\/\s*)?(?:ARR|MRR|revenue|EBITDA)?/gi, " ")
    .replace(/\bEV\s*\/\s*(?:ARR|revenue|EBITDA)\b/gi, " ");
  const measurementText = withoutSubperiods(withoutMultiples)
    .replace(new RegExp("(?:\\b(?:three|six|nine|twelve) months (?:ended|ending|to)\\s+)?(?:" + dayFirst.source + "|" + monthFirst.source + ")", "gi"), " ")
    .replace(new RegExp(daySlash.source,"g"), " ")
    .replace(/(20\d{2})\s*年\s*(?:1[0-2]|0?[1-9])\s*月(?:\s*(?:3[01]|[12]\d|0?[1-9])\s*日)?/g, " ")
    .replace(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s*,?\s*20\d{2}\b/gi, " ")
    .replace(/\b20\d{2}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?\b/g, " ")
    .replace(/\d+(?:\.\d+)?\s*(?:months?|years?|weeks?|days?|个月|周|天)(?![a-z])/gi, " ")
    .replace(/\bFY\s*['’]?\d{2,4}\b/gi, "")
    .replace(/\bQ[1-4]\s*[-/]?\s*20\d{2}\b/gi, "")
    .replace(/(?<![\d.,])(?:19|20)\d{2}(?![\d,]|(?:\.\d))(?:\s*年(?!\s*经常性收入))?(?!\s*(?:千万|百万|十亿|千|万|亿|k\b|m\b|b\b|bn\b|%|美元|元))/gi, " ");
  const labelUnit = /[（(]\s*((?:人民币\s*)?(?:十亿|千万|百万|千|亿|万)(?:美元|元)?|(?:GBP|EUR|USD|RMB|CNY|SGD|[$£€¥￥])\s*(?:[kmb]|mn|bn|['’]000|thousands?|millions?|billions?))\s*[）)]/i;
  const isSingleColStatementRow =
    /^(?:(?:total\s+|net\s+)?(?:revenues?|turnover|net\s+(?:income|loss)|gross\s+profit|operating\s+(?:income|loss))\b|营业总?收入|营收|净利润|净亏损)/i.test(text.trim())
    && !/\b(?:thousand|million|billion)\b|[万亿千]/i.test(text)
    && text.trim().length <= 120;
  const ctxUnitSuffix = isSingleColStatementRow && ctx?.unitHint ? unitMeaning(ctx.unitHint).suffix : undefined;
  const results: ExtractedFields[] = [];
  const percentageMetrics: Array<[string, string]> = [["net_revenue_retention", "(?:net (?:revenue|dollar) retention|\\bNRR\\b|\\bNDR\\b|净收入留存|净美元留存)"], ["gross_margin", "(?:gross margin|毛利率?)"], ["retention", "(?:retention|留存率?|续费率|续约率)"], ["churn", "(?:churn|流失率?)"]];
  const reportedText = discardScopedClauses(measurementText, separateMeasure)
    .replace(/(\b[am]rr)\s+-\s+(?=[$£€¥￥])/gi, "$1 ");
  // Parentheses around a monetary value denote an accounting negative.
  // Unit labels, date ranges and unsupported footnotes remain unchanged.
  const signedMeasurements = reportedText
    .replace(/(?:\bnegative\s+|负\s*)((?:(?:人民币|美元|英镑|USD|GBP|EUR|RMB|CNY|[$£€¥￥])\s*)?)(?=\d)/gi,"$1-")
    .replace(/[（(]\s*([\d,]+(?:\.\d+)?)\s*[）)](?=\s*(?:千|万|亿)(?:美元|元|英镑))/g,"-$1")
    .replace(/([（(](?:人民币)?(?:[千亿万]|百万)(?:美)?元[）)]\s*)[（(]([\d,]+(?:\.\d+)?)[）)]/g, "$1-$2")
    .replace(/(?:(USD|GBP|EUR|SGD|CNY|RMB|[£$€¥￥])\s*)?[（(]\s*(?:(USD|GBP|EUR|SGD|CNY|RMB|[£$€¥￥])\s*)?-?(\d[\d,]*(?:\.\d+)?)\s*((?:thousand|million|billion|[bm]n|[kmb])\b|千万|百万|十亿|[千亿万])?\s*(美元|英镑|欧元|人民币|元)?\s*[）)]/gi,
      (quoted, outer, inner, amount, scale, tail) => outer || inner || scale || tail
        ? ((outer ?? inner ?? "") + "-" + amount + (scale ?? "") + (tail ?? "")) : quoted);
  let matchedNrr = false;
  for (const [metricKey, pattern] of percentageMetrics) {
    if (guidance) break;
    if (metricKey === "retention" && matchedNrr) continue;
    if (metricKey === "gross_margin" && /\b(?:subscription|product|services?|segment|adjusted|non[- ]?gaap)\s+gross margins?\b/i.test(reportedText)) continue;
    const value = percentMatch(reportedText, pattern);
    if (value !== null) {
      if (metricKey === "net_revenue_retention") matchedNrr = true;
      results.push({ dimensionKey: "traction", criterionKey: "traction.overall", metricKey, valueType: "number", normalizedValueNumeric: value, normalizedValueText: null, normalizedUnit: "percent", periodLabel });
    }
  }
  const currencyMetrics: Array<[string, string, string]> = [
    ["arr", "(?:\\bARR(?:\\b|(?=\\d[\\d,.]*\\s*[万亿千元]))|annual recurring revenue|年度?经常性收入)", "traction"],
    ["mrr", "(?:\\bMRR(?:\\b|(?=\\d[\\d,.]*\\s*[万亿千元]))|monthly recurring revenue|月度?经常性收入)", "traction"],
    ["revenue", "(?:营业总?收入|年营收|总营收|营收|收入|(?:annual|total|net|total\\s+net)\\s+revenues?|revenues?)", "traction"],
    ["net_income", "(?:归母净利润|扣非净利润|净利润|净亏损|net income|net profit|net loss)", "traction"],
    ["funding_raised", "(?:funding|fundraise|raised|raising|series\\s+[a-l](?:\\s+round)?|\\bseed\\s+(?:round|financing)\\b|round\\s+(?:of|size|target)|融资额?|募资)", "financing_deal"],
    ["valuation", "(?:valuation|valued at|values (?:[\\w']+ ){0,4}at(?: about| around| roughly)?|估值)", "financing_deal"],
  ];
  // "AI startups on our platform reached $1M in annualized revenue": a customer's milestone, not this company's revenue.
  const thirdPartyMilestone = /\b(?:companies|startups|customers|clients|businesses|merchants|users|sellers|developers|cohorts?|portfolio companies)\b[^.;。；]{0,80}?\b(?:reach(?:ed|es|ing)?|hit(?:s|ting)?|surpass(?:ed|es|ing)?|achiev(?:e|ed|es|ing)|cross(?:ed|es|ing)?)\b|(?:客户|企业们|商户|开发者)[^。；]{0,30}(?:达到|突破|实现)/i.test(text);
  // "Our revenue and finance automation suite … passed a $500 million revenue run rate": one product line, not the company.
  const segmentOnly = /分(?:区域|产线)来看|(?:国际业务|国内业务|产线)(?:前|第)[一二三四]季度实现收入/.test(text) || /分(?:区域|产线)来看|国际业务|国内业务|产线(?:前|第)|\b(?:suite|product line|business line|segment|division|business unit)\b|产品线|业务线|板块|事业部|分部/i.test(text) && !/\b(?:total|company-wide|overall|consolidated)\b|公司整体|合并|总收入|营业总收入/i.test(text);
  const isCustomerArrTierLine =
    /\bcustomers?\s+with\s+(?:more\s+than|over|at\s+least|>|≥)\s*\$?[\d,.]+\s*(?:k|m|b|million|thousand)?\s*(?:of|in)?\s*ARR\b|\bcustomers?\s+with\s+(?:an?\s+)?ARR\s+of\s+(?:at\s+least\s+|more\s+than\s+|over\s+)?\$?[\d,.]+\s*(?:k|m|b|million|thousand)?(?:\+|\s+or\s+more)?|\$?[\d,.]+\s*(?:k|m|b|million|thousand)?\+?\s+ARR\s+customers?\b/i.test(text);
  // Forward guidance ("expects net revenues to be between...", "Total revenue of $845.0 to $846.0 million") is not actual performance.
  // Note: do NOT put \b before non-word currency symbols like $, £, €, ¥.
  // "USD 1.2m and 212 paying customers" pairs two metrics, not two ends of a range.
  const rangeText = primaryClause.replace(/\band\s+(?=\d[\d,]*\s+(?:(?:paying|active|enterprise|business|subscribed)\s+)*(?:customers?|clients?|logos)\b)/gi, "|");
  const isGuidanceLine = guidance || (/(?:^|[\s(])(?:between\s+)?(?:USD|US\$|\$|RMB|CNY|¥|GBP|£|€)\s*[\d,.]+\s*(?:k|m|b|[mb]n|million|billion)?\s*(?:and|-|–|—|to)\s*(?:USD|US\$|\$|RMB|CNY|¥|GBP|£|€)?\s*[\d,.]+\s*(?:k|m|b|million|billion)?/i.test(rangeText))
    && !/\b(?:grew|increased|rose|expanded|climbed|jumped)\s+from\b/i.test(primaryClause);
  // A wrapped PDF continuation line starting with lowercase "revenue"/"revenues"/"revenues)" (e.g. from "Cost of revenues" or "% of revenue")
  // or a multi-column "% of revenue" breakdown row ("revenue $ 591,674 34% $ 390,873 32% ...") is never top-line total revenue.
  const isWrappedOrPctRevenueRow = /^revenues?\b|^revenues?\)/i.test(text.trim()) && (
    /^[a-z]/.test(text.trim())
    || (text.match(/\d+(?:\.\d+)?%/g) ?? []).length >= 2
    || /^revenues?\s+\([\d,]+\)/i.test(text.trim())
  );
  // Strip non-revenue phrases ("revenue growth", "% of revenue", "driver of total net revenues", "cost of revenues", "deferred revenue", sub-line "product/service revenues", "revenues from <segment>") so they never collide with total/net revenue.
  // Turnover is the top line in UK accounts, but staff, inventory and
  // portfolio turnover are different measures. Restrict this to sterling.
  const sterlingText = currency(reportedText) === "GBP" || (isSingleColStatementRow && unitMeaning(ctx.unitHint).currency === "GBP");
  const companyAmounts = companySales(signedMeasurements);
  const revenueMeasurementText = isWrappedOrPctRevenueRow
    ? ""
    : companyAmounts
      .replace(/(营收|收入)\s*(?:同比|环比)?(?:增加|减少|增长|下降)(?:了)?\s*[\d,.]+(?:千|万|亿)?元\s*至(?=\s*\d)/g,"$1达到")
      .replace(/(^\s*|[,.;|:]\s*|\b(?:our|group|annual|total|company|reported|consolidated)\s+)turnover\b(?!\s+(?:rate|ratio|of (?:staff|stock|employees|inventory)))/i,
        (match,prefix) => sterlingText ? prefix + "revenue" : match)
      .replace(/\d+(?:\.\d+)?%\s+of\s+(?:total\s+|net\s+)?revenues?\b/gi, " ")
      .replace(/\bas\s+a\s+(?:%|percentage)\s+of\s+(?:total\s+|net\s+)?revenues?\b/gi, " ")
      .replace(/\b(?:key\s+|major\s+|main\s+|primary\s+)?(?:driver|drivers|component|portion|share|part|percentage|contributor|contributors)\s+of\s+(?:total\s+|net\s+|total\s+net\s+)?revenues?\b/gi, " ")
      .replace(/\b(?:annual\s+|total\s+|quarterly\s+)?revenue\s+growth(?:\s+rate)?\b/gi, " ")
      .replace(/\b(?:cost\s+of\s+(?:net\s+)?|deferred\s+|unearned\s+)revenues?\b/gi, " ")
      .replace(/\brevenues?\s+from\s+(?!the\s+company\b|operations\b|continuing\s+operations\b)[a-z0-9&/-]+(?:\s+[a-z0-9&/-]+){0,3}\b/gi, " ")
      .replace(nonReportedRevenue, " ")
      .replace(/\bcontributed\s+[$€£]?[\d,.]+\s*(?:million|billion|thousand|[kmb])?\s+(?:of|in)\s+revenues?\b/gi, " ")
      .replace(/\b(?:transaction|stablecoin|blockchain rewards|product|service|services|subscription|hardware|software|license|professional\s+services?|commercial|government|u\.?s\.?\s+commercial|u\.?s\.?\s+government|advertising|other|sgi|value-added\s+services?|mobile\s+games?|ip\s+derivatives?|vehicle\s+sales?|cloud)\s+revenues?\b/gi, " ");
  // Strip per-share / per-ADS EPS figures so "Diluted net loss per ADS4 ... was RMB0.32" never becomes company-wide net_income.
  const netIncomeMeasurementText = signedMeasurements
    // Non-GAAP adjustments are issuer-defined and may differ from Chinese 扣非.
    .replace(/\b(?:adjusted|non[- ]?gaap)\s+net\s+(?:income|loss|profit)\b/gi, " ")
    .replace(/\b(?:basic\s+and\s+)?(?:diluted\s+|basic\s+)?net\s+(?:income|loss|profit|earnings)\s+per\s+(?:common\s+|ordinary\s+|class\s+[ab]\s+)?(?:share|ads|adr)\w*/gi, " ")
    .replace(/每股(?:基本|稀释|摊薄)?(?:净利|收益|亏损)/g, " ");
  const companyRunRateText = discardScopedClauses(companyAmounts, perCustomerRunRate);
  // Preserve the stated target when a release also describes how much
  // has closed so far. Keep dates when checking for cumulative history.
  const separatesProgress = /\bis raising\s+[$£€][\d,.]+/i.test(text);
  const beforeProgress = (value: string) => separatesProgress
    ? value.split(/\s+and (?:has|have) (?:completed|closed|secured)\b/i)[0]! : value;
  // Keep completed rounds as disclosures. Discard examples, peer prices and withdrawn
  // terms before they can create conflicts against the issuer’s actual figures.
  const issuerTerms = /rais|funding|round|series|money|valu|融资|募资|估值/i.test(measurementText)
    ? transactionClauses(measurementText).filter(c => c.scope !== "excluded" && c.scope !== "assumption")
      .map(c => c.clause).join("; ") : measurementText;
  for (const [metricKey, pattern, dimension] of currencyMetrics) {
    if ((metricKey === "revenue" || metricKey === "arr" || metricKey === "mrr") && (thirdPartyMilestone || segmentOnly)) continue;
    if ((metricKey === "revenue" || metricKey === "arr" || metricKey === "mrr" || metricKey === "net_income") && isGuidanceLine) continue;
    if (metricKey === "arr" && isCustomerArrTierLine) continue;
    // Keep the passage available for review. A milestone is not an exact run rate.
    if ((metricKey === "arr" || metricKey === "mrr") &&
        /(?:\b(?:over|more than|at least|exceed(?:s|ed)?|passed|surpassed|above|under|less than)\b|超过|突破|至少|[<>≥≤])\s*[$€£¥￥]?\s*[\d,.]+\s*(?:[kmb]|thousand|million|billion|[万亿])?\s*(?:in\s+)?(?:ARR|MRR|annual recurring revenue|monthly recurring revenue)|(?:\b[AM]RR\b|[年月]经常性收入)\s*(?:is|of|was|为|已)?\s*(?:over|exceed(?:s|ed)?|more than|at least|passed|above|under|less than|超过|突破|至少|[<>≥≤])/i.test(text)) {
      continue;
    }
    // Pre- and post-money differ by the round itself; filing both as one "valuation" would report a false conflict.
    const namesPre = /投前|pre-?\s?money/i.test(issuerTerms);
    if (metricKey === "valuation" && !namesPre && /投后|post-?\s?money/i.test(issuerTerms)) continue;
    const allowNeg = dimension === "traction";
    // "raised $48M in total" / "累计融资 2 亿元" is history, not the round being raised now.
    if (metricKey === "funding_raised" && /IPO.{0,24}募资|回购股份|\bsince (?:early |late )?20\d\d\b|\bover \d+ rounds\b|^[-•\s]*total funding\b|\b(?:in total|total of|to date|since inception|cumulative(?:ly)?|all-time|across (?:\w+ )?rounds)\b|累计|合计|共计|历史融资|过往融资/i.test(beforeProgress(text))) continue;
    const metricSourceText = metricKey === "revenue"
      ? revenueMeasurementText
      : metricKey === "arr" || metricKey === "mrr" ? companyRunRateText
        : metricKey === "net_income"
          ? netIncomeMeasurementText
          : metricKey === "funding_raised" ? beforeProgress(issuerTerms) : issuerTerms;
    const match = metricKey === "funding_raised"
      ? (new RegExp(pattern, "i").test(metricSourceText) ? fundingMatch(metricSourceText) : null)
      : (metricKey === "valuation" && namesPre ? numericMatch(metricSourceText, "(?:投前估值|pre-?\\s?money(?: valuation)?)", false) : null) ?? numericMatch(metricSourceText, pattern, allowNeg);
    if (match) {
      if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?,?$/.test(match.raw)) continue;
      const valueAt = match.index + match.matched.lastIndexOf(match.raw);
      // An interval has no observed point. Do not treat its lower bound as
      // reported revenue, including ranges with a currency after the number.
      if(dimension==="traction" && /\b(?:between|in (?:the )?range of|(?:to|will) be|(?:estimated|projected) at)\b/i.test(match.matched))continue;
      const right=metricSourceText.slice(match.end);
      if (dimension==="traction" && /^(?:\s*(?:美元|人民币|元|英镑|港元|欧元|USD|GBP|CNY|RMB))?\s*(?:至|到|~|～|–|—|-|\bto\b)\s*(?:人民币|美元|英镑|港元|欧元|USD|GBP|CNY|RMB|[£$€¥￥])?\s*[-−]?\d/i.test(right) &&
          !/(?:\bfrom\b|增长|增长至|从|由|同比|环比)/i.test(match.matched)) continue;
      const prefix = metricSourceText.slice(Math.max(0, valueAt - 38), valueAt);
      if (boundPrefix.test(prefix) || (metricKey === "valuation" && approximateTermPrefix.test(prefix))) continue;
      // The number-first pattern starts after the symbol, and fundingMatch
      // can start on the dollar itself. Bind a qualified prefix to this value.
      const dollarPrefix = /\b(?:HK|AU?|CA?|NZ)\$\s*$/i.exec(prefix)?.[0];
      const matchedCur = (dollarPrefix && regionalDollar(dollarPrefix)) || currency(match.matched);
      const adjacent = adjacentCurrency(metricSourceText, match.index, match.end);
      const localCur = matchedCur !== "currency_unspecified" ? matchedCur : adjacent;
      const unitCurrency = localCur !== "currency_unspecified" ? localCur
        : isSingleColStatementRow && ctx.unitHint ? unitMeaning(ctx.unitHint).currency ?? localCur : localCur;
      const labelSuffix = unitMeaning(labelUnit.exec(match.matched)?.[1]).suffix ?? ctxUnitSuffix;
      const effectiveSuffix = match.suffix ?? labelSuffix;
      // Reject bare unitless small counts ("500 customers") mistakenly caught as monetary values.
      if (unitCurrency === "currency_unspecified" && !effectiveSuffix && Math.abs(Number(match.raw.replace(/,/g, ""))) < 10_000) continue;
      let numeric = parseNumber(match.raw.replace("−", "-"), effectiveSuffix);
      // Reject implausibly tiny monetary values (e.g. a day-of-month "10" near "Series F", EPS "0.32", footnote "4", or customer count "123").
      if ((metricKey === "funding_raised" || metricKey === "valuation") && Math.abs(numeric) < 10_000) continue;
      // Zero with its own monetary denomination is reported, not missing.
      const explicitZero = numeric === 0 && (matchedCur !== "currency_unspecified" || adjacent !== "currency_unspecified" || Boolean(labelSuffix));
      if ((metricKey === "arr" || metricKey === "revenue" || metricKey === "net_income") && Math.abs(numeric) < 1_000 && !explicitZero) continue;
      if (metricKey === "net_income" && numeric > 0 && /净亏损|亏损|net loss/i.test(metricSourceText.slice(Math.max(0, match.index - 12), match.end))) numeric = -numeric;
      let metricPeriod=periodLabel;
      if((metricKey==="revenue"||metricKey==="net_income") && /^\d{4}-\d{2}$/.test(periodLabel)){
        const scope=primaryClause.split(/[，,](?!\d{3}\b)|\s+(?:and|while|whereas)\s+/i).find(p=>incomeMeasure.test(p))??primaryClause;
        const cumulative=cumulativePeriod.test(scope);
        if(cumulative && !yearToDate.test(scope))continue;
        if(cumulative)metricPeriod=periodLabel.replace("-","-YTD");
      }
      const key = metricKey === "net_income" ? profitMetric(metricSourceText.slice(Math.max(0, match.index - 16), match.end)) : metricKey;
      results.push({ dimensionKey: dimension, criterionKey: `${dimension}.overall`, metricKey: key, valueType: "number", normalizedValueNumeric: numeric, normalizedValueText: null, normalizedUnit: `${unitCurrency}${metricKey === "arr" ? "/year" : metricKey === "mrr" ? "/month" : ""}`, periodLabel:metricPeriod });
    }
  }
  const customerText = skipCountRanges(countScope(companyCustomers(measurementText)));
  const customers = guidance ? null : customerCountMatch(discardScopedClauses(customerText,addressableCustomers).replace(/客户总数/g, "客户数"));
  if (customers) results.push({ dimensionKey: "traction", criterionKey: "traction.overall", metricKey: "customer_count", valueType: "number", normalizedValueNumeric: parseNumber(customers.raw, customers.suffix), normalizedValueText: null, normalizedUnit: "count", periodLabel });
  const employeeText = skipCountRanges(countScope(measurementText)).replace(/\s+(?:includes?|including|of whom)\s+|(?:其中|包括)/gi, "|");
  const headcount = guidance ? null : headcountMatch(discardScopedClauses(employeeText, employeeSubset));
  if (headcount) results.push({ dimensionKey: "team", criterionKey: "team.overall", metricKey: "headcount", valueType: "number", normalizedValueNumeric: parseNumber(headcount.raw, headcount.suffix), normalizedValueText: null, normalizedUnit: "count", periodLabel });
  if (results.length > 0) return results;
  return [{ dimensionKey, criterionKey: dimensionKey ? `${dimensionKey}.overall` : null, metricKey: null, valueType: "text", normalizedValueNumeric: null, normalizedValueText: rawText.trim(), normalizedUnit: null, periodLabel }];
}

const PERIOD_COLUMN_PATTERN = /^(FY\s*['’]?\d{2,4}|(?:Q[1-4]|H[12])\s*[-/]?\s*(?:FY\s*)?20\d{2}|(?:FY\s*)?20\d{2}\s*[-/]?\s*(?:Q[1-4]|H[12])|20\d{2}(?:-(?:0[1-9]|1[0-2])|\s*年(?:第?\s*[一二三四1-4]\s*季度|[上下]半年)?)?)\s*[:：]\s*(.*)$/i;
const NOTES_COLUMN_PATTERN = /^(?:notes?|remarks?|comment|comments|备注|说明|审计\/财务备注)\s*:/i;

/** A Markdown table "| 指标 | 2024 | 2025 |" read row by row against its year columns. */
function extractMarkdownTable(text: string, ctx: ExtractionContext): ExtractedFields[] | null {
  const rows = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^\|.*\|$/.test(line) && !/^\|[\s:|-]+\|$/.test(line));
  if (rows.length < 2) return null;
  const cells = rows.map((line) => line.slice(1, -1).split("|").map((cell) => cell.trim()));
  const header = cells[0]!;
  const yearIdx = header.map((cell, i) => (PERIOD_COLUMN_PATTERN.test(cell+":") ? i : -1)).filter((i) => i > 0);
  if (!yearIdx.length) return null;
  const years = yearIdx.map((i) => period(header[i]!));
  const local: ExtractionContext = { ...ctx, yearColumns: years };
  const unit = unitMeaning(header[0]);
  const unitColumn = header.findIndex(cell => /^(?:units?|currency|单位|币种)$/i.test(cell));
  if (unit.currency || unit.suffix) local.unitHint = header[0];
  const found = cells.slice(1).flatMap((row) => {
    const label = row[0] ?? ""; const values = yearIdx.map(i => (row[i] ?? "").trim());
    if (!label || values.some(v => v && !isStatementCell.test(v))) return [];
    return tableCellFields(label,values,years,local,row[unitColumn] || undefined);
  });
  return found;
}

function parseClaimFields(rawText: string, ctx: ExtractionContext): ExtractedFields[] {
  const text = normalizePdfText(rawText);
  const unclassified = (): ExtractedFields[] => [{ dimensionKey: null, criterionKey: null, metricKey: null, valueType: "text", normalizedValueNumeric: null, normalizedValueText: text.trim(), normalizedUnit: null, periodLabel: "unspecified" }];
  if (ctx.suppressTable && /^(?:net income|total net sales|revenues?)\s+[$(0-9]/i.test(text)) return unclassified();
  // Keep the original evidence row. Reassemble only tightly matching financial labels.
  if ((ctx.section === "summary" || ctx.section === "quarters") && ctx.filingYear) {
    const combined = (ctx.trailingLabel ?? "") + text.trim();
    const match = /^([一-龥\s]+?)(?:[（(](元|千元|万元|百万元|亿元)[）)])?\s*([-−\d][\d,.\s%−-]*)$/.exec(combined);
    if (match) {
      const label = match[1]!.replace(/\s/g,"");
      if (summaryMetric.test(label)) {
        const raw = match[3]!.trim().split(/\s+/);
        const unit = match[2] ?? ctx.unitHint;
        const key = /^营业/.test(label) ? "营业收入" : /非经常/.test(label) ? "扣非净利润" : /归属|归母/.test(label) ? "归母净利润" : "净利润";
        const cols = ctx.section === "quarters" ? ctx.yearColumns : ctx.quarter
          ? [ctx.filingYear + "-Q" + ctx.quarter, closePeriod(ctx.filingYear,ctx.quarter)] : ctx.partialHeader;
        // Growth rates in adjacent columns are not monetary figures.
        const values = ctx.section === "quarters" ? raw : raw.length !== 4 ? [] :
          ctx.quarter ? [raw[0]!,raw[2]!] : [raw[0]!,raw[1]!,raw[3]!];
        if (!cols || !unit || values.length !== cols.length || values.some(v=>v.endsWith("%"))) return unclassified();
        const found = extractTableRow(key+" "+values.join(" "),{yearColumns:cols,unitHint:unit});
        return found?.length ? found : unclassified();
      }
    }
  }
  const markdownTable = extractMarkdownTable(text, ctx);
  if (markdownTable) return markdownTable.length ? markdownTable : unclassified();
  if (ctx.ambiguousColumns && /^(?:net (?:income|loss)|total net sales|(?:total )?revenues?|营业总?收入|净利润|[am]rr)\s+[$£€(0-9-]/i.test(text.trim())) return unclassified();
  // Notes on pre-combination results belong to the acquiree, not to the reporting group.
  const acquireeNote = ctx.statement && (/被合并方.*净利润/.test(text) || /^净利润为[:：]\s*0\s*元。$/.test(text));
  // A comparison row with a percentage change must not fall through to
  // free text (which could silently read a table in 万元 as yuan).
  if (ctx.unitHint && /^(?:[一-龥]+净利润|营业总?收入)\s+[-\d,.]+\s+[-\d,.]+\s+[-\d.]+%$/.test(text.trim())) return unclassified();
  const tableRow = acquireeNote ? [] : extractTableRow(text, ctx);
  if (tableRow && tableRow.length > 0) return tableRow;
  if (tableRow) return [{ dimensionKey: null, criterionKey: null, metricKey: null, valueType: "text", normalizedValueNumeric: null, normalizedValueText: text.trim(), normalizedUnit: null, periodLabel: "unspecified" }];
  // Several "……分别为……" series in one passage: read each sentence, letting "同期" reuse the years named just before.
  if ((text.match(/分别为|分别是/g) ?? []).length >= 1 && /[。\n]/.test(text)) {
    let local: ExtractionContext = { ...ctx };
    const found: ExtractedFields[] = [];
    for (const sentence of text.split(/(?<=。)|\n/).map((part) => part.replace(/^[\s\-•·]+/, "").trim()).filter(Boolean)) {
      const own = /分别为|分别是/.test(sentence) ? extractParallelSeries(sentence, local.seriesYears) : [];
      if (own.length > 0) found.push(...own);
      local = updateExtractionContext(local, sentence);
    }
    if (found.length > 0) {
      const rest = text.split(/(?<=。)|\n/).filter((sentence) => !/分别为|分别是/.test(sentence)).join("\n");
      const others = rest.trim() ? extractAllClaimFields(rest, local).filter((item) => item.metricKey !== null) : [];
      return [...found, ...others];
    }
  }
  const segments = text.split(/\s*\|\s*/).map((part) => part.trim()).filter(Boolean);
  if (segments.length >= 2) {
    const periodCols = segments.map((part) => PERIOD_COLUMN_PATTERN.exec(part)).filter((match): match is RegExpExecArray => Boolean(match));
    const unitText = segments.map(part=>/^(?:unit|units|currency|单位|币种)\s*[:：]\s*(.+)$/i.exec(part)?.[1]).find(Boolean);
    const labels = segments.filter(part => !PERIOD_COLUMN_PATTERN.test(part) && !NOTES_COLUMN_PATTERN.test(part))
      .map(part => part.replace(/^(?:metric|item|指标|项目|科目)\s*[:：]\s*/i,""));
    const rowLabel = labels.find(label=>ROW_METRICS.some(([,re])=>re.test(label)));
    if (periodCols.length && rowLabel) {
      const values = periodCols.map(match=>match[2]!.trim());
      if (values.every(v=>!v || isStatementCell.test(v))) {
        const found = tableCellFields(rowLabel,values,periodCols.map(match=>period(match[1]!)),ctx,unitText);
        return found.length ? found : unclassified();
      }
      return unclassified();
    }
    // Preserve notes, but never scan an unrelated row as if it were the metric's column.
    const withoutNotes = segments.filter((part) => !NOTES_COLUMN_PATTERN.test(part));
    if (withoutNotes.length > 0 && withoutNotes.length < segments.length) {
      return extractMetricsFromText(withoutNotes.join(" | "));
    }
  }
  const clauses = text
    .split(/\r?\n|[;；]|(?:\.\s+|[,，。|]\s*)(?=(?:FY\s*20\d{2}\b|(?:Q[1-4]|H[12])\s*(?:FY\s*)?20\d\d|20\d\d\s*(?:年|Q[1-4])))/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (clauses.length >= 2) {
    const distinctPeriods = new Set(clauses.filter(part => !operatingForecast(part)).map((part) => period(part)).filter((p) => p !== "unspecified"));
    const fallbackPeriod = distinctPeriods.size === 1 ? [...distinctPeriods][0] : undefined;
    const seen = new Set<string>();
    const expanded = clauses
      .flatMap((part, index) => {
        const previous = clauses[index - 1];
        const shared = previous && operatingForecast(previous) && reportedLead.test(part) && /[;；]/.test(text)
          ? leadingPeriod(previous) : undefined;
        return extractMetricsFromText(part, shared ?? fallbackPeriod, ctx).filter(item => item.metricKey !== null);
      })
      .filter((item) => {
        const key = `${item.metricKey}|${item.periodLabel}|${item.normalizedUnit}|${item.normalizedValueNumeric}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    if (expanded.length > 0) return expanded;
  }
  return extractMetricsFromText(text, undefined, ctx);
}

function pendingMeasurement(text: string, metric: string): ExtractedFields {
  const candidate = period(normalizePdfText(text));
  const uncertain = (text.match(/\b(?:FY\s*)?20\d\d\b/gi)?.length ?? 0) > 1 ||
    (ambiguousSubperiod(text) && !explicitSubperiod(text) && !/-(?:3|6|9)M$|-YTD\d\d$/.test(candidate));
  return { dimensionKey: "traction", criterionKey: "traction.overall", metricKey: null, valueType: "text",
    normalizedValueNumeric: null, normalizedValueText: "待核实 [" + metric + "] " + text.trim(),
    normalizedUnit: null, periodLabel: uncertain ? "unspecified" : candidate };
}

export function extractAllClaimFields(rawText: string, ctx: ExtractionContext = {}): ExtractedFields[] {
  const fields = parseClaimFields(rawText, ctx);
  const scopeUnclear = ambiguousMeasure.test(rawText);
  const durationUnclear = ambiguousSubperiod(rawText) && !explicitSubperiod(rawText);
  const checked = fields.flatMap(field => {
    if (field.normalizedUnit === "count" && (!Number.isSafeInteger(field.normalizedValueNumeric) || Number(field.normalizedValueNumeric) < 0)) return [];
    if (/^(?:arr|mrr|revenue|net_income)$/.test(field.metricKey ?? "") && (scopeUnclear || !Number.isFinite(field.normalizedValueNumeric) ||
        ((field.metricKey === "arr" || field.metricKey === "mrr") && Number(field.normalizedValueNumeric) < 0) ||
        (durationUnclear && /^(?:FY)?20\d\d$|^unspecified$/.test(field.periodLabel)))) {
      return [pendingMeasurement(rawText, field.metricKey!)];
    }
    return [field];
  });
  // Explicit but unreadable financial labels remain searchable, with no zero
  // or artificial value for the valuation and risk engines to consume.
  if (!checked.length || !checked.some(f=>f.metricKey)) {
    const label = /\b([am]rr|revenues?|net (?:income|loss|profit))\b|([年月]度?经常性收入|营业总?收入|营收|净利润|净亏损)/i.exec(rawText);
    if (label && (scopeUnclear || !separateMeasure.test(rawText)) && !operatingForecast(rawText) && !perCustomerRunRate.test(rawText) &&
        (scopeUnclear || ctx.ambiguousColumns || /(?:[$£€¥￥]|[$\d][\d.,]*\s*(?:万元|千元|亿元|million)|\?\?+|待核实)/i.test(rawText))) {
      const metric = /arr|年度?经常性/i.test(label[0]) ? "arr" : /mrr|月度?经常性/i.test(label[0]) ? "mrr" : /net |净/.test(label[0].toLowerCase()) ? "net_income" : "revenue";
      return [pendingMeasurement(rawText, metric)];
    }
  }
  return checked.length ? checked : [{ dimensionKey:null,criterionKey:null,metricKey:null,valueType:"text",normalizedValueNumeric:null,normalizedValueText:rawText.trim(),normalizedUnit:null,periodLabel:"unspecified" }];
}

export function extractClaimFields(text: string): ExtractedFields {
  return extractAllClaimFields(text)[0]!;
}

/** Bump whenever extraction rules change, so stored claims are re-derived once on the next start. */
export const CLAIM_EXTRACTOR_VERSION = "2026-12-22-customer-scope-19";

/** Plain Chinese names for metric keys in text a person reads (summaries, requests, exports). */
export const METRIC_LABEL_ZH: Record<string, string> = {
  net_income_parent:"归母净利润", net_income_adjusted:"扣非净利润", arr: "ARR（年度经常性收入）", mrr: "MRR（月经常性收入）", revenue: "营业收入", net_income: "净利润", gross_margin: "毛利率",
  net_revenue_retention: "净收入留存率", retention: "留存率", churn: "流失率", customer_count: "客户数", headcount: "员工人数",
  funding_raised: "本轮融资额", valuation: "估值",
};

/** For queries over `claims c`: a claim counts only while some passage it quotes is still in use. */
export const CLAIM_STANDS = `c.deleted_at IS NULL AND c.disabled_at IS NULL AND EXISTS (
  SELECT 1 FROM claim_evidence_links cel JOIN evidence_items ei ON ei.id=cel.evidence_item_id
  JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id
  WHERE cel.claim_id=c.id AND cel.deleted_at IS NULL AND ei.disabled_at IS NULL
    AND dm.deal_id=c.deal_id AND dm.deleted_at IS NULL AND dm.current_version=sv.version
    AND (cel.relationship='supports' OR c.extraction_method NOT LIKE 'deterministic%')
)`;
// A lead is worth displaying, but only a claim supported by the data room
// (or an explicitly verified web source) can settle or open a diligence item.
const CLAIM_HAS_PRIMARY_SUPPORT = `c.claim_type<>'inference' AND EXISTS (
  SELECT 1 FROM claim_evidence_links l JOIN evidence_items ei ON ei.id=l.evidence_item_id
  JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials m ON m.id=sv.deal_material_id
  WHERE l.claim_id=c.id AND l.deleted_at IS NULL AND l.relationship='supports' AND ei.disabled_at IS NULL
    AND m.deal_id=c.deal_id AND m.deleted_at IS NULL AND m.current_version=sv.version
    AND (m.source_kind<>'${PUBLIC_LEAD_SOURCE_KIND}' OR ei.evidence_type='verified_fact')
)`;

export class VcClaimService {
  constructor(private readonly sqlite: Database.Database) {}

  // Repeated upload of identical bytes is read-only. Keep counts, never document
  // text, for just the last extraction. Any intervening write requires a full check.
  private lastCheck?: { dealId: string; local: number; external: number; evidence: number;
    counts: { claims: number; conflicts: number; missing: number } };
  private localChanges() { return Number(this.sqlite.prepare("SELECT total_changes()").pluck().get()); }
  private dataVersion() { return Number(this.sqlite.pragma("data_version",{ simple:true })); }

  analyzeDeal(dealId: string, actor: string): { created: number; updated: number; claims: number; conflicts: number; missing: number } {
    const last = this.lastCheck;
    const external = this.dataVersion();
    this.lastCheck = undefined;
    if (!this.sqlite.inTransaction && last?.dealId === dealId && last.external === external && last.local === this.localChanges()) {
      const reused = this.sqlite.transaction(() => {
        if (external !== this.dataVersion()) return false;
        this.audit(dealId,actor,"claims.extracted","deal",dealId,{evidence:last.evidence,created:0,updated:0,reused:true},Date.now());
        return true;
      }).immediate();
      if (reused) {
        this.lastCheck = {...last,local:this.localChanges()};
        return {created:0,updated:0,...last.counts};
      }
    }
    this.assertDeal(dealId); const evidence = this.sqlite.prepare(`SELECT ei.id,dm.deal_id,ei.quoted_text,ei.evidence_type,dm.source_kind,ei.source_version_id,ei.location_value,ei.block_index,
      ei.location_type,dm.id material_id,dm.title material_title,ei.content_hash,
      CASE WHEN ei.location_type='page' AND json_valid(ei.locator_metadata) THEN json_extract(ei.locator_metadata,'$.aiTranscribed') END transcribed FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND ei.disabled_at IS NULL AND dm.current_version=sv.version ORDER BY dm.created_at,dm.id,sv.version,ei.block_index,ei.created_at,ei.rowid`).all(dealId) as EvidenceRow[];
    let created = 0; let updated = 0; const now = Date.now();
    const aiBySource=new Map<string,any[]>()
    for(const row of this.sqlite.prepare("SELECT sv.id,json_extract(sv.metadata,'$.importReview.facts') facts FROM source_versions sv JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=? AND json_valid(sv.metadata) AND json_type(sv.metadata,'$.importReview.facts')='array'").all(dealId) as {id:string;facts:string}[]) aiBySource.set(row.id,JSON.parse(row.facts))
    const contexts = new Map<string, ExtractionContext>();
    // Some PDF text layers put the statement title and units after the data. Look
    // ahead only on that same page, never borrow units from the previous statement.
    const pages = new Map<string, { title?: string; units?: string; hasTotal?: boolean; cashFlow?: boolean }>();
    const pageKey = (e: EvidenceRow) => e.source_version_id + ":" + e.location_value;
    for (const e of evidence) {
      if (!e.location_value) continue;
      const page = pages.get(pageKey(e)) ?? {};
      const line = e.quoted_text.trim();
      if (/^(?:condensed )?consolidated statements? of (?:operations|income)$/i.test(line)) page.title = line;
      if (/^\(in (?:thousands|millions|billions)\b/i.test(line)) page.units = line;
      if (/^(?:(?:condensed )?consolidated statements? of cash flows|cash flows from operating activities)\b/i.test(line)) page.cashFlow = true;
      if (/^total revenues?[\s.…]+[$\d]/i.test(line)) page.hasTotal = true;
      pages.set(pageKey(e),page);
    }
    const statements = statementClaims(evidence.flatMap((e,i) => {
      if(e.location_type!=="page" || e.transcribed || isPublicLead(e.source_kind,e.evidence_type))return [];
      return [{ref:String(i),text:e.quoted_text.replace(/\s+/g," ").trim(),item:{id:e.id, materialId:e.material_id,
        sourceVersionId:e.source_version_id,materialTitle:e.material_title,locationType:e.location_type,
        locationValue:e.location_value,contentHash:e.content_hash}}];
    }));
    const snapshotPeriods = new Map<string, Set<string>>();
    for (const item of evidence) {
      const quarter = /\bQ([1-4])\s+(20\d\d)\s+Financial Results\b/i.exec(item.quoted_text);
      if (!quarter) continue;
      const labels = snapshotPeriods.get(item.source_version_id) ?? new Set<string>();
      labels.add(quarter[2] + "-Q" + quarter[1]);
      snapshotPeriods.set(item.source_version_id,labels);
    }
    // The active link index starts with claim_id. Looking up evidence_id once per
    // paragraph would otherwise rescan the links table thousands of times per filing.
    type Link = { claim_type: string; evidence_id: string; id: string; source_fingerprint: string | null; extraction_method: string };
    const linksByEvidence = new Map<string, Link[]>();
    const links = this.sqlite.prepare(`SELECT cel.evidence_item_id evidence_id,c.claim_type,c.id,c.source_fingerprint,c.extraction_method
      FROM claims c JOIN claim_evidence_links cel ON cel.claim_id=c.id
      WHERE c.deal_id=? AND cel.deleted_at IS NULL AND c.deleted_at IS NULL AND c.disabled_at IS NULL
        AND (cel.relationship='supports' OR c.extraction_method NOT LIKE 'deterministic%')
      ORDER BY c.created_at`);
    const retire = this.sqlite.prepare("UPDATE claims SET disabled_at=?,disabled_reason=?,updated_at=? WHERE id=?");
    const insertClaim = this.sqlite.prepare(`INSERT INTO claims(id,deal_id,claim_text,claim_type,verification_state,confidence,entity_key,dimension_key,criterion_key,metric_key,value_type,normalized_value_numeric,normalized_value_text,normalized_unit,period_label,source_fingerprint,extraction_method,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insertLink = this.sqlite.prepare("INSERT INTO claim_evidence_links(id,claim_id,evidence_item_id,relationship,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)");
    this.sqlite.transaction(() => {
      for (const link of links.iterate(dealId) as Iterable<Link>) {
        const group = linksByEvidence.get(link.evidence_id);
        if (group) group.push(link);
        else linksByEvidence.set(link.evidence_id, [link]);
      }
      for (const [idx,item] of evidence.entries()) {
        let ctx = contexts.get(item.source_version_id) ?? {};
        const page = pages.get(pageKey(item));
        if (page?.title && page.units && /^(?:three|six|nine|twelve) months ended/i.test(item.quoted_text.trim())) {
          ctx = updateExtractionContext(updateExtractionContext({}, page.title), page.units);
        }
        contexts.set(item.source_version_id, updateExtractionContext(ctx, item.quoted_text));
        const publicLead = isPublicLead(item.source_kind, item.evidence_type);
        // A web search hit may describe another company, so its claims stay unverified inferences.
        if (publicLead) this.sqlite.prepare("UPDATE claims SET disabled_at=?,disabled_reason=?,updated_at=? WHERE disabled_at IS NULL AND deleted_at IS NULL AND claim_type<>'inference' AND id IN (SELECT claim_id FROM claim_evidence_links WHERE evidence_item_id=? AND deleted_at IS NULL)").run(now, "public_lead_not_verification", now, item.id);
        // Some one-page investor sheets split a KPI into three adjacent PDF blocks.
        // Anchor the claim to the value; only join an exact label on the same page.
        const periods = snapshotPeriods.get(item.source_version_id);
        const subtotal = page?.hasTotal && /^net revenues?[\s.…]+[$\d]/i.test(item.quoted_text.trim());
        const cashFlowOpening = page?.cashFlow && !page.title && /^net (?:income|loss)[\s.…]+[$(\d]/i.test(item.quoted_text.trim());
        const table = statements.get(String(idx));
        const headerIds = table?.[0]?.context ?? [];
        let extracted: ExtractedFields[] = subtotal || cashFlowOpening ? [] : table ? table.map(cell => ({
          dimensionKey:"traction",criterionKey:"traction.overall",metricKey:cell.metric,valueType:"number",
          normalizedValueNumeric:cell.amount,normalizedValueText:null,normalizedUnit:cell.unit,periodLabel:cell.period
        })) : extractAllClaimFields(item.quoted_text, ctx);
        if (periods?.size === 1 && /^(?:\$\d[\d,.]*|\d{1,2}(?:\.\d+)?%)$/.test(item.quoted_text.trim())) {
          const suffix = [evidence[idx+1],evidence[idx+2]].map((e,j) =>
            e && e.source_version_id === item.source_version_id && item.location_value === e.location_value &&
            e.block_index === item.block_index + j + 1 ? e.quoted_text.trim() : "").join(" ");
          const q = [...periods][0]!;
          if (/^(?:Million|Billion|Thousand) Revenue$/i.test(suffix) && item.quoted_text.startsWith("$")) {
            extracted = extractMetricsFromText("Revenue " + item.quoted_text + " " + suffix.split(" ")[0],q);
          } else if (/^GAAP Gross Margin$/i.test(suffix) && item.quoted_text.endsWith("%")) {
            extracted = extractMetricsFromText("Gross margin " + item.quoted_text,q);
          }
        }
        const reviewed=aiBySource.get(item.source_version_id)
        if(reviewed){
          const line=item.quoted_text.normalize('NFKC').replace(/\s+/gu,' ').trim()
          extracted=extracted.filter(field=>{
            if(!field.metricKey||field.normalizedValueNumeric==null)return true
            const relevant=reviewed.filter(f=>f.metric===field.metricKey&&(line.includes(f.quote)||f.quote.includes(line)))
            if(relevant.some(f=>!['reported','ask'].includes(f.basis)))return false
            if(!['funding_raised','valuation'].includes(field.metricKey)&&/\b(forecast\w*|target\w*|projected|addressable market|average customer|expected|plan)\b|目标|预计|预测|计划|潜在/i.test(line))return false
            if(!relevant.length)return true
            if(relevant.some(f=>f.basis==="reported"&&f.period&&/^(?:19|20)\d\d$/.test(f.period)&&/^(?:19|20)\d\d$/.test(field.periodLabel)&&f.period!==field.periodLabel))return false
            return relevant.some(f=>(f.basis==='reported'||(f.basis==='ask'&&['funding_raised','valuation'].includes(field.metricKey!)))&&(f.amount==null||f.amount===field.normalizedValueNumeric))
          })
        }
        const type: ClaimType = publicLead ? "inference" : claimTypeForEvidence(item.evidence_type);
        const linked = linksByEvidence.get(item.id) ?? [];
        const existingLinks = publicLead ? linked.filter(l => l.claim_type === "inference") : linked;
        const existingByFingerprint = new Set(existingLinks.map((row) => row.source_fingerprint).filter(Boolean));
        const fingerprints = extracted.map((fields) => hash(`${item.id}\n${type}\n${JSON.stringify(fields)}` + (headerIds.length ? "\n"+headerIds.join(",") : "")));
        const freshFingerprints = new Set(fingerprints);
        // Retire stale deterministic claims whose extraction was invalidated by stricter grounding rules (never touch manual claims).
        for (const old of existingLinks) {
          if (old.extraction_method.startsWith("deterministic") &&
              (old.source_fingerprint ? !freshFingerprints.has(old.source_fingerprint) : !!table)) {
            retire.run(now, "superseded_by_extractor_upgrade", now, old.id);
            if(old.source_fingerprint)existingByFingerprint.delete(old.source_fingerprint);
          }
        }
        const legacyUnfingerprinted = existingLinks.find((row) => !row.source_fingerprint && row.extraction_method.startsWith("deterministic"));
        for (const [index, fields] of extracted.entries()) {
          const fingerprint = fingerprints[index]!;
          if (existingByFingerprint.has(fingerprint)) continue;
          if (legacyUnfingerprinted && index === 0 && !headerIds.length) {
            this.sqlite.prepare(`UPDATE claims SET entity_key=?,dimension_key=?,criterion_key=?,metric_key=?,value_type=?,normalized_value_numeric=?,normalized_value_text=?,normalized_unit=?,period_label=?,source_fingerprint=?,extraction_method='deterministic-v2',updated_at=? WHERE id=?`).run(`deal:${dealId}`, fields.dimensionKey, fields.criterionKey, fields.metricKey, fields.valueType, fields.normalizedValueNumeric, fields.normalizedValueText, fields.normalizedUnit, fields.periodLabel, fingerprint, now, legacyUnfingerprinted.id);
            existingByFingerprint.add(fingerprint); updated += 1; continue;
          }
          const id = randomUUID();
          const pending = fields.normalizedValueText?.startsWith("待核实 [") || fields.normalizedUnit?.startsWith("currency_unspecified");
          insertClaim.run(id, dealId, item.quoted_text.trim(), type, pending ? "unknown" : baseState(type), pending ? null : confidence(type), `deal:${dealId}`, fields.dimensionKey, fields.criterionKey, fields.metricKey, fields.valueType, fields.normalizedValueNumeric, fields.normalizedValueText, fields.normalizedUnit, fields.periodLabel, fingerprint, "deterministic-v2", actor, now, now);
          insertLink.run(randomUUID(), id, item.id, "supports", actor, now, now);
          for(const ref of headerIds)insertLink.run(randomUUID(),id,ref,"context",actor,now,now);
          existingByFingerprint.add(fingerprint); created += 1;
        }
      }
      this.audit(dealId, actor, "claims.extracted", "deal", dealId, { evidence: evidence.length, created, updated }, now);
    })();
    this.rebuildDerived(dealId);
    const { count } = this.sqlite.prepare(`SELECT count(*) count FROM claims c WHERE c.deal_id=? AND ${CLAIM_STANDS}`).get(dealId) as { count: number };
    const counts = { claims: count, conflicts: this.listConflicts(dealId).filter((item) => item.status === "open").length,
      missing: this.listMissing(dealId).filter((item) => item.status === "unknown").length };
    if (!this.sqlite.inTransaction && external === this.dataVersion()) {
      this.lastCheck = { dealId, local:this.localChanges(), external, evidence:evidence.length, counts };
    }
    return { created, updated, ...counts };
  }

  /** Withdrawing or rewording a passage changes which figures stand, so conflicts and gaps are rebuilt at once, not at the next screening. */
  evidenceChanged(evidenceId: string, actor: string): void {
    const row = this.sqlite.prepare("SELECT dm.deal_id id FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE ei.id=?").get(evidenceId) as { id: string } | undefined;
    if (row) this.analyzeDeal(row.id, actor);
  }

  createClaim(input: { dealId: string; claimText: string; claimType: ClaimType; evidenceIds: string[]; actor: string; relationship?: "supports" | "refutes" | "context" }): VcClaimItem {
    this.assertDeal(input.dealId); if (!input.claimText.trim()) throw new VcImportError("vc_claim_text_required");
    const ids = [...new Set(input.evidenceIds)]; if (!ids.length) throw new VcImportError("vc_claim_evidence_required", 422);
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.sqlite.prepare(`SELECT ei.id FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND dm.current_version=sv.version AND ei.disabled_at IS NULL AND ei.id IN (${placeholders})`).all(input.dealId, ...ids) as Array<{ id: string }>;
    if (rows.length !== ids.length) throw new VcImportError("vc_claim_evidence_invalid", 422);
    const now = Date.now(); const id = randomUUID(); const fields = extractClaimFields(input.claimText); const relationship = input.relationship ?? "supports";
    this.sqlite.transaction(() => {
      this.sqlite.prepare(`INSERT INTO claims(id,deal_id,claim_text,claim_type,verification_state,confidence,entity_key,dimension_key,criterion_key,metric_key,value_type,normalized_value_numeric,normalized_value_text,normalized_unit,period_label,source_fingerprint,extraction_method,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.dealId, input.claimText.trim(), input.claimType, baseState(input.claimType), confidence(input.claimType), `deal:${input.dealId}`, fields.dimensionKey, fields.criterionKey, fields.metricKey, fields.valueType, fields.normalizedValueNumeric, fields.normalizedValueText, fields.normalizedUnit, fields.periodLabel, `manual:${id}`, "manual", input.actor, now, now);
      const insert = this.sqlite.prepare("INSERT INTO claim_evidence_links(id,claim_id,evidence_item_id,relationship,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)"); ids.forEach((evidenceId) => insert.run(randomUUID(), id, evidenceId, relationship, input.actor, now, now));
      this.audit(input.dealId, input.actor, "claim.created", "claim", id, { evidenceIds: ids, claimType: input.claimType }, now);
    })();
    this.rebuildDerived(input.dealId); return this.claim(id);
  }

  snapshot(dealId: string): { claims: VcClaimItem[]; conflicts: VcClaimConflict[]; missing: VcMissingInformation[]; unknownCount: number } {
    this.assertDeal(dealId); this.rebuildDerived(dealId); const claims = this.listClaims(dealId); const conflicts = this.listConflicts(dealId); const missing = this.listMissing(dealId); return { claims, conflicts, missing, unknownCount: missing.filter((item) => item.status === "unknown").length };
  }

  listClaims(dealId: string): VcClaimItem[] {
    const passages = new Map<string, Array<Record<string, unknown>>>();
    const query = this.sqlite.prepare(`SELECT cel.claim_id,ei.id,cel.relationship,ei.quoted_text,dm.title material_title,
      sv.version source_version,ei.location_type,ei.location_value
      FROM claims c JOIN claim_evidence_links cel ON cel.claim_id=c.id JOIN evidence_items ei ON ei.id=cel.evidence_item_id
      JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id
      WHERE c.deal_id=? AND c.disabled_at IS NULL AND c.deleted_at IS NULL AND cel.deleted_at IS NULL AND ei.disabled_at IS NULL
      ORDER BY cel.created_at,cel.rowid`);
    for (const row of query.iterate(dealId) as Iterable<Record<string, unknown>>) {
      const id = String(row.claim_id);
      const group = passages.get(id);
      if (group) group.push(row);
      else passages.set(id, [row]);
    }
    const claims = this.sqlite.prepare(`SELECT c.* FROM claims c WHERE c.deal_id=? AND ${CLAIM_STANDS} ORDER BY c.created_at,c.id`);
    return (claims.all(dealId) as Array<Record<string, unknown>>).map(row => this.toClaim(row, passages.get(String(row.id)) ?? []));
  }
  listMissing(dealId: string): VcMissingInformation[] { return (this.sqlite.prepare("SELECT * FROM missing_information WHERE deal_id=? ORDER BY dimension_key,criterion_key").all(dealId) as Array<Record<string, unknown>>).map((row) => ({ id: String(row.id), dealId: String(row.deal_id), rubricVersionId: String(row.rubric_version_id), dimensionKey: String(row.dimension_key), criterionKey: String(row.criterion_key), criterionLabel: String(row.criterion_label), status: row.status as VcMissingInformation["status"], reason: String(row.reason), resolutionClaimId: row.resolution_claim_id === null ? null : String(row.resolution_claim_id) })); }
  listConflicts(dealId: string): VcClaimConflict[] { return (this.sqlite.prepare("SELECT * FROM claim_conflicts WHERE deal_id=? ORDER BY created_at,id").all(dealId) as Array<Record<string, unknown>>).map((row) => { const members = (this.sqlite.prepare(`SELECT c.* FROM claims c JOIN claim_conflict_members ccm ON ccm.claim_id=c.id WHERE ccm.conflict_id=? ORDER BY c.created_at,c.id`).all(row.id) as Array<Record<string, unknown>>).map((claim) => this.toClaim(claim)); return { id: String(row.id), dealId: String(row.deal_id), entityKey: String(row.entity_key), metricKey: String(row.metric_key), periodLabel: String(row.period_label), normalizedUnit: row.normalized_unit === null ? null : String(row.normalized_unit), status: row.status as VcClaimConflict["status"], conflictKind: row.conflict_kind as VcClaimConflict["conflictKind"], summary: String(row.summary), members, resolvedBy: row.resolved_by == null ? null : String(row.resolved_by), resolutionNote: row.resolution_note == null ? null : String(row.resolution_note), resolvedAt: row.resolved_at == null ? null : new Date(Number(row.resolved_at)).toISOString() }; }); }

  /**
   * An analyst rules a conflict a false positive (for example "58%" read as a customer count). A reason is
   * required and audited; later rebuilds keep the decision. Members drop back to their normal state.
   */
  dismissConflict(conflictId: string, input: { actor: string; reason: string }): VcClaimConflict {
    const row = this.sqlite.prepare("SELECT deal_id,status FROM claim_conflicts WHERE id=?").get(conflictId) as { deal_id: string; status: string } | undefined;
    if (!row) throw new VcImportError("vc_conflict_not_found", 404);
    const actor = input.actor?.trim(); const reason = input.reason?.trim();
    if (!actor || !reason || reason.length > 1000) throw new VcImportError("vc_conflict_reason_required", 422);
    if (row.status !== "open") throw new VcImportError("vc_conflict_not_open", 409);
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE claim_conflicts SET status='dismissed',resolved_by=?,resolution_note=?,resolved_at=?,updated_at=? WHERE id=?").run(actor, `false_positive: ${reason}`, now, now, conflictId);
      this.sqlite.prepare("UPDATE claims SET verification_state=CASE claim_type WHEN 'verified_fact' THEN 'confirmed' WHEN 'founder_claim' THEN 'plausible' ELSE 'unknown' END,updated_at=? WHERE verification_state='conflict' AND id IN (SELECT claim_id FROM claim_conflict_members WHERE conflict_id=?) AND id NOT IN (SELECT ccm.claim_id FROM claim_conflict_members ccm JOIN claim_conflicts cc ON cc.id=ccm.conflict_id WHERE cc.status='open' AND cc.id<>?)").run(now, conflictId, conflictId);
      this.audit(row.deal_id, actor, "conflict.dismissed_false_positive", "claim_conflict", conflictId, { reason }, now);
    })();
    return this.listConflicts(row.deal_id).find((c) => c.id === conflictId)!;
  }

  /** Undo a false-positive ruling: the conflict is open again and blocks as before. */
  reopenConflict(conflictId: string, input: { actor: string; reason: string }): VcClaimConflict {
    const row = this.sqlite.prepare("SELECT deal_id,status,resolved_by FROM claim_conflicts WHERE id=?").get(conflictId) as { deal_id: string; status: string; resolved_by: string | null } | undefined;
    if (!row) throw new VcImportError("vc_conflict_not_found", 404);
    const actor = input.actor?.trim(); const reason = input.reason?.trim();
    if (!actor || !reason) throw new VcImportError("vc_conflict_reason_required", 422);
    if (row.status === "open" || row.resolved_by == null) throw new VcImportError("vc_conflict_not_reopenable", 409);
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE claim_conflicts SET status='open',resolved_by=NULL,resolution_note=NULL,resolved_at=NULL,updated_at=? WHERE id=?").run(now, conflictId);
      this.audit(row.deal_id, actor, "conflict.reopened", "claim_conflict", conflictId, { reason }, now);
    })();
    this.rebuildDerived(row.deal_id);
    return this.listConflicts(row.deal_id).find((c) => c.id === conflictId)!;
  }

  /**
   * Claims stored before an extractor fix keep their old (wrong) values until the deal is re-analysed.
   * Re-analyse every deal once per extractor version so fixes such as "58% is not a customer count" reach saved data.
   */
  reextractIfStale(actor: string, reconcile?: (dealId: string, actor: string) => void): { version: string; deals: number } | null {
    this.sqlite.exec("CREATE TABLE IF NOT EXISTS vc_runtime_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    const current = this.sqlite.prepare("SELECT value FROM vc_runtime_meta WHERE key='claims_extractor_version'").get() as { value: string } | undefined;
    if (current?.value === CLAIM_EXTRACTOR_VERSION) return null;
    const deals = this.sqlite.prepare("SELECT id FROM deals WHERE deleted_at IS NULL").all() as Array<{ id: string }>;
    // A restart after an interrupted upgrade can retry a deal without leaving its requests
    // on the old figures. Keep the transaction per deal so large libraries need no long lock.
    const upgrade = this.sqlite.transaction((id: string) => {
      this.analyzeDeal(id, actor);
      reconcile?.(id, actor);
    });
    for (const deal of deals) upgrade.immediate(deal.id);
    this.sqlite.prepare("INSERT INTO vc_runtime_meta (key,value,updated_at) VALUES ('claims_extractor_version',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(CLAIM_EXTRACTOR_VERSION, Date.now());
    return { version: CLAIM_EXTRACTOR_VERSION, deals: deals.length };
  }

  /**
   * Distinct figures after allowing for rounding inside one document: a table's "-0.11 亿" and the same filing's "-1114.51 万" are one number.
   * Across different documents every difference counts ($200M vs $208M is a real discrepancy).
   */
  private distinctValues(members: Array<Record<string, unknown>>): Set<string> {
    const sourceOf = (claimId: string) => (this.sqlite.prepare("SELECT ei.source_version_id s FROM claim_evidence_links cel JOIN evidence_items ei ON ei.id=cel.evidence_item_id WHERE cel.claim_id=? AND cel.deleted_at IS NULL ORDER BY cel.created_at LIMIT 1").get(claimId) as { s: string } | undefined)?.s ?? claimId;
    const clusters: Array<{ unit: string; value: number; source: string; step: number }> = [];
    for (const item of members) {
      const unit = String(item.normalized_unit); const value = Number(item.normalized_value_numeric); const source = sourceOf(String(item.id));
      const step = unit === "count" ? 0 : reportedStep(String(item.claim_text), value);
      const same = clusters.find(c => c.unit === unit && (c.value === value || (c.source === source && c.step !== step &&
        Math.abs(c.value - value) <= Math.max(c.step, step) / 2)));
      if (!same) clusters.push({ unit, value, source, step });
      else if (same.source === source && step < same.step) { same.value = value; same.step = step; }
    }
    return new Set(clusters.map((c) => `${c.unit}:${c.value}`));
  }
  private rebuildDerived(dealId: string): void { this.rebuildConflicts(dealId); this.rebuildMissing(dealId); }
  private rebuildConflicts(dealId: string): void {
    const claims = this.sqlite.prepare(`SELECT c.* FROM claims c WHERE c.deal_id=? AND ${CLAIM_STANDS} AND ${CLAIM_HAS_PRIMARY_SUPPORT}
      AND c.metric_key IS NOT NULL AND c.normalized_value_numeric IS NOT NULL ORDER BY c.created_at,c.id`).all(dealId) as Array<Record<string, unknown>>;
    // GAAP vs Non-GAAP / Adjusted figures (e.g. GAAP gross margin 79% vs Non-GAAP 82%) are different accounting bases, never contradictions.
    const accountingBasis = (metricKey: string, text: string): string => {
      if (metricKey !== "gross_margin" && metricKey !== "net_income") return "";
      if (/\bnon-?\s?gaap\b|\bnon-?\s?ifrs\b|\badjusted\b|经调整|扣非/i.test(text)) return "|non_gaap";
      if (/\bgaap\b|\bifrs\b/i.test(text)) return "|gaap";
      return "";
    };
    const roundOf = (text: string) => {
      const series = /\bseries\s+([a-l])\b|(?<![a-z])([a-l])\s*\+?\s*轮/i.exec(text)?.slice(1).find(Boolean);
      if (series) return series.toUpperCase();
      if (/\bpre[- ]?seed(?=\s+(?:funding|round|financing)\b)|种子前(?:轮|融资)/i.test(text)) return "PRE-SEED";
      if (/\bseed(?=\s+(?:funding|round|financing)\b)|种子轮|天使轮/i.test(text)) return "SEED";
      return "";
    };
    const groups = new Map<string, Array<Record<string, unknown>>>();
    for (const claim of claims) {
      const printedPeriod = String(claim.period_label ?? "").replace(/^FY(20\d{2})$/i, "$1");
      const canonicalPeriod = /^(?:revenue|net_income(?:_parent|_adjusted)?|gross_margin)$/.test(String(claim.metric_key))
        ? calendarSpan(printedPeriod) : printedPeriod;
      const basis = accountingBasis(String(claim.metric_key ?? ""), String(claim.claim_text ?? ""));
      const key = `${claim.entity_key}|${claim.metric_key}|${canonicalPeriod}${basis}`;
      // A pasted source can contain several rounds. Bind the round to the
      // clause that actually yielded this amount, not the first round mentioned.
      const clause = claim.metric_key === "funding_raised" ? String(claim.claim_text).split(/[\n;；]/).find(part =>
        roundOf(part) && extractMetricsFromText(part).some(f => f.metricKey === "funding_raised" &&
          f.normalizedValueNumeric === Number(claim.normalized_value_numeric))) : undefined;
      const scoped = clause ? key + "|series:" + roundOf(clause) : key;
      groups.set(scoped, [...(groups.get(scoped) ?? []), claim]);
    }
    const active = new Set<string>(); const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE claims SET verification_state=CASE WHEN normalized_unit GLOB 'currency_unspecified*' THEN 'unknown' WHEN claim_type='verified_fact' THEN 'confirmed' WHEN claim_type='founder_claim' THEN 'plausible' ELSE 'unknown' END,updated_at=? WHERE deal_id=? AND deleted_at IS NULL AND disabled_at IS NULL AND metric_key IS NOT NULL").run(now, dealId);
      for (const members of groups.values()) {
        const distinct = this.distinctValues(members); if (distinct.size < 2) continue;
        const first = members[0]!;
        // Valuations are only comparable on the same basis (pre vs post money) and for the same round.
        // Extraction deliberately chooses a separately labeled pre-money amount
        // when both bases are printed. The nearby post-money quote is not its basis.
        const basisOf = (text: string) => /投前|pre-?\s?money/i.test(text) ? "pre" : /投后|post-?\s?money|including the new (?:capital|money|funding)|含本轮/i.test(text) ? "post" : "unknown";
        const valuationBasisUnclear = String(first.metric_key) === "valuation" && (() => {
          const bases = new Set(members.map((item) => basisOf(String(item.claim_text ?? ""))));
          const rounds = new Set(members.map((item) => roundOf(String(item.claim_text ?? ""))).filter(Boolean));
          return bases.has("unknown") || bases.size > 1 || rounds.size > 1;
        })();
        const periodUnclear = String(first.period_label ?? "").toLowerCase() === "unspecified" || valuationBasisUnclear;
        const unitUnclear = members.some((item) => String(item.normalized_unit ?? "").includes("currency_unspecified"));
        const units = new Set(members.map((item) => String(item.normalized_unit))); const kind = units.size > 1 ? "unit_mismatch" : "value_mismatch"; const ids = members.map((item) => String(item.id)).sort(); const fingerprint = hash(`${dealId}\n${ids.join("\n")}`);
        if (periodUnclear || unitUnclear) {
          // Unclear period or currency basis: record as basis-check-needed (dismissed from hard open conflicts) so it never blocks Risk Gate.
          let existing = this.sqlite.prepare("SELECT id FROM claim_conflicts WHERE fingerprint=?").get(fingerprint) as { id: string } | undefined;
          const note = valuationBasisUnclear
            ? "待核对口径：估值是投前还是投后、属于哪一轮没有写清，不直接判为硬冲突"
            : "待核对口径：期间或单位口径不明确，不直接判为硬冲突";
          if (!existing) {
            existing = { id: randomUUID() };
            this.sqlite.prepare("INSERT INTO claim_conflicts(id,deal_id,entity_key,metric_key,period_label,normalized_unit,status,conflict_kind,summary,fingerprint,resolution_note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(existing.id, dealId, first.entity_key, first.metric_key, first.period_label, units.size === 1 ? first.normalized_unit : null, "dismissed", kind, `待核对口径：${METRIC_LABEL_ZH[String(first.metric_key)] ?? String(first.metric_key)} 有 ${distinct.size} 个口径不明的数值`, fingerprint, note, now, now);
          } else {
            // Touch the row only when something changes: risk reviews are bound to the conflict's updated_at.
            this.sqlite.prepare("UPDATE claim_conflicts SET status='dismissed',resolution_note=?,updated_at=? WHERE id=? AND resolved_by IS NULL AND (status<>'dismissed' OR resolution_note IS NOT ?)").run(note, now, existing.id, note);
          }
          const insertMember = this.sqlite.prepare("INSERT OR IGNORE INTO claim_conflict_members(id,conflict_id,claim_id,created_at,updated_at) VALUES(?,?,?,?,?)");
          ids.forEach((claimId) => insertMember.run(randomUUID(), existing!.id, claimId, now, now));
          continue;
        }
        active.add(fingerprint);
        let conflict = this.sqlite.prepare("SELECT id FROM claim_conflicts WHERE fingerprint=?").get(fingerprint) as { id: string } | undefined;
        if (!conflict) {
          // New material on a question already open is the same question: keep its id so the judgment, request and risk stay attached.
          // A conflict an analyst closed is not reused; fresh evidence there opens a new one.
          conflict = this.sqlite.prepare(`SELECT id FROM claim_conflicts WHERE deal_id=? AND status='open' AND metric_key=? AND entity_key IS ? AND id IN (SELECT conflict_id FROM claim_conflict_members WHERE claim_id IN (${ids.map(() => "?").join(",")})) ORDER BY created_at LIMIT 1`)
            .get(dealId, first.metric_key, first.entity_key, ...ids) as { id: string } | undefined;
          if (conflict) {
            this.sqlite.prepare("UPDATE claim_conflicts SET fingerprint=?,conflict_kind=?,normalized_unit=?,summary=?,updated_at=? WHERE id=?")
              .run(fingerprint, kind, units.size === 1 ? first.normalized_unit : null, `${METRIC_LABEL_ZH[String(first.metric_key)] ?? String(first.metric_key)}在材料里有 ${distinct.size} 个不同数值，系统不替你选，请对照原文核实`, now, conflict.id);
            this.sqlite.prepare(`DELETE FROM claim_conflict_members WHERE conflict_id=? AND claim_id NOT IN (${ids.map(() => "?").join(",")})`).run(conflict.id, ...ids);
          }
        }
        if (!conflict) { conflict = { id: randomUUID() }; this.sqlite.prepare("INSERT INTO claim_conflicts(id,deal_id,entity_key,metric_key,period_label,normalized_unit,status,conflict_kind,summary,fingerprint,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(conflict.id, dealId, first.entity_key, first.metric_key, first.period_label, units.size === 1 ? first.normalized_unit : null, "open", kind, `${METRIC_LABEL_ZH[String(first.metric_key)] ?? String(first.metric_key)}在材料里有 ${distinct.size} 个不同数值，系统不替你选，请对照原文核实`, fingerprint, now, now); }
        // Reopen only conflicts the system parked; one an analyst closed stays closed until they reopen it.
        else this.sqlite.prepare("UPDATE claim_conflicts SET status='open',resolution_note=NULL,updated_at=? WHERE id=? AND status='dismissed' AND resolved_by IS NULL").run(now, conflict.id);
        const insertMember = this.sqlite.prepare("INSERT OR IGNORE INTO claim_conflict_members(id,conflict_id,claim_id,created_at,updated_at) VALUES(?,?,?,?,?)"); ids.forEach((claimId) => insertMember.run(randomUUID(), conflict!.id, claimId, now, now));
        const stillOpen = (this.sqlite.prepare("SELECT status FROM claim_conflicts WHERE id=?").get(conflict.id) as { status: string }).status === "open";
        if (stillOpen) this.sqlite.prepare(`UPDATE claims SET verification_state='conflict',updated_at=? WHERE id IN (${ids.map(() => "?").join(",")})`).run(now, ...ids);
      }
      const open = this.sqlite.prepare("SELECT id,fingerprint FROM claim_conflicts WHERE deal_id=? AND status='open'").all(dealId) as Array<{ id: string; fingerprint: string }>; open.filter((item) => !active.has(item.fingerprint)).forEach((item) => this.sqlite.prepare("UPDATE claim_conflicts SET status='dismissed',resolution_note='No longer present in active claims',updated_at=? WHERE id=?").run(now, item.id));
    })();
  }
  private rebuildMissing(dealId: string): void {
    const deal = this.sqlite.prepare("SELECT fund_id,stage FROM deals WHERE id=?").get(dealId) as { fund_id: string; stage: string };
    const rubric = (this.sqlite.prepare("SELECT id FROM rubric_versions WHERE fund_id=? AND status='published' AND deleted_at IS NULL AND lower(stage)=lower(?) ORDER BY version DESC LIMIT 1").get(deal.fund_id, deal.stage) ?? this.sqlite.prepare("SELECT id FROM rubric_versions WHERE fund_id=? AND status='published' AND deleted_at IS NULL ORDER BY version DESC LIMIT 1").get(deal.fund_id)) as { id: string } | undefined; if (!rubric) return;
    const criteria = this.sqlite.prepare("SELECT dimension_key,criterion_key,label FROM rubric_dimensions WHERE rubric_version_id=? AND deleted_at IS NULL ORDER BY ordinal").all(rubric.id) as Array<{ dimension_key: string; criterion_key: string; label: string }>; const now = Date.now();
    const upsert = this.sqlite.prepare(`INSERT INTO missing_information(id,deal_id,rubric_version_id,dimension_key,criterion_key,criterion_label,status,reason,resolution_claim_id,generated_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(deal_id,rubric_version_id,criterion_key) DO UPDATE SET status=excluded.status,reason=excluded.reason,resolution_claim_id=excluded.resolution_claim_id,generated_at=excluded.generated_at,updated_at=excluded.updated_at`);
    // The presence check is by dimension, while each rubric criterion still
    // gets its own record. Preserve the same first cited claim for all siblings.
    const first = this.sqlite.prepare(`SELECT c.id FROM claims c WHERE c.deal_id=? AND c.dimension_key=?
      AND ${CLAIM_STANDS} AND ${CLAIM_HAS_PRIMARY_SUPPORT} ORDER BY c.created_at LIMIT 1`).pluck();
    this.sqlite.transaction(() => {
      const sources = new Map<string, string | null>();
      for (const criterion of criteria) {
        const key = criterion.dimension_key;
        if (!sources.has(key)) sources.set(key, (first.get(dealId, key) as string | undefined) ?? null);
        const claim = sources.get(key);
        upsert.run(randomUUID(), dealId, rubric.id, key, criterion.criterion_key, criterion.label,
          claim ? "resolved" : "unknown", claim ? "Cited claim available." :
          "No cited claim found; remains Unknown and is not treated as a negative fact.", claim, now, now, now);
      }
    })();
  }
  private claim(id: string): VcClaimItem { const row = this.sqlite.prepare("SELECT * FROM claims WHERE id=?").get(id) as Record<string, unknown> | undefined; if (!row) throw new VcImportError("vc_claim_not_found", 404); return this.toClaim(row); }
  private toClaim(row: Record<string, unknown>, passages?: Array<Record<string, unknown>>): VcClaimItem {
    const evidence = passages ?? this.sqlite.prepare(`SELECT ei.id,cel.relationship,ei.quoted_text,dm.title material_title,sv.version source_version,ei.location_type,ei.location_value FROM claim_evidence_links cel JOIN evidence_items ei ON ei.id=cel.evidence_item_id JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE cel.claim_id=? AND cel.deleted_at IS NULL AND ei.disabled_at IS NULL ORDER BY cel.created_at,cel.rowid`).all(row.id) as Array<Record<string, unknown>>;
    return { id: String(row.id), dealId: String(row.deal_id), claimText: String(row.claim_text), claimType: row.claim_type as ClaimType, verificationState: row.verification_state as VcClaimItem["verificationState"], confidence: row.confidence === null ? null : Number(row.confidence), entityKey: row.entity_key === null ? null : String(row.entity_key), dimensionKey: row.dimension_key === null ? null : String(row.dimension_key), criterionKey: row.criterion_key === null ? null : String(row.criterion_key), metricKey: row.metric_key === null ? null : String(row.metric_key), valueType: row.value_type === null ? null : String(row.value_type), normalizedValueNumeric: row.normalized_value_numeric === null ? null : Number(row.normalized_value_numeric), normalizedValueText: row.normalized_value_text === null ? null : String(row.normalized_value_text), normalizedUnit: row.normalized_unit === null ? null : String(row.normalized_unit), periodLabel: row.period_label === null ? null : String(row.period_label), extractionMethod: String(row.extraction_method), sourceFingerprint: row.source_fingerprint === null ? null : String(row.source_fingerprint), createdBy: String(row.created_by), evidence: evidence.map((item) => ({ id: String(item.id), relationship: item.relationship as "supports" | "refutes" | "context", quotedText: String(item.quoted_text), materialTitle: String(item.material_title), sourceVersion: Number(item.source_version), locationType: item.location_type as VcEvidenceItem["locationType"], locationValue: String(item.location_value) })) };
  }
  private assertDeal(dealId: string): void { if (!this.sqlite.prepare("SELECT 1 FROM deals WHERE id=? AND deleted_at IS NULL").get(dealId)) throw new VcImportError("vc_deal_not_found", 404); }
  private audit(dealId: string, actor: string, action: string, entityType: string, entityId: string, value: unknown, now: number): void { this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), dealId, actor, action, entityType, entityId, JSON.stringify(value), now, now, now); }
}
