import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { extractAllClaimFields } from "./claim-service.js";
import type { VcDealAnalyticsService } from "./deal-diagnostics-service.js";
import { citationsStand } from "./evidence-service.js";
import { VcImportError } from "./import-service.js";
import { currentRunRates, primaryRoundAmounts, quotedAmounts, quotedFields, transactionClauses, type ArrBasis } from "./transaction-terms.js";
import type { VcEvidenceItem } from "./types.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";

/**
 * One valuation draft per deal, filled from an imported report and/or the deal's own documents.
 * The draft compares raw, full-unit ARR figures, separate from the model’s assumed stage and peer inputs.
 * Three kinds of value stay apart: what a document states (with its citation), what a person confirmed, what is assumed.
 *
 * Two kinds of worth stay apart too. An EV/ARR multiple gives enterprise value; a founder's pre-money is equity value.
 * Pre-round equity value = enterprise value + net cash (cash before this round, less debt). Without that bridge nothing is compared with the ask.
 */
export const DRAFT_FIELDS = ["arr", "multiple", "netCash", "preMoney", "postMoney", "roundSize", "investment"] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];
type AssumableField = DraftField | "fxRate";
/** What a multiple yields: enterprise value (EV/ARR) or pre-money equity value (pre-money/ARR). */
export type MultipleBasis = "ev" | "equity";

export interface DraftCandidate {
  historical?: boolean;
  id: string; field: DraftField;
  /** Full currency units, or a plain multiple. */
  amount: number; currency: string | null; period: string | null;
  /** Multiples only; null when the document does not say. */
  basis?: MultipleBasis | null;
  origin: "report" | "project" | "deal"; nature: "stated" | "assumption";
  /** A public search hit: shown, never used or confirmable. */
  lead: boolean;
  evidenceId: string | null; materialTitle: string; location: string; quote: string;
}
interface HumanValue { amount: number; currency: string | null; basis?: MultipleBasis | null; author: string; at: string; candidateId?: string | null; evidenceId?: string | null; seen?: string[] }
interface DraftState { reports: string[]; project: boolean; confirmed: Partial<Record<DraftField, HumanValue>>; assumed: Partial<Record<AssumableField, HumanValue>> }
type ValueKind = "verified" | "reconciled" | "confirmed" | "assumption" | "stated";
export interface DraftFieldView {
  key: DraftField; candidates: DraftCandidate[]; conflict: boolean;
  confirmed: HumanValue | null;
  /** A figure arrived after the confirmation, so the confirmation no longer counts. */
  confirmationStale: boolean;
  assumed: HumanValue | null;
  /** The value someone adopted quotes a passage that has since been withdrawn, so it is no longer used. */
  withdrawn: boolean;
  effective: { amount: number; currency: string | null; basis?: MultipleBasis | null; kind: ValueKind; author?: string } | null;
}
export interface DraftScenario {
  amount: number; currency: string; period: string | null; citations: Array<{ label: string; evidenceId: string | null }>;
  /** ARR × multiple, in the ARR's currency. What it means depends on the multiple's basis. */
  product: number;
  /** Pre-money equity value; null until the basis, and for EV/ARR the net cash, is known. */
  value: number | null; valueInAskCurrency: number | null; versusAskPct: number | null; askMultiple: number | null; adopted: boolean;
}
interface Approval {
  author: string; at: string; fingerprint: string; multiple: number; multipleKind: ValueKind; basis: MultipleBasis; netCash: { amount: number; currency: string; kind: ValueKind } | null; fxRate: number | null; fxCurrency?: string | null;
  preMoney: { amount: number; currency: string; kind: ValueKind }; arr: { amount: number; currency: string; kind: ValueKind }; scenarios: DraftScenario[];
}

const MULTIPLE_PATTERNS = [
  /(?:估值倍数|(?:EV\s*\/\s*)?ARR\s*(?:估值)?倍数|(?:ARR|valuation|SaaS)\s+multiple)\s*(?:of|is|为|约|取|按|[:：=])?\s*(\d+(?:\.\d+)?)\s*(?:x\b|×|倍)?/gi,
  /(\d+(?:\.\d+)?)\s*(?:x|×|倍)\s*(?:的)?\s*(?:EV\s*\/\s*)?(?:ARR|年经常性收入)/gi,
];
const FIELD_PATTERNS: Record<"preMoney" | "postMoney" | "roundSize" | "investment", RegExp> = {
  preMoney: quotedFields.askingPreMoney,
  postMoney: /(?:投后估值|\bpost[- ]money(?: valuation)?\b)/i,
  roundSize: quotedFields.roundRaiseAmount,
  investment: /(?:本基金(?:拟|计划)?(?:投资|投)(?:金额)?|\b(?:our|fund) (?:cheque|check|investment)\b)/i,
};
// Keep interpretation within the actual financing / multiple sentence, including decimal-point amounts.
const previousRound = /\b(?:last (?:year|round)|(?:previous|prior|preceding) (?:funding |financing )?round|previously|historical)\b|上一?轮|去年|往轮|历史估值/i;
const currentRound = /\b(?:current|this|proposed) (?:round|(?:pre[- ]money|post[- ]money) valuation)\b|本轮|当前/i;
const NET_CASH_PATTERN = /(?:净现金|净负债|\bnet (?:cash|debt)\b)/i;
const EV_WORDS = /\bEV\b|企业价值|enterprise value/i;
const EQUITY_WORDS = /投前(?:估值)?\s*(?:[/÷]\s*ARR|倍数)|股权价值|\bpre[- ]money\s*\/\s*ARR|equity value/i;
const EV_MULTIPLE_ROW = "企业价值倍数 EV/ARR";
const EQUITY_MULTIPLE_ROW = "投前估值倍数 投前/ARR";
const TEMPLATE_FIELDS: Record<string, DraftField> = { ARR: "arr", 估值倍数: "multiple", [EV_MULTIPLE_ROW]: "multiple", [EQUITY_MULTIPLE_ROW]: "multiple", 净现金: "netCash", 投前估值: "preMoney", 投后估值: "postMoney", 整轮募资: "roundSize", 本基金拟投: "investment" };
const TEMPLATE_SHEET = "估值导入";
export const TEMPLATE_HEADERS = ["字段", "数值", "币种", "期间", "性质", "说明"];
const CURRENCIES = new Set(["USD", "CNY", "SGD", "EUR", "GBP"]);
/** The basis a passage names for its multiple. Silent or mixed wording is left for a person to settle. */
const basisIn = (text: string): MultipleBasis | null => {
  const [ev, equity] = [EV_WORDS.test(text), EQUITY_WORDS.test(text)];
  return ev === equity ? null : ev ? "ev" : "equity";
};
const emptyState = (): DraftState => ({ reports: [], project: false, confirmed: {}, assumed: {} });

type CellMeta = { headers?: string[]; row?: number; sheet?: string } | null;
const isTemplate = (item: VcEvidenceItem) => {
  const headers = (item.locatorMetadata as CellMeta)?.headers ?? [];
  return item.locationType === "cell" && TEMPLATE_HEADERS.every((h) => headers.includes(h));
};

/** A row of the fixed template, read by its headers; null when the row carries no usable value. */
function templateRow(item: VcEvidenceItem) {
  const meta = item.locatorMetadata as CellMeta;
  if (!meta?.headers) return null;
  const cells = Object.fromEntries(item.quotedText.split(" | ").map((part) => {
    const at = part.indexOf(": ");
    return [part.slice(0, at).trim(), part.slice(at + 2).trim()];
  }));
  const field = TEMPLATE_FIELDS[cells["字段"] ?? ""];
  const raw = cells["数值"] ?? "";
  // A malformed thousands separator, an accounting negative or pasted
  // percentage cannot be made into a positive ARR by dropping punctuation.
  if (!/^[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(raw)) return null;
  const amount = Number(raw.replace(/,/g, "").replace("−", "-"));
  if (!field || !Number.isFinite(amount) || (amount <= 0 && field !== "netCash")) return null;
  const currency = (cells["币种"] ?? "").toUpperCase();
  return {
    field, amount, currency: field !== "multiple" && CURRENCIES.has(currency) ? currency : null, period: cells["期间"] || null,
    ...(field === "multiple" ? { basis: cells["字段"] === EV_MULTIPLE_ROW ? "ev" as const : cells["字段"] === EQUITY_MULTIPLE_ROW ? "equity" as const : null } : {}),
    nature: /假设/.test(cells["性质"] ?? "") ? "assumption" as const : "stated" as const,
    location: `${meta.sheet}!${String.fromCharCode(65 + meta.headers.indexOf("数值"))}${meta.row}`,
  };
}

/** The one cell in a spreadsheet row that holds this amount; the row itself when that is unclear. */
function cellOf(item: VcEvidenceItem, amount: number): string {
  const meta = item.locatorMetadata as CellMeta;
  if (!meta?.headers || !meta.row) return item.locationValue;
  const scale: Record<string, number> = { 万: 1e4, 百万: 1e6, 千万: 1e7, 亿: 1e8, k: 1e3, m: 1e6, million: 1e6 };
  const columns = item.quotedText.split(" | ").flatMap((part) => {
    const column = meta.headers!.findIndex((h) => h.trim() && part.startsWith(`${h.trim()}: `));
    if (column < 0) return [];
    const holds = [...part.slice(meta.headers![column]!.trim().length + 2).matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(千万|百万|万|亿|million\b|[km]\b)?/gi)]
      .some((m) => Math.abs(Number(m[1]!.replace(/,/g, "")) * (scale[(m[2] ?? "").toLowerCase()] ?? 1) - amount) < 1);
    return holds ? [column] : [];
  });
  return columns.length === 1 && columns[0]! < 26 ? `${meta.sheet}!${String.fromCharCode(65 + columns[0]!)}${meta.row}` : item.locationValue;
}

export function draftCandidates(item: VcEvidenceItem, origin: "report" | "project"): DraftCandidate[] {
  const base = { origin, lead: Boolean(item.publicLead), evidenceId: item.id, materialTitle: item.materialTitle, quote: item.quotedText.replace(/\s+/g, " ").slice(0, 300) };
  if (isTemplate(item)) {
    const row = templateRow(item);
    return row ? [{ ...base, ...row, id: `${item.id}:${row.field}:0` }] : [];
  }
  const location = item.locationType === "page" ? `第 ${item.locationValue} 页` : item.locationType === "cell" ? null : `第 ${item.locationValue} 段`;
  const found: Array<Pick<DraftCandidate, "field" | "amount" | "currency" | "period" | "nature" | "basis" | "historical">> = [];
  for (const f of extractAllClaimFields(item.quotedText)) {
    if (f.metricKey !== "arr" || !f.normalizedValueNumeric) continue;
    found.push({ field: "arr", amount: f.normalizedValueNumeric, currency: /^[A-Z]{3}(?=\/|$)/.exec(f.normalizedUnit ?? "")?.[0] ?? null, period: f.periodLabel === "unspecified" ? null : f.periodLabel, nature: "stated" });
  }
  for (const { clause, scope } of transactionClauses(item.quotedText)) {
    const historical = previousRound.test(clause) && !currentRound.test(clause);
    const nature = scope === "assumption" ? "assumption" as const : "stated" as const;
    if (scope !== "excluded") {
      const prior = scope === "historical" || scope === "completed";
      for (const [field, label] of Object.entries(FIELD_PATTERNS) as Array<[keyof typeof FIELD_PATTERNS, RegExp]>) {
        const amounts = field === "roundSize" && scope === "current" ? primaryRoundAmounts(clause) : quotedAmounts(clause, label);
        for (const q of amounts) found.push({ field, amount: q.amount, currency: q.currency, period: null, nature, ...(prior ? { historical: true } : {}) });
      }
    }
    for (const m of clause.matchAll(new RegExp(NET_CASH_PATTERN.source, "gi"))) {
      const sign = /负债|debt/i.test(m[0]) ? -1 : 1;
      for (const q of quotedAmounts(clause.slice(m.index), new RegExp(`^${NET_CASH_PATTERN.source}`, "i"), { signedBalance: true })) {
        found.push({ field: "netCash", amount: sign * q.amount, currency: q.currency, period: null, nature, ...(historical ? { historical } : {}) });
      }
    }
    for (const pattern of MULTIPLE_PATTERNS) {
      for (const m of clause.matchAll(pattern)) {
        found.push({ field: "multiple", amount: Number(m[1]), currency: null, period: null, basis: basisIn(clause), nature, ...(historical ? { historical } : {}) });
      }
    }
  }
  const seen = new Set<string>();
  return found
    .filter((f) => {
      const key = `${f.field}:${f.amount}:${f.currency}:${f.basis ?? ""}:${f.period ?? ""}:${Boolean(f.historical)}:${f.nature}`;
      if ((f.amount <= 0 && f.field !== "netCash") || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((f, i) => ({ ...base, ...f, location: location ?? cellOf(item, f.amount), id: `${item.id}:${f.field}:${i}` }));
}

const valueKey = (v: { amount: number; currency: string | null; basis?: MultipleBasis | null }) => `${v.amount}:${v.currency ?? "?"}${v.basis ? `:${v.basis}` : ""}`;
/** A draft may hold one named currency pair. Never triangulate or reuse a rate for another pair. */
function convertDraftAmount(amount: number, from: string, to: string, fx: HumanValue | null): number | null {
  if (!CURRENCIES.has(from) || !CURRENCIES.has(to)) return null;
  if (from === to) return amount;
  if (!fx) return null;
  if (from === fx.currency && to === "USD") return amount / fx.amount;
  if (from === "USD" && to === fx.currency) return amount * fx.amount;
  return null;
}

type DraftArrRow = Pick<DraftScenario, "amount" | "currency" | "period" | "citations">;

const rowKey = (v: { amount: number; currency: string | null; period: string | null }) =>
  JSON.stringify([valueKey(v), v.period ?? null]);
const seenKey = (c: DraftCandidate) => c.field === "arr" && c.period ? rowKey(c) : valueKey(c);

export class VcValuationDraftService {
  constructor(private readonly sqlite: Database.Database, private readonly workspace: VcCompanyWorkspaceService, private readonly analytics: VcDealAnalyticsService) {
    this.sqlite.exec("CREATE TABLE IF NOT EXISTS vc_valuation_drafts (deal_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, approval_json TEXT, updated_at INTEGER NOT NULL)");
  }

  get(dealId: string, comp = this.workspace.company(dealId),
      model = this.analytics.getValuation(dealId, comp).input) {
    const { state, approval } = this.read(dealId);
    const evidence = comp.evidence.filter((e) => !e.disabledAt);
    const reports = state.reports.filter((id) => evidence.some((e) => e.materialId === id));
    const candidates = evidence.flatMap((e) => reports.includes(e.materialId) ? draftCandidates(e, "report") : state.project ? draftCandidates(e, "project") : []);
    if (state.project && comp.deal.requestedCheckSize) {
      candidates.push({ id: "deal:investment", field: "investment", amount: comp.deal.requestedCheckSize, currency: model.currency === "RMB" ? "CNY" : model.currency, period: null, origin: "deal", nature: "stated", lead: false, evidenceId: null, materialTitle: "项目设置", location: "拟投金额", quote: "" });
    }
    // Without an exchange rate the model cannot use the ARR, but the draft still shows it in its own currency.
    const basis = model.arrBasis?.kind === "fx_missing" ? { ...model.arrBasis, kind: model.arrBasis.settled ?? "assumption" } : model.arrBasis;
    const fields = DRAFT_FIELDS.map((key) => this.field(key, candidates.filter((c) => c.field === key), state, basis));
    const of = (key: DraftField) => fields.find((f) => f.key === key)!;
    const rate = state.assumed.fxRate;
    // Historical rates with no currency tag cannot be safely reused after a currency change.
    const fx = rate?.currency && CURRENCIES.has(rate.currency) && rate.currency !== "USD" && Number.isFinite(rate.amount) && rate.amount > 0 ? rate : null;
    const [arr, multiple, cash, pre, post, round] = [of("arr"), of("multiple"), of("netCash"), of("preMoney"), of("postMoney"), of("roundSize")];
    const basis_ = multiple.effective?.basis ?? null;
    const selected = arr.effective?.kind === "confirmed" ? arr.confirmed?.candidateId :
      arr.effective?.kind === "assumption" ? arr.assumed?.candidateId : null;
    const picked = selected ? arr.candidates.find(c => c.id === selected) : undefined;
    const candidatesByPeriod = this.arrRows(arr, picked);
    const matching = candidatesByPeriod.filter(r => arr.effective && valueKey(r) === valueKey(arr.effective));
    const ambiguousPeriod = matching.length > 1 && !picked;
    // An unreadable new amount must invalidate a formerly approved quotation;
    // preserve the user's independent, explicitly typed what-if scenarios.
    const unclear = basis?.metric === "arr" && basis.issue && !arr.conflict &&
      (!arr.effective || arr.effective.kind === "stated" || (basis.issue !== "currency" && Boolean(picked)));
    // Preserve candidate rows and citations for inspection, but never price
    // disputed, stale or ambiguous inputs, even as a per-source ask ratio.
    const rows = !arr.effective || !arr.effective.currency || unclear || ambiguousPeriod ? [] :
      picked ? matching.filter(r => r.period === picked.period) : candidatesByPeriod;
    const scenarios = multiple.effective && basis_ ? this.scenarios(rows, arr, multiple.effective, cash.effective, pre.effective, fx) : [];
    // A stated pre-money ask is already equity. Show its direct multiple for each ARR
    // source without inventing a peer multiple, applying a net-cash bridge or resolving a conflict.
    const askRatios = rows.flatMap((row) => {
      const ask = pre.effective;
      if (!ask?.currency || !Number.isFinite(ask.amount) || ask.amount <= 0 || !Number.isFinite(row.amount) || row.amount <= 0) return [];
      const inRow = convertDraftAmount(ask.amount, ask.currency, row.currency, fx);
      return inRow == null ? [] : [{ ...row, ratio: Math.round((inRow / row.amount) * 10) / 10 }];
    });
    const currencies = [...new Set([arr, pre, ...(basis_ === "ev" ? [cash] : [])].flatMap((f) => f.effective?.currency ?? []))];
    const crossCurrency = currencies.length > 1;

    const missing: string[] = [];
    if (basis?.issue === "run_rate" && !arr.effective) missing.push("ARR 与同月 MRR 年化值口径待核实，请核对原文");
    else if (arr.conflict && !arr.effective) missing.push("ARR 有冲突：先到「尽调」对账，再回来复算");
    else if (unclear) missing.push("ARR 金额、期间或币种待核实");
    else if (!arr.effective) missing.push("缺 ARR");
    if (arr.effective && !arr.effective.currency) missing.push("ARR 没写币种，请人工确认");
    if (arr.effective?.kind === "stated") missing.push("ARR 还没有人确认");
    if (multiple.conflict && !multiple.effective) missing.push("材料里的估值倍数不一致，请选一个");
    else if (!multiple.effective) missing.push("缺估值倍数：请填假设，系统不猜");
    else if (multiple.effective.kind === "stated") missing.push("估值倍数还没有人确认");
    if (multiple.effective && !basis_) missing.push("没说明估值倍数是 EV/ARR（算出企业价值）还是投前/ARR（算出投前估值），请选口径");
    if (basis_ === "ev") {
      if (cash.conflict && !cash.effective) missing.push("净现金不一致，请选一个");
      else if (!cash.effective) missing.push("缺净现金：EV/ARR 算出的是企业价值，要加上净现金才能和投前估值比较");
      else if (cash.effective.kind === "stated") missing.push("净现金还没有人确认");
      if (cash.effective && !cash.effective.currency) missing.push("净现金没写币种，请人工确认");
    }
    if (pre.effective && !pre.effective.currency) missing.push("投前未注明币种，请人工确认");
    if (pre.conflict && !pre.effective) missing.push("投前估值不一致，请选一个");
    else if (!pre.effective) missing.push("缺投前估值");
    else if (pre.effective.kind === "stated") missing.push("投前估值还没有人确认");
    if (crossCurrency && (currencies.length > 2 || !currencies.includes("USD") || currencies.some((c) => !CURRENCIES.has(c)))) missing.push(`一次只支持一种外币与美元互换，当前有 ${currencies.join("、")}`);
    else if (crossCurrency && (!fx || !currencies.includes(fx.currency!))) missing.push(`缺汇率：${[["ARR", arr], ["投前", pre], ...(basis_ === "ev" ? [["净现金", cash]] : [])].flatMap(([name, f]) => { const c = (f as DraftFieldView).effective?.currency; return c ? [`${name as string}是 ${c}`] : []; }).join("，")}，请填假设`);
    if (ambiguousPeriod || (arr.effective && arr.effective.kind !== "stated" && scenarios.length && !scenarios.some(s => s.adopted))) {
      missing.push("多个期间的 ARR 金额相同，请选择对应期间的原文");
    }
    const warnings: string[] = [];
    if (rate && !fx) warnings.push("旧汇率未注明币种，已停用，请重新填写。");
    if (pre.effective && post.effective && round.effective && new Set([pre, post, round].map((f) => f.effective!.currency)).size === 1) {
      const gap = post.effective.amount - pre.effective.amount - round.effective.amount;
      if (Math.abs(gap) > post.effective.amount * 0.01) warnings.push("投前 + 整轮募资 ≠ 投后，请核对是否漏了其他投资人或口径不同");
    }

    const fingerprint = JSON.stringify([model.currency, arr.effective, multiple.effective, basis_ === "ev" ? cash.effective : null, pre.effective, crossCurrency ? fx : null, scenarios, [arr, multiple, pre, ...(basis_ === "ev" ? [cash] : [])].map((f) => [f.confirmed?.evidenceId, f.assumed?.evidenceId])]);
    return {
      dealId, reports: reports.map((id) => ({ id, title: evidence.find((e) => e.materialId === id)!.materialTitle })), project: state.project,
      fields, fxRate: fx, scenarios, askRatios, missing, warnings, modelCurrency: model.currency, metricCurrency: model.arrBasis?.originalCurrency,
      ready: missing.length === 0 && scenarios.some((s) => s.adopted && s.versusAskPct != null),
      approval: approval ? { ...approval, stale: missing.length > 0 || approval.fingerprint !== fingerprint || approval.scenarios.some((s) => s.citations.some((c) => !this.stands(c.evidenceId))) } : null,
      fingerprint,
    };
  }

  /** Add an imported report, or switch on the deal's own documents. Nothing is confirmed by doing so. */
  addSource(dealId: string, input: { materialId?: unknown; project?: unknown }, actor: string) {
    this.workspace.company(dealId);
    const { state } = this.read(dealId);
    if (input.project === true) state.project = true;
    else {
      const id = typeof input.materialId === "string" ? input.materialId : "";
      const material = this.sqlite.prepare("SELECT material_type type,processing_status status FROM deal_materials WHERE id=? AND deal_id=? AND deleted_at IS NULL").get(id, dealId) as { type: string; status: string } | undefined;
      if (!material) throw new VcImportError("vc_material_not_found", 404);
      const items = this.workspace.company(dealId).evidence.filter((e) => e.materialId === id && !e.disabledAt);
      if (material.status !== "ready" || !items.length) throw new VcImportError("vc_draft_report_unreadable", 422);
      const spreadsheet = items.some((e) => e.locationType === "cell");
      if (!spreadsheet && !items.some((e) => e.locationType === "page")) throw new VcImportError("vc_draft_report_type", 422);
      if (spreadsheet && !items.some(isTemplate)) throw new VcImportError("vc_draft_template_required", 422);
      if (!state.reports.includes(id)) state.reports.push(id);
    }
    this.write(dealId, state, actor, "valuation_draft.source_added", input);
    return this.get(dealId);
  }

  setField(dealId: string, key: string, input: { action?: unknown; amount?: unknown; currency?: unknown; basis?: unknown; candidateId?: unknown; author?: unknown }) {
    const { state } = this.read(dealId);
    const author = typeof input.author === "string" ? input.author.trim().slice(0, 200) : "";
    if (!author) throw new VcImportError("vc_draft_author_required", 422);
    if (key !== "fxRate" && !DRAFT_FIELDS.includes(key as DraftField)) throw new VcImportError("vc_draft_field_invalid", 422);
    const field = key as AssumableField;
    const draft = this.get(dealId);
    const view = draft.fields.find((f) => f.key === field) ?? null;
    if (input.action === "clear") {
      delete state.assumed[field];
      if (field !== "fxRate") delete state.confirmed[field];
    } else {
      // A contested ARR is settled once, in DD; the draft reads that record.
      if (field === "arr" && view!.conflict) throw new VcImportError("vc_draft_arr_settled_in_dd", 409);
      const picked = input.candidateId ? view?.candidates.find((c) => c.id === input.candidateId) : undefined;
      if (input.candidateId && (!picked || picked.lead || picked.historical)) throw new VcImportError("vc_draft_candidate_invalid", 422);
      const amount = picked?.amount ?? (typeof input.amount === "number" ? input.amount : NaN);
      const unitless = field === "multiple";
      let currency = unitless ? null : picked?.currency ?? (typeof input.currency === "string" ? input.currency.toUpperCase() : null);
      if (field === "fxRate" && !currency) {
        // Before currency-tagged rates the client supplied only the amount. Infer a unique pair at write time only.
        const model = this.analytics.getValuation(dealId).input;
        const legs = new Set([model.arrBasis?.originalCurrency, model.currency, ...draft.fields.map((f) => f.effective?.currency)]
          .filter((c): c is string => Boolean(c && c !== "USD")).map((c) => c === "RMB" ? "CNY" : c));
        if (!legs.size) {
          // Cash and burn may be parsed directly from tables rather than stored as claims.
          const sources = this.workspace.company(dealId).evidence.filter((e) => !e.disabledAt && !e.publicLead);
          for (const { quotedText } of sources) {
            if (/人民币|CNY|RMB|[¥￥]/i.test(quotedText)) legs.add("CNY");
            if (/英镑|GBP|£/i.test(quotedText)) legs.add("GBP");
            if (/欧元|EUR|€/i.test(quotedText)) legs.add("EUR");
            if (/新加坡元|新元|SGD/i.test(quotedText)) legs.add("SGD");
          }
        }
        currency = legs.size === 1 ? [...legs][0]! : null;
      }
      if (!Number.isFinite(amount) || (amount <= 0 && field !== "netCash") || Math.abs(amount) > 1e13 || (field === "multiple" && amount > 1000) || (field === "fxRate" && (amount < 0.05 || amount > 500 || currency === "USD")) || (!unitless && !CURRENCIES.has(currency ?? ""))) throw new VcImportError("vc_draft_value_invalid", 422);
      // What the document says about its own multiple wins over the picker.
      const basis = field === "multiple" ? { basis: picked?.basis ?? (input.basis === "ev" || input.basis === "equity" ? input.basis : null) } : {};
      const value: HumanValue = { amount, currency, ...basis, author, at: new Date().toISOString(), evidenceId: picked?.evidenceId ?? null, candidateId: picked?.id ?? null };
      // Choosing a figure a document itself calls an assumption does not turn it into a fact.
      const assume = input.action === "assume" || (input.action === "confirm" && picked?.nature === "assumption");
      if (assume) {
        state.assumed[field] = value;
        if (field !== "fxRate") delete state.confirmed[field];
      } else if (input.action === "confirm" && field !== "fxRate") {
        state.confirmed[field] = { ...value, candidateId: picked?.id ?? null, seen: view!.candidates.filter(c => !c.lead && !c.historical).map(seenKey) };
        delete state.assumed[field];
      } else throw new VcImportError("vc_draft_field_invalid", 422);
    }
    this.write(dealId, state, author, `valuation_draft.${String(input.action)}`, { field, amount: input.amount, basis: input.basis, candidateId: input.candidateId });
    return this.get(dealId);
  }

  /** Carry the draft into the IC view. It is marked stale as soon as any figure it used changes. */
  approve(dealId: string, input: { author?: unknown }) {
    const author = typeof input.author === "string" ? input.author.trim().slice(0, 200) : "";
    if (!author) throw new VcImportError("vc_draft_author_required", 422);
    const view = this.get(dealId);
    if (!view.ready) throw new VcImportError("vc_draft_not_ready", 409);
    const of = (key: DraftField) => view.fields.find((f) => f.key === key)!.effective!;
    const approval: Approval = {
      author, at: new Date().toISOString(), fingerprint: view.fingerprint, multiple: of("multiple").amount, multipleKind: of("multiple").kind, basis: of("multiple").basis!, netCash: of("multiple").basis === "ev" ? of("netCash") as Approval["netCash"] : null, fxRate: view.fxRate?.amount ?? null, fxCurrency: view.fxRate?.currency ?? null,
      preMoney: of("preMoney") as Approval["preMoney"], arr: of("arr") as Approval["arr"], scenarios: view.scenarios,
    };
    this.write(dealId, this.read(dealId).state, author, "valuation_draft.approved", { arr: approval.arr, multiple: approval.multiple }, approval);
    return this.get(dealId);
  }

  private field(key: DraftField, all: DraftCandidate[], state: DraftState, basis: ArrBasis | undefined): DraftFieldView {
    // The same multiple quoted once with its basis and once without is one figure, not two.
    const usable = all.filter((c) => !c.lead && !c.historical && !(key === "multiple" && !c.basis && all.some((o) => !o.lead && !o.historical && o.basis && o.amount === c.amount)));
    // Figures for different years are a history, not a disagreement.
    // An illustrative term stays selectable as an assumption. It must not set the
    // default price, create a conflict with a real quote, or count as a new disclosure.
    const isTerm = key in FIELD_PATTERNS;
    const current = key === "arr" ? currentRunRates(usable) : isTerm ? usable.filter(c => c.nature === "stated") : usable;
    const eligible = new Set(current);
    const candidates = key === "arr" ? all.map(c => c.lead || eligible.has(c) ? c : { ...c, historical: true }) : all;
    const confirmed = state.confirmed[key] ?? null;
    const assumed = state.assumed[key] ?? null;
    const settled = key === "arr" && basis?.metric === "arr" && (basis.kind === "verified" || basis.kind === "reconciled") && basis.originalAmount
      ? { amount: basis.originalAmount, currency: basis.originalCurrency ?? null, kind: basis.kind, ...(basis.author ? { author: basis.author } : {}) } : null;
    // Already-saved selections must not resurrect an older quote which is now correctly identified as historical.
    const scoped = (value: HumanValue | null, allowAssumption = false) => {
      if (!value?.evidenceId) return true;
      const represents = (c: DraftCandidate) => c.evidenceId === value.evidenceId && c.amount === value.amount;
      // Recheck older saved choices when a passage has been reclassified. A manual
      // amount with no citation is still the analyst's independent decision.
      if (isTerm) return (allowAssumption ? usable : current).some(c =>
        represents(c) && (!c.currency || c.currency === value.currency));
      return !candidates.some(c => c.historical && represents(c)) || current.some(represents);
    };
    const confirmedStands = this.stands(confirmed?.evidenceId) && scoped(confirmed);
    const assumedStands = this.stands(assumed?.evidenceId) && scoped(assumed, true);
    const withdrawn = Boolean((confirmed && !confirmedStands) || (assumed && !assumedStands));
    const conflict = new Set(current.map(valueKey)).size > 1
      || (key === "arr" && basis?.kind === "unverified_conflict" && (!basis.metric || basis.metric === "arr"));
    const confirmationStale = Boolean(confirmed && current.some((c) => !(confirmed.seen ?? []).includes(seenKey(c))));
    const only = conflict ? undefined : current[0];
    const contestedArr = key === "arr" && conflict;
    const effective: DraftFieldView["effective"] = settled
      ?? (confirmed && confirmedStands && !confirmationStale && !contestedArr ? { amount: confirmed.amount, currency: confirmed.currency, ...(key === "multiple" ? { basis: confirmed.basis ?? null } : {}), kind: "confirmed", author: confirmed.author } : null)
      ?? (assumed && assumedStands && !contestedArr ? { amount: assumed.amount, currency: assumed.currency, ...(key === "multiple" ? { basis: assumed.basis ?? null } : {}), kind: "assumption", author: assumed.author } : null)
      ?? (only ? { amount: only.amount, currency: only.currency, ...(key === "multiple" ? { basis: only.basis ?? null } : {}), kind: "stated" } : null);
    return { key, candidates, conflict, confirmed, confirmationStale, assumed, withdrawn, effective };
  }

  /** Typed-in values cite nothing and always stand. */
  private stands(evidenceId: string | null | undefined): boolean { return !evidenceId || citationsStand(this.sqlite, [evidenceId]); }

  private arrRows(arr: DraftFieldView, picked?: DraftCandidate): DraftArrRow[] {
    const rows = new Map<string, DraftArrRow>();
    for (const c of arr.candidates) {
      const currency = c.currency ?? (picked === c ? arr.effective?.currency : null);
      if (c.lead || c.historical || !currency) continue;
      const key = rowKey({ ...c, currency });
      const row = rows.get(key) ?? { amount: c.amount, currency, period: c.period, citations: [] };
      row.citations.push({ label: `${c.materialTitle} · ${c.location}`, evidenceId: c.evidenceId });
      rows.set(key, row);
    }
    const chosen = arr.effective;
    const result = [...rows.values()];
    if (chosen?.currency && !result.some(row => valueKey(row) === valueKey(chosen))) {
      result.push({ amount: chosen.amount, currency: chosen.currency, period: null, citations: [] });
    }
    return result;
  }

  /** The same multiple applied to every ARR figure on file, so the change in value comes from the ARR alone. */
  private scenarios(rows: DraftArrRow[], arr: DraftFieldView, { amount: multiple, basis = null }: NonNullable<DraftFieldView["effective"]>, cash: DraftFieldView["effective"], pre: DraftFieldView["effective"], fx: HumanValue | null): DraftScenario[] {
    const convert = (amount: number, from: string, to: string) => convertDraftAmount(amount, from, to, fx);
    const chosen = arr.effective;
    const picked = chosen?.kind === "confirmed" ? arr.confirmed?.evidenceId : chosen?.kind === "assumption" ? arr.assumed?.evidenceId : null;
    const matches = rows.filter(r => chosen && chosen.kind !== "stated" && valueKey(chosen) === valueKey(r));
    const adopted = matches.length === 1 ? matches[0] : matches.find(r => Boolean(picked) && r.citations.some(c => c.evidenceId === picked));
    return rows.map((row) => {
      // Draft amounts are full units. Rounding to hundredths of a million before the bridge loses thousands.
      const product = row.amount * multiple;
      const bridge = basis === "equity" ? 0 : basis === "ev" && cash?.currency ? convert(cash.amount, cash.currency, row.currency) : null;
      const value = bridge == null ? null : Math.round(product + bridge);
      const inAsk = value != null && pre?.currency ? convert(value, row.currency, pre.currency) : null;
      const askInRow = pre?.currency && bridge != null ? convert(pre.amount, pre.currency, row.currency) : null;
      return {
        ...row, product, value, valueInAskCurrency: inAsk == null ? null : Math.round(inAsk),
        versusAskPct: inAsk == null || !pre ? null : Math.round((inAsk / pre.amount - 1) * 1000) / 10,
        // On the same basis as the multiple in use, so the two can be read side by side.
        askMultiple: askInRow == null ? null : Math.round(((askInRow - bridge!) / row.amount) * 10) / 10,
        adopted: row === adopted,
      };
    });
  }

  private read(dealId: string): { state: DraftState; approval: Approval | null } {
    const row = this.sqlite.prepare("SELECT state_json,approval_json FROM vc_valuation_drafts WHERE deal_id=?").get(dealId) as { state_json: string; approval_json: string | null } | undefined;
    return {
      state: { ...emptyState(), ...(row ? JSON.parse(row.state_json) as DraftState : {}) },
      approval: row?.approval_json ? JSON.parse(row.approval_json) as Approval : null,
    };
  }

  private write(dealId: string, state: DraftState, actor: string, action: string, value: unknown, approval?: Approval): void {
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO vc_valuation_drafts(deal_id,state_json,approval_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(deal_id) DO UPDATE SET state_json=excluded.state_json,approval_json=COALESCE(excluded.approval_json,approval_json),updated_at=excluded.updated_at")
        .run(dealId, JSON.stringify(state), approval ? JSON.stringify(approval) : null, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), dealId, actor, action, "valuation_draft", dealId, JSON.stringify(value), now, now, now);
    })();
  }
}

/** The fixed import template: full units, one value per row, no formulas needed. */
export async function valuationTemplate(): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(TEMPLATE_SHEET);
  sheet.addRow(TEMPLATE_HEADERS);
  sheet.addRow(["ARR", null, "CNY", "2025", "报告数值", "填完整金额，例如 9600000，不要写 960 万"]);
  sheet.addRow([EV_MULTIPLE_ROW, null, null, null, "假设", "只填数字，例如 7.5。算出的是企业价值。两种倍数只填一种"]);
  sheet.addRow([EQUITY_MULTIPLE_ROW, null, null, null, "假设", "只填数字。算出的直接是投前估值"]);
  sheet.addRow(["净现金", null, "CNY", null, "报告数值", "本轮到账前的现金减去有息负债（含未转股的可转债），可以是负数。用 EV/ARR 时必填"]);
  for (const label of ["投前估值", "投后估值", "整轮募资", "本基金拟投"]) sheet.addRow([label, null, "USD", null, "报告数值", "没有就留空"]);
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((column, i) => { column.width = i === 5 ? 60 : i === 0 ? 24 : 16; });
  return Buffer.from(await book.xlsx.writeBuffer());
}
