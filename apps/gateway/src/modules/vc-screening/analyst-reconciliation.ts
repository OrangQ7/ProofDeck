import { source } from "./analyst-validation.js";
import type { Passage, ReviewMode } from "./analyst-tools.js";

type Kind = "financing" | "operating" | "research" | "cash" | "endingCash";
type Reason = "missing_rows" | "uncertain_columns" | "unbalanced" | "missing_label";
type Source = ReturnType<typeof source>;
interface Row {
  label: string;
  values: number[];
  sources: Source[];
}
export interface Reconciliation {
  kind: Kind;
  columns: number;
  terms: number[];
  total: number;
  rows: Row[];
  totalValues: number[];
  totalRefs: string[];
  header: string[];
  sources: Source[];
}
export interface ReconciliationIssue {
  kind: Kind;
  reason: Reason;
  sources: Source[];
}

const quote = (p: Passage) => source(p, p.text.trim());
const permitted = (p: Passage) => p.item.locationType === "page" && p.item.aiProcessingAllowed !== false &&
  !p.item.publicLead && !p.item.disabledAt && !p.item.locatorMetadata?.aiTranscribed;
const sameDocument = (a: Passage, b: Passage) =>
  a.item.sourceVersionId === b.item.sourceVersionId && a.item.materialId === b.item.materialId;
const years = /^(?:19\d{2}|20\d{2})(?:\s+(?:19\d{2}|20\d{2}))*$/;
const currencyColumns = /^(?:(?:US\$|HK\$|CA\$|AU\$|USD|RMB|CNY|EUR|GBP|HKD|CAD|AUD|[$¥£€])\s*){2,}$/i;
const datePart = /^(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s*)?(?:\d{1,2},?)?$/i;
const period = /\b(?:months?|quarters?|years?) ended\b/i;
const scale = /\bin (?:thousands|millions|billions)\b/i;
const currency = /US\$|HK\$|CA\$|AU\$|\b(?:USD|RMB|CNY|EUR|GBP|HKD|CAD|AUD)\b|[$¥£€]/gi;
const tableTitle = /(?:reconciliation.*GAAP|GAAP.*reconciliation)/i;
const numeric = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)$/;
const textOf = (row: Passage) => row.text.normalize("NFKC").trim();

// Read only the signed integer suffix. A bad token inside a row must not
// truncate the arithmetic to the columns that happen to follow it.
function parseLine(text: string) {
  const tokens = text.replace(currency, " ").trim().split(/\s+/);
  const values: number[] = [];
  while (tokens.length) {
    const raw = tokens.at(-1)!;
    const signed = raw.replace(/^\(([^()]+)\)$/, "-$1").replace(/^−/, "-");
    if (/^[—–]$/.test(raw)) values.unshift(0);
    else if (numeric.test(signed)) values.unshift(Number(signed.replaceAll(",", "")));
    else break;
    tokens.pop();
  }
  return { label: tokens.join(" "), values };
}

const financingEnd = /^net cash .{0,50}financing activities$/i;
const operatingStart = /^(?:GAAP (?:income|loss|profit) from operations|(?:income|loss|profit) from operations on GAAP basis)$/i;
const operatingEnd = /^(?:non[- ]GAAP (?:income|loss|profit) from operations|(?:income|loss|profit) from operations on non[- ]GAAP basis)$/i;
const sections = [
  { kind: "financing", start: /^(?:cash flows? from )?financing activities\s*:?$/i, end: financingEnd },
  { kind: "operating", start: operatingStart, end: operatingEnd },
  { kind: "research", start: /^(?:GAAP research and development (?:operating )?expenses|research and development on GAAP basis)$/i,
    end: /^(?:non[- ]GAAP research and development (?:operating )?expenses|research and development on non[- ]GAAP basis)$/i },
  { kind: "cash", start: /^GAAP net cash .{0,55}operating activities$/i,
    end: /^(?:non[- ]GAAP )?(?:adjusted )?free cash flow(?: \(non[- ]GAAP\))?$/i },
] as const;

const endCash = /^cash(?:,| and) cash equivalents(?:,? and restricted cash)?,? at (?:the )?end of (?:the )?period$/i;
const cashLabels = [
  /^net cash .{0,50}operating activities$/i,
  /^net cash .{0,50}investing activities$/i,
  financingEnd,
  /^(?:effect|impact) of (?:foreign )?exchange .{0,30}on cash\b/i,
  /^net (?:increase|decrease|change)(?: \((?:increase|decrease)\))? in cash\b/i,
  /^cash(?:,| and) cash equivalents(?:,? and restricted cash)?,? at (?:the )?beginning of (?:the )?period$/i,
  endCash,
];

function sumsTo(rows: Row[], totals: number[]) {
  return totals.every((total, j) => {
    let sum = 0;
    for (const row of rows) {
      sum += row.values[j]!;
      if (!Number.isSafeInteger(sum)) return false;
    }
    return sum === total;
  });
}

function hasGap(block: Passage[]) {
  return block.some((p, i) => {
    const prev = block[i - 1]?.item.blockIndex, next = p.item.blockIndex;
    return prev != null && next != null && next !== prev + 1;
  });
}

// A page containing only the reconciliation heading and its units can precede
// the table. No label or amount is carried across a page boundary.
function scaleOnlyPage(prior: Passage[], page: Passage[]) {
  if (!prior.length || prior.length > 5 || !sameDocument(prior[0]!, page[0]!) ||
      Number(prior[0]!.item.locationValue) + 1 !== Number(page[0]!.item.locationValue) ||
      !period.test(page[0]!.text)) return [];
  const title = prior.map(textOf).join(" ");
  if (!tableTitle.test(title) || !scale.test(title) || /[\d%]/.test(title) ||
      title.length > 360 || /\bin (?:thousands|millions|billions)\b.*\bin (?:thousands|millions|billions)\b/i.test(title)) return [];
  return prior.filter(p => tableTitle.test(p.text) || scale.test(p.text));
}

function headers(page: Passage[], start: number, prior: Passage[]) {
  const before = page.slice(Math.max(0, start - 75), start);
  const periodAt = before.findLastIndex(p => period.test(p.text));
  const unit = before.findLast(p => scale.test(p.text));
  const header: Passage[] = unit ? [unit] : [];
  const preface = unit ? [] : scaleOnlyPage(prior, page);
  const lines = periodAt < 0 ? [] : before.slice(periodAt + 1, periodAt + 28);
  if (periodAt >= 0) header.push(before[periodAt]!);
  let count = 0;
  let currencies: string[] = [];
  for (const p of lines) {
    const text = textOf(p);
    if (years.test(text)) count += text.split(/\s+/).length;
    else if (currencyColumns.test(text)) currencies = text.match(currency) ?? [];
    else if (!datePart.test(text)) break;
    header.push(p);
  }
  if (periodAt < 0) {
    const year = before.findLast(p => years.test(p.text) && p.text.includes(" "));
    if (year) { header.push(year); count = year.text.split(/\s+/).length; }
  }
  // Flattened annual statements can print the single inception period
  // below the table. Never infer a single column merely from a single value.
  if (!count && !header.length) {
    const inception = page.filter(p => /^Period from inception \([A-Za-z]+ \d{1,2}, \d{4}\) through [A-Za-z]+ \d{1,2}, \d{4}$/i.test(p.text));
    if (inception.length === 1) {
      header.push(inception[0]!);
      count = 1;
    }
  }
  return { header, preface, count, currencies };
}

function inconsistentUnits(block: Passage[]) {
  const markers = block.map(textOf).join(" ");
  const units = markers.match(/\bin (?:thousands|millions|billions)\b/gi) ?? [];
  const money = (markers.match(currency) ?? []).map(c => c.toUpperCase().replace(/^USD$|^US\$$/, "$")
    .replace(/^GBP$/, "£").replace(/^EUR$/, "€").replace(/^RMB$|^CNY$/, "¥"));
  return new Set(money).size > 1 || new Set(units.map(u => u.toLowerCase())).size > 1;
}

function parseRows(block: Passage[], out: Row[], minColumns: number): Reason | null {
  let prefix: Passage[] = [];
  for (const p of block) {
    const text = textOf(p);
    const { label, values } = parseLine(text);
    if (text.length > 260 || /[%％]|\d[,.]\d|(?:^|\s)[−+‐-](?:\s|$)|\d\s*$|\b(?:n\/a|nil)\b|[—–]|\(\d|\d\)/i.test(label) ||
        years.test(text) || period.test(text) || scale.test(text)) return "uncertain_columns";
    if (!values.length) {
      // Allow a date embedded in a label ("July 19 Incident"), but never
      // interpret an unknown number, a dash or a subtotal as a continuation.
      if (!label || text.match(currency) ||
          prefix.length >= 2 || /^(?:GAAP|non[- ]GAAP)\b/i.test(label) && !/operating$/i.test(label))
        return "uncertain_columns";
      prefix.push(p);
      continue;
    }
    if (values.some(v => !Number.isSafeInteger(v)) || values.length < minColumns || values.length > 8)
      return "uncertain_columns";
    const parts = [...prefix, p];
    const title = [...prefix.map(textOf), label].join(" ").trim();
    // Truncated labels can survive older imports that deduplicated equal
    // text on the same page. Never borrow the nearest department's label.
    if (!title || !/[A-Za-z\u3400-\u9fff]/.test(title) ||
        (!prefix.length && /^(?:matters,? net|compensation liabilities|employer payroll taxes|expenses|awards|plan)$/i.test(title)))
      return "missing_label";
    if (prefix.length && /^(?:(?:GAAP|non[- ]GAAP|net cash)\b|less:|add:)/i.test(label))
      return "missing_label";
    if (prefix.length && label && !/^[a-z]/.test(label) && !/(?:\b(?:and|of|to|the|for|on|at|or|by|including|a|an)|[,(])$/i.test(prefix.at(-1)!.text))
      return "missing_label";
    out.push({ label: title, values, sources: parts.map(quote) });
    prefix = [];
  }
  return prefix.length ? "missing_rows" : null;
}

// All equations use printed signs and the original column order. A cash
// balance uses the financing subtotal once, never the individual buyback
// again. The independently printed movement must also agree in every column.
function checkPage(page: Passage[], prior: Passage[], passed: Reconciliation[], issues: ReconciliationIssue[]) {
  const labels = page.map(p => parseLine(textOf(p)).label);
  const isBridge = page.slice(0, 6).some(p => tableTitle.test(p.text));
  const reject = (kind: Kind, reason: Reason, evidence: Passage[]) => {
    if (issues.length < 16) issues.push({ kind, reason, sources: evidence.map(quote) });
  };

  function validate(kind: Kind, start: number, end: number, closingLabel: RegExp) {
    const block = page.slice(start, end + 1);
    const { header, preface, count, currencies } = headers(page, start, prior);
    const evidence = [...header, ...block, ...preface];
    const fail = (reason: Reason) => reject(kind, reason, evidence);
    if (hasGap(block)) return fail("missing_rows");

    let terms = block;
    if (kind === "financing") terms = block.slice(1);
    if (kind === "endingCash") {
      // Ignore investment and financing sub-ledgers between the subtotals.
      // Continue the FX label only from its own immediate next fragment.
      terms = [];
      let next = 0;
      for (const [i, p] of block.entries()) {
        const label = labels[start + i]!;
        const match = cashLabels.findIndex(re => re.test(label));
        if (match < 0 && (next === 1 || next === 2)) {
          if (period.test(p.text) || scale.test(p.text) || years.test(p.text) || currencyColumns.test(p.text))
            return fail("uncertain_columns");
          continue;
        }
        if (match < 0 && next === 4 && !parseLine(textOf(terms.at(-1)!)).values.length) {
          terms.push(p);
          continue;
        }
        if (match !== next) return fail("missing_rows");
        next++;
        terms.push(p);
      }
      if (next !== cashLabels.length) return fail("missing_rows");
    }
    const rows: Row[] = [];
    const reason = parseRows(terms, rows, count === 1 ? 1 : 2);
    if (reason) return fail(reason);
    const totalRow = rows.pop();
    if (!totalRow || !closingLabel.test(totalRow.label) || rows.length < (kind === "financing" ? 1 : 2)) return fail("missing_rows");
    const totalValues = totalRow.values;
    const columns = totalValues.length;
    // A translated column sometimes shares the final year heading. Its
    // separate, printed currency column determines the width. Do not assign
    // unstated dates or convert between these currencies.
    if (rows.some(r => r.values.length !== columns) ||
        (currencies.length > 0 && currencies.length !== columns) ||
        (count && count !== columns && !(count === columns - 1 && currencies.length === columns &&
          currencies.at(-1) !== currencies.at(-2) && currencies.slice(0, -1).every(c => c === currencies[0]))) ||
        inconsistentUnits([...terms, ...preface, ...header.filter(p => !currencyColumns.test(p.text))]) ||
        (currencies.length && terms.some(p => textOf(p).match(currency)))) return fail("uncertain_columns");
    if (kind === "endingCash") {
      const restricted = /restricted cash/i;
      if (rows.length !== 6 || rows.some((r, j) => !cashLabels[j]!.test(r.label))) return fail("missing_rows");
      if (rows.slice(3).some(r => restricted.test(r.label) !== restricted.test(totalRow.label)))
        return fail("uncertain_columns");
      if (!sumsTo(rows.slice(0, 4), rows[4]!.values)) return fail("unbalanced");
      rows.splice(4, 1);
      rows.unshift(rows.pop()!);
    }
    if (rows.some(r => /^less\s*:/i.test(r.label) && r.values.some(v => v > 0))) return fail("uncertain_columns");
    if (!sumsTo(rows, totalValues)) return fail("unbalanced");
    if (rows.every(r => !r.values.some(Boolean)) && !totalValues.some(Boolean)) return fail("uncertain_columns");
    const sources = [...header, ...(kind === "financing" ? block : terms), ...preface].map(quote);
    passed.push({ kind, columns, terms: rows.map(r => r.values[0]!), total: totalValues[0]!,
      rows, totalValues, totalRefs:totalRow.sources.map(s=>s.ref), header: [...preface, ...header].map(p => p.text), sources });
  }

  for (const [i, label] of labels.entries()) {
    if (passed.length >= 16) break;
    if (endCash.test(label)) {
      const first = labels.slice(Math.max(0, i - 55), i).findLastIndex(s => cashLabels[0]!.test(s));
      if (first < 0) reject("endingCash", "missing_rows", [page[i]!]);
      else validate("endingCash", Math.max(0, i - 55) + first, i, endCash);
      continue;
    }
    const unmarked = isBridge && /^(?:income|loss|profit) from operations$/i.test(label) ? "operating"
      : isBridge && /^research and development expenses$/i.test(label) ? "research"
      : cashLabels[0]!.test(label) && /^capital expenditures$/i.test(labels[i + 1] ?? "") ? "cash" : null;
    const section = sections.find(s => s.start.test(label) || s.kind === unmarked);
    if (!section || (section.kind !== "financing" && !parseLine(textOf(page[i]!)).values.length)) continue;
    let close = -1;
    for (let j = i + 1; j < Math.min(i + 25, page.length); j++) {
      const tail = labels[j]!;
      if (section.end.test(tail)) { close = j; break; }
      if (section.kind === "research" && /^non[- ]GAAP research and development operating$/i.test(tail)
          && /^expenses$/i.test(labels[j + 1] ?? "")) { close = j + 1; break; }
      if (sections.some(s => s.start.test(tail)) || years.test(page[j]!.text) || period.test(page[j]!.text) ||
          /^(?:GAAP|non[- ]GAAP)\b/i.test(tail)) break;
    }
    if (close < 0) {
      reject(section.kind, "missing_rows", [page[i]!]);
      continue;
    }
    validate(section.kind, i, close, section.end);
  }
}

export function auditTables(pool: Passage[], mode: ReviewMode, question: string) {
  const reconciliations: Reconciliation[] = [], reconciliationIssues: ReconciliationIssue[] = [];
  const result = { reconciliations, reconciliationIssues };
  if (mode === "ask" && !/经营|现金|融资|利润|费用|回购|研发|退税|亏损|cash|operating|financing|income|expense|buyback|repurchase|research|GAAP|R&D|refund|\bFCF\b/i.test(question))
    return result;
  let prior: Passage[] = [];
  for (let i = 0; i < pool.length && reconciliations.length < 16;) {
    const first = pool[i]!;
    if (!permitted(first)) { prior = []; i++; continue; }
    const start = i++;
    while (i < pool.length && sameDocument(first, pool[i]!) && permitted(pool[i]!) &&
        pool[i]!.item.locationValue === first.item.locationValue) i++;
    const page = pool.slice(start, i);
    if (page.some(p => /^(?:GAAP |cash(?: |,)|net cash |financing activities|(?:income|loss|profit) from operations|research and development)/i.test(p.text)))
      checkPage(page, prior, reconciliations, reconciliationIssues);
    prior = page;
  }
  return result;
}

export function reconcileTables(pool: Passage[], mode: ReviewMode, question: string) {
  return auditTables(pool, mode, question).reconciliations;
}
