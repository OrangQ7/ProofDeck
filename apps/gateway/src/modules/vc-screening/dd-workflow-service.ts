/**
 * Persistence and orchestration for the DD workflow: DRL tracking, risk register, term-sheet asks,
 * revenue quality inputs and the IC plan. Logic lives in dd-workflow-engine.ts.
 */
import { randomUUID } from "node:crypto";
import { activeEvidence } from "../../../../shared/memo-source.js";
import { decisionChecks } from "./decision-checks.js";
import { rawConflictValue } from "../../../../shared/conflict-values.js";

import type Database from "better-sqlite3";

import type { VcDealAnalyticsService } from "./deal-diagnostics-service.js";
import { CLAIM_STANDS } from "./claim-service.js";
import { citationsStand, independentEvidence, PUBLIC_LEAD_SOURCE_KIND } from "./evidence-service.js";
import {
  DD_LINES,
  DRL_STATUSES,
  DRL_STATUSES_NEEDING_MATERIAL,
  DRL_TEMPLATE,
  EARLY_SAAS_ONLY_DRL_KEYS,
  PROTECTIONS,
  RISK_CATEGORIES,
  REVENUE_CURRENCIES,
  TERM_ASK_STATUSES,
  analyzeRevenueQuality,
  assessRisk,
  currentRequests,
  supportedRequests,
  emptyIcPlan,
  emptyRevenueQualityInput,
  founderRequestText,
  gapRequests,
  icReadiness,
  impactFromExposure,
  protectionChecklist,
  rateRisk,
  riskGate,
  type DdLine,
  type DdPriority,
  type DrlSource,
  type DrlStatus,
  type DrlTemplateItem,
  type IcPlan,
  type Mitigation,
  type MitigationType,
  type RevenueQualityInput,
  type RiskCategory,
  type RiskLevel,
  type TermAskStatus,
  type TermKey,
} from "./dd-workflow-engine.js";
import { VcImportError } from "./import-service.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";

export interface DrlItemDto {
  id: string;
  itemKey: string;
  line: DdLine;
  priority: DdPriority;
  titleZh: string;
  titleEn: string;
  purposeZh: string;
  purposeEn: string;
  unblocks: string[];
  source: DrlSource;
  status: DrlStatus;
  materialId: string | null;
  materialTitle: string | null;
  note: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export interface TermAskDto { id: string; termKey: TermKey; description: string; status: TermAskStatus; updatedAt: string }

interface RiskReviewDto {
  /** propose = anyone flags a false positive (no effect on the gate); exclude = the designated reviewer confirms it. */
  action: "propose" | "exclude" | "reopen";
  evidenceIds: string[];
  reviewer: string;
  reason: string;
  conflictId: string;
  reviewedAt: string;
}

export interface RiskDto {
  id: string;
  sourceKey: string | null;
  category: RiskCategory;
  title: string;
  observation: string;
  evidenceIds: string[];
  likelihood: RiskLevel;
  impact: RiskLevel;
  exposureAmount: number | null;
  /** Impact derived from exposure ÷ cheque; overrides the entered impact when available. */
  impactFromExposure: boolean;
  residualLikelihood: RiskLevel | null;
  residualImpact: RiskLevel | null;
  owner: string | null;
  mitigations: Array<Mitigation & { effective: boolean; reasonZh: string; reasonEn: string }>;
  inherentRating: ReturnType<typeof rateRisk>;
  residualRating: ReturnType<typeof rateRisk>;
  mitigated: boolean;
  residualIgnored: boolean;
  falsePositiveEligible: boolean;
  excludedFromGate: boolean;
  reviewHistory: RiskReviewDto[];
  updatedAt: string;
}

type Row = Record<string, unknown>;
type ConflictReviewSource = { id: string; metric_key: string | null; period_label: string | null; status: string; updated_at: number };
type RiskReviewRow = {
  risk_id: string; action: RiskReviewDto["action"]; reviewer: string; reason: string;
  conflict_id: string; conflict_updated_at: number; reviewed_at: number; evidence_json: string | null;
};
/** The person explicitly authorised to confirm risk exclusions for a deal. Separate from risk owners and DRL assignees. */
export interface RiskReviewerDto { reviewer: string; assignedBy: string; reason: string; assignedAt: string }
const sourceConflictId = (source: unknown) => typeof source === "string"
  ? /^(?:sanity:sanity-impossible-conflict-|conflict:)(.+)$/.exec(source)?.[1] : undefined;
const level = (v: unknown): RiskLevel | null => (v === 1 || v === 2 || v === 3 ? v : null);
const parse = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== "string" || !v) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
};
const TERM_KEYS: TermKey[] = [...PROTECTIONS.map((p) => p.key), "earn_out", "condition_precedent", "escrow_indemnity", "founder_vesting", "key_person", "other"];

type ConflictState = { status: string };
const AUTO_CLOSED_NOTE = "auto: 对应的数据冲突已关闭";

export const JUDGMENT_STATUSES = ["unverified", "in_progress", "verified"] as const;
export const IC_IMPACTS = ["no_change", "proceed_with_conditions", "defer_ic"] as const;
export const PRICE_IMPACTS = ["no_change", "revisit_price"] as const;
type JudgmentStatus = (typeof JUDGMENT_STATUSES)[number];
type JudgmentIcImpact = (typeof IC_IMPACTS)[number];
type JudgmentPriceImpact = (typeof PRICE_IMPACTS)[number];
interface JudgmentSource { claimId: string; value: string | null; quote: string; materialTitle: string | null; location: string | null; evidenceId: string | null }
export interface JudgmentNoteDto {
  id: string; subjectKey: string; status: JudgmentStatus; finding: string; verifiedValue: string | null; evidenceIds: string[];
  icImpact: JudgmentIcImpact; priceImpact: JudgmentPriceImpact; nextStep: string | null; drlItemId: string | null;
  sources: JudgmentSource[]; author: string; createdAt: string;
  /** False while every cited passage comes from the company itself: such a figure is reconciled, not independently verified. */
  independent: boolean;
  /** Every passage it cites has since been disabled or rewritten, so its figure no longer stands. */
  evidenceWithdrawn: boolean;
}
interface JudgmentSubjectDto {
  key: string; metricKey: string | null; periodLabel: string | null; open: boolean; sources: JudgmentSource[];
  latest: JudgmentNoteDto | null; history: JudgmentNoteDto[];
  /** Evidence from the document attached to this subject's request, once received; citable in a new record. */
  receivedEvidence: Array<{ evidenceId: string; materialTitle: string; location: string; quote: string }>;
}

export class VcDdWorkflowService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly workspace: VcCompanyWorkspaceService,
    private readonly analytics: VcDealAnalyticsService,
  ) {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS vc_dd_requests (
        id TEXT PRIMARY KEY, deal_id TEXT NOT NULL, item_key TEXT NOT NULL, line TEXT NOT NULL, priority TEXT NOT NULL,
        title_zh TEXT NOT NULL, title_en TEXT NOT NULL, purpose_zh TEXT NOT NULL, purpose_en TEXT NOT NULL, unblocks_json TEXT NOT NULL,
        source TEXT NOT NULL, status TEXT NOT NULL, material_id TEXT, note TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT,
        UNIQUE(deal_id, item_key)
      );
      CREATE TABLE IF NOT EXISTS vc_dd_term_asks (
        id TEXT PRIMARY KEY, deal_id TEXT NOT NULL, term_key TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT
      );
      CREATE TABLE IF NOT EXISTS vc_dd_risks (
        id TEXT PRIMARY KEY, deal_id TEXT NOT NULL, source_key TEXT, category TEXT NOT NULL, title TEXT NOT NULL, observation TEXT NOT NULL,
        evidence_json TEXT NOT NULL, likelihood INTEGER NOT NULL, impact INTEGER NOT NULL, exposure_amount REAL,
        residual_likelihood INTEGER, residual_impact INTEGER, owner TEXT, mitigations_json TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT,
        UNIQUE(deal_id, source_key)
      );
      CREATE TABLE IF NOT EXISTS vc_dd_deal_inputs (
        deal_id TEXT PRIMARY KEY, revenue_quality_json TEXT, ic_plan_json TEXT, updated_at INTEGER NOT NULL, updated_by TEXT
      );
      CREATE TABLE IF NOT EXISTS vc_dd_risk_reviews (
        seq INTEGER PRIMARY KEY, risk_id TEXT NOT NULL REFERENCES vc_dd_risks(id), action TEXT NOT NULL,
        reviewer TEXT NOT NULL, reason TEXT NOT NULL, conflict_id TEXT NOT NULL,
        conflict_updated_at INTEGER NOT NULL, reviewed_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS vc_dd_risk_reviews_risk_idx ON vc_dd_risk_reviews(risk_id,seq);
      CREATE TABLE IF NOT EXISTS vc_judgment_notes (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, deal_id TEXT NOT NULL, subject_key TEXT NOT NULL, status TEXT NOT NULL,
        finding TEXT NOT NULL, verified_value TEXT, evidence_json TEXT NOT NULL, ic_impact TEXT NOT NULL, price_impact TEXT NOT NULL,
        next_step TEXT, drl_item_id TEXT, sources_json TEXT NOT NULL, author TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS vc_judgment_notes_deal_idx ON vc_judgment_notes(deal_id,subject_key,seq);
      CREATE TABLE IF NOT EXISTS vc_dd_risk_reviewers (
        deal_id TEXT PRIMARY KEY, reviewer TEXT NOT NULL, assigned_by TEXT NOT NULL, reason TEXT NOT NULL, assigned_at INTEGER NOT NULL
      );
    `);
    const reviewColumns = this.sqlite.prepare("PRAGMA table_info(vc_dd_risk_reviews)").all() as Array<{ name: string }>;
    if (!reviewColumns.some((c) => c.name === "evidence_json")) this.sqlite.exec("ALTER TABLE vc_dd_risk_reviews ADD COLUMN evidence_json TEXT");
  }

  // ---------------------------------------------------------------- DRL

  private insertRequest(dealId: string, item: DrlTemplateItem, source: DrlSource, actor: string | null): void {
    const now = Date.now();
    this.sqlite
      .prepare(`INSERT OR IGNORE INTO vc_dd_requests (id,deal_id,item_key,line,priority,title_zh,title_en,purpose_zh,purpose_en,unblocks_json,source,status,created_at,updated_at,updated_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'not_requested',?,?,?)`)
      .run(randomUUID(), dealId, item.itemKey, item.line, item.priority, item.titleZh, item.titleEn, item.purposeZh, item.purposeEn, JSON.stringify(item.unblocks), source, now, now, actor);
  }

  /**
   * What generating the checklist would do, computed without writing: template, scoring-gap and conflict requests
   * not tracked yet, plus unsent conflict requests whose conflict has closed (or reopened).
   */
  private planRequestSync(dealId: string, comp=this.workspace.company(dealId),
    live = supportedRequests(comp.conflicts,new Map(activeEvidence(comp).map(e=>[e.id,e])))) {
    const run = comp.runs[0];
    const tracked = new Set((this.sqlite.prepare("SELECT item_key FROM vc_dd_requests WHERE deal_id=?").all(dealId) as Array<{ item_key: string }>).map((r) => r.item_key));
    const add: Array<{ item: DrlTemplateItem; source: DrlSource }> = [];
    const seen = new Set<string>();
    const push = (item: DrlTemplateItem, source: DrlSource) => { if (!tracked.has(item.itemKey) && !seen.has(item.itemKey)) { seen.add(item.itemKey); add.push({ item, source }); } };
    const stage = String(comp.deal.stage ?? "").trim();
    const round = `${comp.deal.roundName ?? ""} ${stage}`;
    const isTemplateStage = /^(?:pre-seed|seed|series a)$/i.test(stage);
    const laterStage = /series\s*[b-h]\b|(?<![a-z])[b-h]\s*\+?\s*轮|pre-?ipo|\bipo\b|growth|上市|战略融资/i.test(round);
    const hardware = /硬件|机器人|芯片|半导体|设备|制造|智驾|无人机|储能|智能影像|影像|相机|robot|hardware|chip|semiconductor|device|drone|manufactur|camera|imaging/i.test(comp.deal.sector ?? "");
    const outOfEarlyScope = !isTemplateStage || laterStage || hardware;
    for (const item of DRL_TEMPLATE) {
      if (outOfEarlyScope && EARLY_SAAS_ONLY_DRL_KEYS.has(item.itemKey)) continue;
      push(item, "template");
    }
    if (!outOfEarlyScope) {
      for (const item of gapRequests(run?.criteria ?? [])) push(item, "gap");
    }
    for (const item of live.values()) push(item, "conflict");
    const close: string[] = [];
    const reopen: string[] = [];
    for (const [id, state] of this.conflictStates(dealId)) {
      const row = this.sqlite.prepare("SELECT id,status,note,material_id FROM vc_dd_requests WHERE deal_id=? AND item_key=?").get(dealId, `conflict:${id}`) as { id: string; status: string; note: string | null; material_id: string | null } | undefined;
      if (!row) continue;
      if (state.status !== "open" && row.status === "not_requested" && row.note === null && row.material_id === null) close.push(row.id);
      if (state.status === "open" && row.status === "not_applicable" && row.note === AUTO_CLOSED_NOTE) reopen.push(row.id);
    }
    return { add, close, reopen };
  }

  /**
   * Explicit, audited "generate the checklist": adds untracked template / gap / conflict requests and applies the
   * conflict cascade (an unsent request closes with its conflict, and comes back if the conflict reopens).
   * Never removes tracked requests or touches ones already sent or acted on. Viewing a deal never calls this.
   */
  syncRequests(dealId: string, actor: string): { added: number; bySource: Record<string, number>; closed: number; reopened: number } {
    const plan = this.planRequestSync(dealId);
    const bySource: Record<string, number> = {};
    const now = Date.now();
    this.sqlite.transaction(() => {
      for (const { item, source } of plan.add) { this.insertRequest(dealId, item, source, actor); bySource[source] = (bySource[source] ?? 0) + 1; }
      for (const id of plan.close) this.sqlite.prepare("UPDATE vc_dd_requests SET status='not_applicable',note=?,updated_at=?,updated_by=? WHERE id=? AND status='not_requested'").run(AUTO_CLOSED_NOTE, now, actor, id);
      for (const id of plan.reopen) this.sqlite.prepare("UPDATE vc_dd_requests SET status='not_requested',note=NULL,updated_at=?,updated_by=? WHERE id=? AND status='not_applicable' AND note=?").run(now, actor, id, AUTO_CLOSED_NOTE);
      if (plan.add.length || plan.close.length || plan.reopen.length) {
        this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .run(randomUUID(), dealId, actor, "dd.requests_generated", "deal", dealId, JSON.stringify({ added: plan.add.length, bySource, closed: plan.close, reopened: plan.reopen }), now, now, now);
      }
    })();
    return { added: plan.add.length, bySource, closed: plan.close.length, reopened: plan.reopen.length };
  }

  /** Called inside the extractor upgrade, never on a read. Only untouched generated
   * requests may follow the new figures. Sent snapshots, reviews and risk decisions
   * stay in the audit history, even when the underlying conflict disappears. */
  reconcileUpgradedRequests(dealId: string, actor: string) {
    const pending = this.sqlite.prepare(`
      SELECT r.id,c.id AS conflict_id,c.status
      FROM vc_dd_requests r JOIN claim_conflicts c ON c.deal_id=r.deal_id AND r.item_key='conflict:'||c.id
      WHERE r.deal_id=? AND r.source='conflict' AND r.status='not_requested'
        AND r.note IS NULL AND r.material_id IS NULL AND c.resolved_by IS NULL
        AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.deal_id=r.deal_id AND a.entity_id=r.id AND a.action='dd.request_updated')
        AND (c.status='open' OR (c.status='dismissed' AND EXISTS (
          SELECT 1 FROM claim_conflict_members m JOIN claims cl ON cl.id=m.claim_id
          WHERE m.conflict_id=c.id AND cl.deal_id=r.deal_id AND cl.disabled_reason='superseded_by_extractor_upgrade'
        )))`).all(dealId) as Array<{id:string; conflict_id:string; status:string}>;
    if (!pending.length) return;
    const comp=this.workspace.company(dealId);
    const current=supportedRequests(comp.conflicts,new Map(activeEvidence(comp).map(e=>[e.id,e])));
    const closed: string[] = [], refreshed: string[] = [];
    const now = Date.now();
    for (const row of pending) {
      if (row.status === "dismissed") {
        this.sqlite.prepare("UPDATE vc_dd_requests SET status='not_applicable',note=?,updated_at=?,updated_by=? WHERE id=?")
          .run(AUTO_CLOSED_NOTE, now, actor, row.id);
        closed.push(row.id);
        continue;
      }
      const item = current.get("conflict:"+row.conflict_id);
      if (!item) continue;
      const result = this.sqlite.prepare(`UPDATE vc_dd_requests SET title_zh=?,title_en=?,updated_at=?,updated_by=?
        WHERE id=? AND (title_zh<>? OR title_en<>?)`).run(item.titleZh, item.titleEn, now, actor, row.id, item.titleZh, item.titleEn);
      if (result.changes) refreshed.push(row.id);
    }
    if (closed.length || refreshed.length) {
      this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), dealId, actor, "dd.requests_reconciled", "deal", dealId, JSON.stringify({closed, refreshed}), now, now, now);
    }
  }

  private conflictStates(dealId: string): Map<string, ConflictState> {
    const rows = this.sqlite.prepare("SELECT id,status FROM claim_conflicts WHERE deal_id=?").all(dealId) as Array<{ id: string; status: string }>;
    return new Map(rows.map((r) => [r.id, { status: r.status }]));
  }

  /** Receipt is not verification. Only the current version can support a new check. */
  private requestDocuments(dealId: string) {
    const rows = this.sqlite.prepare(`SELECT dm.id, dm.title, sv.id versionId, sv.created_at versionAt,
        dm.processing_status='ready' AND dm.ai_processing_allowed=1 AND dm.storage_allowed=1 AND EXISTS (
          SELECT 1 FROM evidence_items ei WHERE ei.source_version_id=sv.id AND ei.disabled_at IS NULL
            AND length(trim(ei.quoted_text))>0 AND (dm.source_kind<>? OR ei.evidence_type='verified_fact')
        ) usable
      FROM deal_materials dm LEFT JOIN source_versions sv ON sv.deal_material_id=dm.id AND sv.version=dm.current_version
      WHERE dm.deal_id=? AND dm.deleted_at IS NULL ORDER BY dm.created_at`).all(PUBLIC_LEAD_SOURCE_KIND, dealId) as
      Array<{ id: string; title: string; versionId: string | null; versionAt: number | null; usable: number }>;
    return new Map(rows.map((doc) => [doc.id, doc] as const));
  }

  /** The workspace also retains historical citations. Do not present these as new support for an analyst decision. */
  private reviewEvidence(dealId: string, evidence = this.workspace.company(dealId).evidence, documents = this.requestDocuments(dealId)) {
    return evidence.filter((e) => {
      const doc = documents.get(e.materialId);
      return !e.disabledAt && !e.publicLead && doc?.usable && doc.versionId === e.sourceVersionId;
    });
  }

  /** The distinct figures a conflict currently asks an analyst to reconcile, independent of duplicate citations. */
  private liveConflictNumbers(dealId: string) {
    const rows = this.sqlite.prepare(
      "SELECT cc.id,cc.updated_at,c.normalized_value_numeric,c.normalized_unit FROM claim_conflicts cc " +
      "JOIN claim_conflict_members m ON m.conflict_id=cc.id JOIN claims c ON c.id=m.claim_id " +
      "WHERE cc.deal_id=? AND cc.status='open' AND c.normalized_value_numeric IS NOT NULL AND " + CLAIM_STANDS
    ).all(dealId) as Array<{ id: string; updated_at: number; normalized_value_numeric: number; normalized_unit: string | null }>;
    const conflicts = new Map<string, { updatedAt: number; numbers: Set<string> }>();
    for (const row of rows) {
      const key = "conflict:" + row.id;
      const match = conflicts.get(key) ?? { updatedAt: row.updated_at, numbers: new Set<string>() };
      match.numbers.add(rawConflictValue({ normalizedValueNumeric: row.normalized_value_numeric, normalizedUnit: row.normalized_unit }));
      conflicts.set(key, match);
    }
    return conflicts;
  }

  private listRequests(dealId: string, documents = this.requestDocuments(dealId), stored = false): DrlItemDto[] {
    const rows = this.sqlite
      .prepare(`SELECT r.*,
          CASE WHEN r.status='verified' THEN (
            SELECT a.after_value FROM audit_events a
            WHERE a.deal_id=r.deal_id AND a.entity_id=r.id AND a.action='dd.request_updated' AND a.occurred_at=r.updated_at
            ORDER BY a.rowid DESC LIMIT 1
          ) END verified_audit
        FROM vc_dd_requests r WHERE r.deal_id=? ORDER BY CASE r.priority WHEN 'P0' THEN 0 ELSE 1 END, r.created_at, r.item_key`)
      .all(dealId) as Row[];
    const conflicts = !stored && rows.some(r => r.status === "verified" && String(r.item_key).startsWith("conflict:"))
      ? this.liveConflictNumbers(dealId) : null;
    return rows.map((r) => {
      const doc = documents.get(String(r.material_id));
      let status = r.status as DrlStatus;
      // A read must never rewrite legacy rows. Ignore unsupported verification in counts, mitigations and IC alike.
      // Older audit records don't name the revision; they cannot attest to a version uploaded after the check.
      if (!stored && status === "verified") {
        const audit = parse<{ sourceVersionId?: string | null; conflictNumbers?: string[] } | null>(r.verified_audit, null);
        const stillCurrent = audit?.sourceVersionId != null ? doc?.versionId === audit.sourceVersionId
          : doc?.versionAt != null && doc.versionAt <= Number(r.updated_at);
        const live = conflicts?.get(String(r.item_key));
        const checked = audit?.conflictNumbers == null ? null : new Set(audit.conflictNumbers);
        const newConflictValue = live && (checked
          ? [...live.numbers].some(n => !checked.has(n))
          : live.updatedAt > Number(r.updated_at));
        if (!doc?.usable || !stillCurrent || newConflictValue) status = doc ? "received" : "requested";
      }
      return {
        id: String(r.id), itemKey: String(r.item_key), line: r.line as DdLine, priority: r.priority as DdPriority,
        titleZh: String(r.title_zh), titleEn: String(r.title_en), purposeZh: String(r.purpose_zh), purposeEn: String(r.purpose_en),
        unblocks: parse<string[]>(r.unblocks_json, []), source: r.source as DrlSource, status,
        materialId: doc?.id ?? null, materialTitle: doc?.title ?? null,
        note: r.note == null ? null : String(r.note), updatedAt: new Date(Number(r.updated_at)).toISOString(), updatedBy: r.updated_by == null ? null : String(r.updated_by),
      };
    });
  }

  private dealOfRow(table: "vc_dd_requests" | "vc_dd_risks" | "vc_dd_term_asks", id: string): string {
    const row = this.sqlite.prepare(`SELECT deal_id FROM ${table} WHERE id=?`).get(id) as { deal_id: string } | undefined;
    if (!row) throw new VcImportError("vc_dd_item_not_found", 404);
    return row.deal_id;
  }

  /**
   * Adds a request unless one already covers it: a request raised from a conflict reuses that conflict's request,
   * and a manual request with the same title (ignoring case and spacing) returns the existing one.
   */
  addRequest(dealId: string, input: { line: DdLine; priority?: DdPriority; title: string; purpose?: string; conflictId?: string; reviewKey?: string }, actor: string): DrlItemDto & { existing: boolean } {
    const comp = this.workspace.company(dealId);
    if (input.reviewKey != null) {
      // Accept a pointer, never client-supplied copy or evidence from another deal.
      const check = decisionChecks(this.reviewEvidence(dealId,activeEvidence(comp))).find(c=>c.itemKey===input.reviewKey);
      if (!check || input.conflictId) throw new VcImportError("vc_dd_review_stale",409);
      const existing = this.listRequests(dealId).find(r=>r.itemKey===check.itemKey);
      if (existing) return { ...existing, existing:true };
      this.insertRequest(dealId, { itemKey:check.itemKey, line:check.line, priority:"P0",
        titleZh:check.askZh, titleEn:check.askEn, purposeZh:check.whyZh, purposeEn:check.whyEn, unblocks:[] }, "manual", actor);
      return { ...this.listRequests(dealId).find(r=>r.itemKey===check.itemKey)!, existing:false };
    }
    if (!DD_LINES.includes(input.line) || !input.title?.trim() || input.title.length > 500) throw new VcImportError("vc_dd_request_invalid", 422);
    const current = supportedRequests(comp.conflicts,new Map(activeEvidence(comp).map(e=>[e.id,e])));
    const requests = currentRequests(this.listRequests(dealId), current);
    if (input.conflictId) {
      const found = requests.find((r) => r.itemKey === `conflict:${input.conflictId}`);
      if (found) return { ...found, existing: true };
      const item = current.get("conflict:"+input.conflictId);
      if (!item) throw new VcImportError("vc_dd_request_invalid", 422);
      this.insertRequest(dealId, item, "conflict", actor);
      return { ...this.listRequests(dealId).find((r) => r.itemKey === item.itemKey)!, existing: false };
    }
    const norm = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
    const same = requests.find((r) => norm(r.titleZh) === norm(input.title) || norm(r.titleEn) === norm(input.title));
    if (same) return { ...same, existing: true };
    const key = `manual:${randomUUID()}`;
    const purpose = input.purpose?.trim() ?? "";
    this.insertRequest(dealId, { itemKey: key, line: input.line, priority: input.priority === "P1" ? "P1" : "P0", titleZh: input.title.trim(), titleEn: input.title.trim(), purposeZh: purpose, purposeEn: purpose, unblocks: [] }, "manual", actor);
    return { ...this.listRequests(dealId).find((r) => r.itemKey === key)!, existing: false };
  }

  updateRequest(itemId: string, patch: { status?: DrlStatus; materialId?: string | null; note?: string | null }, actor: string): DrlItemDto {
    const dealId = this.dealOfRow("vc_dd_requests", itemId);
    const documents = this.requestDocuments(dealId);
    const visible = (row: DrlItemDto) => {
      if (row.source !== "conflict") return row;
      const comp = this.workspace.company(dealId);
      return currentRequests([row], supportedRequests(comp.conflicts,new Map(activeEvidence(comp).map(e=>[e.id,e]))))[0]!;
    };
    const current = this.listRequests(dealId, documents).find((r) => r.id === itemId)!;
    if (current.itemKey.startsWith("review:") && !decisionChecks(this.reviewEvidence(
      dealId,activeEvidence(this.workspace.company(dealId)),documents
    )).some(c=>c.itemKey===current.itemKey)) throw new VcImportError("vc_dd_review_stale",409);
    const materialId = patch.materialId === undefined ? current.materialId : patch.materialId;
    const document = materialId ? documents.get(materialId) : undefined;
    if (materialId && !document) throw new VcImportError("vc_dd_material_not_in_deal", 422);
    // Changing an attachment is not an analyst's verification of its replacement.
    const relinked = current.status === "verified" && materialId !== current.materialId;
    const status = patch.status ?? (relinked ? "received" : current.status);
    if (!DRL_STATUSES.includes(status)) throw new VcImportError("vc_dd_status_invalid", 422);
    // Evidence-bound: received / verified / discrepancy must point at an actual document in this deal's data room.
    if (DRL_STATUSES_NEEDING_MATERIAL.includes(status) && !materialId) throw new VcImportError("vc_dd_status_needs_material", 422);
    if (status === "verified" && !document?.usable) throw new VcImportError("vc_dd_material_not_verifiable", 422);
    const note = patch.note === undefined ? current.note : patch.note?.slice(0, 2000) ?? null;
    // Compare the stored state as well: re-checking a new revision or withdrawing evidence must leave an audit entry.
    const saved = this.sqlite.prepare("SELECT status FROM vc_dd_requests WHERE id=?").get(itemId) as { status: DrlStatus };
    if (status === current.status && status === saved.status && materialId === current.materialId && note === current.note) return visible(current);
    const now = Date.now();
    const conflictNumbers = status === "verified" && current.itemKey.startsWith("conflict:")
      ? [...(this.liveConflictNumbers(dealId).get(current.itemKey)?.numbers ?? [])] : undefined;
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE vc_dd_requests SET status=?,material_id=?,note=?,updated_at=?,updated_by=? WHERE id=?").run(status, materialId, note, now, actor, itemId);
      // Who marked a request received / verified, and against which document, stays traceable.
      this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), dealId, actor, "dd.request_updated", "dd_request", itemId, JSON.stringify({ status: saved.status, materialId: current.materialId, note: current.note }), JSON.stringify({ status, materialId, note, sourceVersionId: document?.versionId, conflictNumbers }), now, now, now);
    })();
    return visible(this.listRequests(dealId).find((r) => r.id === itemId)!);
  }

  founderRequest(dealId: string, locale: "zh" | "en"): string {
    // Export current, supportable asks only. Keep the sent snapshot on the timeline for audit.
    const comp = this.workspace.company(dealId);
    const sources = activeEvidence(comp);
    const live = supportedRequests(comp.conflicts,new Map(sources.map(e=>[e.id,e])));
    const available = new Set(decisionChecks(this.reviewEvidence(dealId,sources)).map(c=>c.itemKey));
    const open = this.listRequests(dealId).flatMap((r) => {
      if (r.itemKey.startsWith("review:") && !available.has(r.itemKey)) return [];
      if (r.status !== "not_requested" && r.status !== "requested" && r.status !== "discrepancy") return [];
      const current = r.itemKey.startsWith("conflict:") ? live.get(r.itemKey) : r;
      if (!current) return [];
      const title = locale === "zh" ? current.titleZh : current.titleEn;
      const prefix = r.status !== "discrepancy" ? "" : locale === "zh" ? "请补充说明或提供修订资料：" : "Follow-up on the response: ";
      return [{ line: current.line, title: prefix + title }];
    });
    return founderRequestText(open, locale);
  }

  // ---------------------------------------------------------------- Term asks

  private listTermAsks(dealId: string): TermAskDto[] {
    return (this.sqlite.prepare("SELECT * FROM vc_dd_term_asks WHERE deal_id=? ORDER BY created_at").all(dealId) as Row[]).map((r) => ({
      id: String(r.id), termKey: r.term_key as TermKey, description: String(r.description), status: r.status as TermAskStatus, updatedAt: new Date(Number(r.updated_at)).toISOString(),
    }));
  }

  addTermAsk(dealId: string, input: { termKey: TermKey; description: string }, actor: string): TermAskDto {
    this.workspace.company(dealId);
    if (!TERM_KEYS.includes(input.termKey) || !input.description?.trim() || input.description.length > 1000) throw new VcImportError("vc_dd_term_invalid", 422);
    const id = randomUUID();
    const now = Date.now();
    this.sqlite.prepare("INSERT INTO vc_dd_term_asks (id,deal_id,term_key,description,status,created_at,updated_at,updated_by) VALUES (?,?,?,?,'proposed',?,?,?)").run(id, dealId, input.termKey, input.description.trim(), now, now, actor);
    return this.listTermAsks(dealId).find((t) => t.id === id)!;
  }

  updateTermAsk(askId: string, status: TermAskStatus, actor: string): TermAskDto {
    const dealId = this.dealOfRow("vc_dd_term_asks", askId);
    if (!TERM_ASK_STATUSES.includes(status)) throw new VcImportError("vc_dd_status_invalid", 422);
    this.sqlite.prepare("UPDATE vc_dd_term_asks SET status=?,updated_at=?,updated_by=? WHERE id=?").run(status, Date.now(), actor, askId);
    return this.listTermAsks(dealId).find((t) => t.id === askId)!;
  }

  // ---------------------------------------------------------------- Risks

  private conflictSources(dealId: string): ConflictReviewSource[] {
    return this.sqlite.prepare("SELECT id,metric_key,period_label,status,updated_at FROM claim_conflicts WHERE deal_id=?")
      .all(dealId) as ConflictReviewSource[];
  }

  private eligibleConflict(sources: ConflictReviewSource[], sourceKey: unknown): ConflictReviewSource | undefined {
    const id = sourceConflictId(sourceKey);
    const source = sources.find((item) => item.id === id && item.status === "dismissed");
    if (!source || sources.some((item) => item.status === "open" && item.metric_key === source.metric_key
      && (item.period_label === source.period_label || item.period_label === "unspecified" || source.period_label === "unspecified"))) return undefined;
    return source;
  }

  private exclusionSupported(dealId: string, review: RiskReviewRow): boolean {
    const ids = parse<string[]>(review.evidence_json, []);
    if (!ids.length || !citationsStand(this.sqlite, ids)) return false;
    // Re-labelling a passage can preserve its wording. Its material must
    // still be permitted for this deal before the exclusion can lift a gate.
    const permitted = this.sqlite.prepare(`SELECT 1 FROM evidence_items ei
      JOIN source_versions sv ON sv.id=ei.source_version_id
      JOIN deal_materials dm ON dm.id=sv.deal_material_id AND dm.current_version=sv.version
      WHERE ei.id=? AND dm.deal_id=? AND dm.ai_processing_allowed=1 AND dm.storage_allowed=1`);
    return ids.every(id => !!permitted.get(id,dealId));
  }

  private listRisks(dealId: string, requests: DrlItemDto[], asks: TermAskDto[], checkSize: number | null): RiskDto[] {
    const drlStatus = new Map(requests.map((r) => [r.id, r.status] as const));
    const termStatus = new Map(asks.map((t) => [t.id, t.status] as const));
    const sources = this.conflictSources(dealId);
    const reviewsByRisk = new Map<string, RiskReviewRow[]>();
    const reviews = this.sqlite.prepare(`SELECT a.* FROM vc_dd_risk_reviews a
      JOIN vc_dd_risks r ON r.id=a.risk_id WHERE r.deal_id=? ORDER BY a.seq DESC`).all(dealId) as RiskReviewRow[];
    for (const review of reviews) {
      const group = reviewsByRisk.get(review.risk_id);
      if (group) group.push(review);
      else reviewsByRisk.set(review.risk_id, [review]);
    }
    return (this.sqlite.prepare("SELECT * FROM vc_dd_risks WHERE deal_id=? ORDER BY created_at").all(dealId) as Row[]).map((r) => {
      const history = reviewsByRisk.get(String(r.id)) ?? [];
      const source = this.eligibleConflict(sources, r.source_key);
      // Proposals are recorded but never decide; only the latest exclude/reopen does.
      const latest = history.find((review) => review.action !== "propose");
      const exposureAmount = r.exposure_amount == null ? null : Number(r.exposure_amount);
      const derived = impactFromExposure(exposureAmount, checkSize);
      const likelihood = level(r.likelihood) ?? 2;
      const impact = derived ?? level(r.impact) ?? 2;
      const mitigations = parse<Mitigation[]>(r.mitigations_json, []);
      const a = assessRisk({ id: String(r.id), likelihood, impact, residualLikelihood: level(r.residual_likelihood), residualImpact: level(r.residual_impact), mitigations }, drlStatus, termStatus);
      return {
        id: String(r.id), sourceKey: r.source_key == null ? null : String(r.source_key), category: r.category as RiskCategory,
        title: String(r.title), observation: String(r.observation), evidenceIds: parse<string[]>(r.evidence_json, []),
        likelihood, impact, exposureAmount, impactFromExposure: derived != null,
        residualLikelihood: level(r.residual_likelihood), residualImpact: level(r.residual_impact), owner: r.owner == null ? null : String(r.owner),
        mitigations: mitigations.map((m) => ({ ...m, ...a.mitigations.find((x) => x.mitigationId === m.id)! })),
        inherentRating: a.inherentRating, residualRating: a.residualRating, mitigated: a.mitigated, residualIgnored: a.residualIgnored,
        falsePositiveEligible: Boolean(source),
        excludedFromGate: Boolean(source && latest?.action === "exclude"
          && latest.conflict_id === source.id && latest.conflict_updated_at === source.updated_at && this.exclusionSupported(dealId,latest)),
        reviewHistory: history.map((review) => ({ action: review.action, reviewer: review.reviewer, evidenceIds: parse<string[]>(review.evidence_json, []),
          reason: review.reason, conflictId: review.conflict_id, reviewedAt: new Date(review.reviewed_at).toISOString() })),
        updatedAt: new Date(Number(r.updated_at)).toISOString(),
      };
    });
  }

  /**
   * A passage was withdrawn or reworded. A request marked verified goes back to "received" when the conclusion drawn from it lapsed,
   * or nothing in its document is in use any more. Stored, so that recording a new view cannot quietly reopen the gate: someone has to verify again.
   */
  evidenceChanged(evidenceId: string, actor: string): void {
    const deal = this.sqlite.prepare("SELECT dm.deal_id id FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE ei.id=?").get(evidenceId) as { id: string } | undefined;
    if (!deal) return;
    const materialOf = this.sqlite.prepare("SELECT sv.deal_material_id id FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id WHERE ei.id=?");
    const latest = new Map(this.judgmentNotes(deal.id).map((n) => [n.subjectKey, n] as const));
    const lapsed = new Set([...latest.values()].filter((n) => n.evidenceWithdrawn)
      .flatMap((n) => [n.drlItemId, ...n.evidenceIds.map((id) => (materialOf.get(id) as { id: string } | undefined)?.id)]));
    const documents = this.requestDocuments(deal.id);
    for (const r of this.listRequests(deal.id, documents, true)) {
      if (r.status !== "verified" || !r.materialId || !(lapsed.has(r.id) || lapsed.has(r.materialId) || !documents.get(r.materialId)?.usable)) continue;
      this.updateRequest(r.id, { status: "received" }, actor);
    }
  }

  private insertRisk(dealId: string, input: { sourceKey: string | null; category: RiskCategory; title: string; observation: string; evidenceIds: string[]; likelihood: RiskLevel; impact: RiskLevel; exposureAmount?: number | null }, actor: string): boolean {
    const now = Date.now();
    const result = this.sqlite
      .prepare(`INSERT OR IGNORE INTO vc_dd_risks (id,deal_id,source_key,category,title,observation,evidence_json,likelihood,impact,exposure_amount,mitigations_json,created_at,updated_at,updated_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,'[]',?,?,?)`)
      .run(randomUUID(), dealId, input.sourceKey, input.category, input.title.slice(0, 300), input.observation.slice(0, 2000), JSON.stringify(input.evidenceIds), input.likelihood, input.impact, input.exposureAmount ?? null, now, now, actor);
    return result.changes > 0;
  }

  addRisk(dealId: string, input: { category: RiskCategory; title: string; observation?: string; likelihood: RiskLevel; impact: RiskLevel; exposureAmount?: number | null; evidenceIds?: string[] }, actor: string): void {
    const comp = this.workspace.company(dealId);
    if (!RISK_CATEGORIES.includes(input.category) || !input.title?.trim() || !level(input.likelihood) || !level(input.impact)) throw new VcImportError("vc_dd_risk_invalid", 422);
    const allowed = new Set(comp.evidence.map((e) => e.id));
    const evidenceIds = (input.evidenceIds ?? []).filter((id) => allowed.has(id));
    this.insertRisk(dealId, { sourceKey: null, category: input.category, title: input.title.trim(), observation: input.observation?.trim() ?? "", evidenceIds, likelihood: input.likelihood, impact: input.impact, exposureAmount: input.exposureAmount ?? null }, actor);
  }

  /**
   * Turns diagnostics, revenue-quality findings, red flags and open conflicts into risk entries with suggested
   * levels. Idempotent: each source is imported once and later edits by the analyst are kept.
   */
  importRisks(dealId: string, actor: string): { imported: number } {
    const comp = this.workspace.company(dealId);
    const diag = this.analytics.getDiagnostics(dealId);
    const revenue = this.revenueQuality(dealId).output;
    let imported = 0;
    const add = (sourceKey: string, category: RiskCategory, title: string, observation: string, evidenceIds: string[], likelihood: RiskLevel, impact: RiskLevel) => {
      if (this.insertRisk(dealId, { sourceKey, category, title, observation, evidenceIds, likelihood, impact }, actor)) imported++;
    };
    this.sqlite.transaction(() => {
      for (const f of diag.termSheetFlags) add(`term:${f.code}`, "legal", f.titleZh, f.explanationZh, [f.evidence.evidenceId], 3, f.severity === "critical" ? 3 : 2);
      // Evidence cited by each conflicting claim, so conflict-based risks point at both sides.
      const conflictEvidence = new Map<string, string[]>(comp.conflicts.map((c) => [c.id, [...new Set(c.members.flatMap((m) => m.evidence.map((e) => e.id)))]]));
      const conflictsCoveredBySanity = new Set<string>();
      for (const s of diag.sanityChecks) {
        if (s.tier === "improbable") continue;
        const conflictId = s.id.startsWith("sanity-impossible-conflict-") ? s.id.slice("sanity-impossible-conflict-".length) : null;
        if (conflictId) conflictsCoveredBySanity.add(conflictId);
        const category: RiskCategory = s.category === "team" ? "hr" : s.category.startsWith("financial") ? "financial" : "commercial";
        const evidenceIds = s.evidence ? [s.evidence.evidenceId] : conflictId ? conflictEvidence.get(conflictId) ?? [] : [];
        add(`sanity:${s.id}`, category, s.titleZh, s.detailZh, evidenceIds, s.tier === "impossible" || s.tier === "reconcile" ? 3 : 2, 3);
      }
      if (diag.cashValley.status === "underfunded" || diag.cashValley.status === "tight") {
        // The model's time bands describe a scenario at unchanged burn, not the cost or timing of this deal's actual milestones.
        const short = diag.cashValley.status === "underfunded";
        add("cash-valley", "financial", short ? "融资后跑道低于 12 个月参考线" : "融资后跑道低于 18 个月参考线",
          diag.cashValley.summaryZh + "仅按筛查参考线提示，请核对里程碑所需时间、现金和到账节奏。",
          diag.cashValley.evidence.map((e) => e.evidenceId), 2, 3);
      }
      // A disclosed sales mix is a request for verification, not an analyst's
      // estimate of the likelihood and impact of losing those customers.
      for (const f of diag.privateCleanupFlags) {
        if (f.code === "customer_concentration") continue;
        add(`cleanup:${f.code}`, "financial", f.titleZh, f.detailZh, f.evidence ? [f.evidence.evidenceId] : [], 2, f.severity === "critical" ? 3 : 2);
      }
      for (const f of revenue.findings) {
        if (f.severity === "info") continue;
        add(`revenue:${f.code}:${f.titleEn}`, "financial", f.titleZh, f.detailZh, [], f.severity === "critical" ? 3 : 2, f.severity === "critical" ? 3 : 2);
      }
      for (const c of comp.conflicts) {
        if (conflictsCoveredBySanity.has(c.id)) continue;
        add(`conflict:${c.id}`, "financial", `数据冲突：${c.summary}`, c.summary, conflictEvidence.get(c.id) ?? [], 2, 2);
      }
      const run = comp.runs[0];
      for (const flag of new Set(run?.modules.flatMap((m) => m.risks) ?? [])) {
        // The run's copy of a conflict duplicates the live one registered above and would contradict a later verification.
        if (!flag.startsWith("Unresolved conflict:")) add(`redflag:${flag}`, "commercial", flag, flag, [], 2, 3);
      }
    })();
    return { imported };
  }

  updateRisk(riskId: string, patch: { title?: string; observation?: string; category?: RiskCategory; likelihood?: RiskLevel; impact?: RiskLevel; residualLikelihood?: RiskLevel | null; residualImpact?: RiskLevel | null; exposureAmount?: number | null; owner?: string | null }, actor: string): void {
    this.dealOfRow("vc_dd_risks", riskId);
    const sets: string[] = [];
    const values: unknown[] = [];
    const put = (col: string, v: unknown) => { sets.push(`${col}=?`); values.push(v); };
    if (patch.title !== undefined) { if (!patch.title.trim()) throw new VcImportError("vc_dd_risk_invalid", 422); put("title", patch.title.trim().slice(0, 300)); }
    if (patch.observation !== undefined) put("observation", patch.observation.slice(0, 2000));
    if (patch.category !== undefined) { if (!RISK_CATEGORIES.includes(patch.category)) throw new VcImportError("vc_dd_risk_invalid", 422); put("category", patch.category); }
    for (const [key, col] of [["likelihood", "likelihood"], ["impact", "impact"]] as const) {
      if (patch[key] !== undefined) { if (!level(patch[key])) throw new VcImportError("vc_dd_risk_invalid", 422); put(col, patch[key]); }
    }
    for (const [key, col] of [["residualLikelihood", "residual_likelihood"], ["residualImpact", "residual_impact"]] as const) {
      if (patch[key] !== undefined) { if (patch[key] !== null && !level(patch[key])) throw new VcImportError("vc_dd_risk_invalid", 422); put(col, patch[key]); }
    }
    if (patch.exposureAmount !== undefined) { if (patch.exposureAmount !== null && (!Number.isFinite(patch.exposureAmount) || patch.exposureAmount < 0)) throw new VcImportError("vc_dd_risk_invalid", 422); put("exposure_amount", patch.exposureAmount); }
    if (patch.owner !== undefined) put("owner", patch.owner?.trim().slice(0, 200) || null);
    if (sets.length === 0) return;
    put("updated_at", Date.now());
    put("updated_by", actor);
    this.sqlite.prepare(`UPDATE vc_dd_risks SET ${sets.join(",")} WHERE id=?`).run(...values, riskId);
  }

  deleteRisk(riskId: string): void {
    this.dealOfRow("vc_dd_risks", riskId);
    if (this.sqlite.prepare("SELECT 1 FROM vc_dd_risk_reviews WHERE risk_id=? LIMIT 1").get(riskId)) {
      throw new VcImportError("vc_dd_risk_has_review_history", 409);
    }
    this.sqlite.prepare("DELETE FROM vc_dd_risks WHERE id=?").run(riskId);
  }

  riskReviewer(dealId: string): RiskReviewerDto | null {
    const row = this.sqlite.prepare("SELECT * FROM vc_dd_risk_reviewers WHERE deal_id=?").get(dealId) as { reviewer: string; assigned_by: string; reason: string; assigned_at: number } | undefined;
    return row ? { reviewer: row.reviewer, assignedBy: row.assigned_by, reason: row.reason, assignedAt: new Date(row.assigned_at).toISOString() } : null;
  }

  /**
   * Names the one person who may confirm risk exclusions on this deal. Audited. There is no login yet (local-only),
   * so names are self-declared: this closes the "no owner, anyone can exclude" default, it is not authentication.
   */
  assignRiskReviewer(dealId: string, input: { reviewer?: unknown; assignedBy?: unknown; reason?: unknown }): RiskReviewerDto {
    const reviewer = typeof input.reviewer === "string" ? input.reviewer.trim() : "";
    const assignedBy = typeof input.assignedBy === "string" ? input.assignedBy.trim() : "";
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!reviewer || reviewer.length > 200 || !assignedBy || assignedBy.length > 200 || !reason || reason.length > 1000) throw new VcImportError("vc_dd_risk_reviewer_invalid", 422);
    this.workspace.company(dealId);
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare(`INSERT INTO vc_dd_risk_reviewers (deal_id,reviewer,assigned_by,reason,assigned_at) VALUES (?,?,?,?,?)
        ON CONFLICT(deal_id) DO UPDATE SET reviewer=excluded.reviewer,assigned_by=excluded.assigned_by,reason=excluded.reason,assigned_at=excluded.assigned_at`).run(dealId, reviewer, assignedBy, reason, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), dealId, assignedBy, "dd.risk_reviewer_assigned", "deal", dealId, JSON.stringify({ reviewer, reason }), now, now, now);
    })();
    return this.riskReviewer(dealId)!;
  }

  /** Sources of an open conflict, as the analyst saw them when recording a judgment. */
  private judgmentSources(conflict: { members: Array<{ id: string; claimText: string; normalizedValueNumeric: number | null; normalizedUnit: string | null; evidence: Array<{ id: string; quotedText: string; materialTitle: string; locationType: string; locationValue: string }> }> }): JudgmentSource[] {
    return conflict.members.map((m) => {
      const ev = m.evidence[0];
      return {
        claimId: m.id,
        value: m.normalizedValueNumeric == null ? null : rawConflictValue(m).replace(/ count$/, ""),
        quote: (ev?.quotedText ?? m.claimText).replace(/\s+/g, " ").slice(0, 400),
        materialTitle: ev?.materialTitle ?? null,
        location: ev ? `${ev.locationType}:${ev.locationValue}` : null,
        evidenceId: ev?.id ?? null,
      };
    });
  }

  /**
   * Record what changed (or did not change) the team's judgment on a conflicted figure. Append-only.
   * Deliberately inert: it never picks a figure, edits claims, closes conflicts or touches the risk gate.
   */
  recordJudgment(dealId: string, input: { subjectKey?: unknown; status?: unknown; finding?: unknown; verifiedValue?: unknown; evidenceIds?: unknown; icImpact?: unknown; priceImpact?: unknown; nextStep?: unknown; drlItemId?: unknown; author?: unknown }): JudgmentNoteDto {
    const text = (v: unknown, max: number) => (typeof v === "string" && v.trim().length <= max ? v.trim() : null);
    const subjectKey = text(input.subjectKey, 200) ?? "";
    const author = text(input.author, 200) ?? "";
    const finding = text(input.finding, 2000) ?? "";
    const verifiedValue = text(input.verifiedValue, 200) || null;
    const nextStep = text(input.nextStep, 1000) || null;
    const drlItemId = text(input.drlItemId, 100) || null;
    const evidenceIds = Array.isArray(input.evidenceIds) ? [...new Set(input.evidenceIds.filter((id): id is string => typeof id === "string" && id.length > 0))] : [];
    const { status, icImpact, priceImpact } = input;
    if (!JUDGMENT_STATUSES.includes(status as JudgmentStatus) || !IC_IMPACTS.includes(icImpact as JudgmentIcImpact)
      || !PRICE_IMPACTS.includes(priceImpact as JudgmentPriceImpact) || !subjectKey || !author || !finding) {
      throw new VcImportError("vc_judgment_invalid", 422);
    }
    // An unverified figure must not be written down as if it were the answer.
    if (status !== "verified" && verifiedValue) throw new VcImportError("vc_judgment_value_requires_verification", 422);
    if (status === "verified" && (!verifiedValue || !evidenceIds.length)) throw new VcImportError("vc_judgment_verified_needs_evidence", 422);
    if (status !== "verified" && !nextStep && !drlItemId) throw new VcImportError("vc_judgment_next_step_required", 422);
    const comp = this.workspace.company(dealId);
    const conflictId = subjectKey.startsWith("conflict:") ? subjectKey.slice("conflict:".length) : "";
    const open = comp.conflicts.find((c) => c.id === conflictId);
    const prior = this.sqlite.prepare("SELECT sources_json FROM vc_judgment_notes WHERE deal_id=? AND subject_key=? ORDER BY seq DESC LIMIT 1").get(dealId, subjectKey) as { sources_json: string } | undefined;
    if (!open && !prior) throw new VcImportError("vc_judgment_subject_invalid", 404);
    const dealEvidence = new Set(this.reviewEvidence(dealId, comp.evidence).map((e) => e.id));
    if (evidenceIds.some((id) => !dealEvidence.has(id))) throw new VcImportError("vc_judgment_evidence_invalid", 422);
    if (drlItemId && !this.sqlite.prepare("SELECT 1 FROM vc_dd_requests WHERE id=? AND deal_id=?").get(drlItemId, dealId)) throw new VcImportError("vc_judgment_request_invalid", 422);
    const sources = open ? this.judgmentSources(open) : JSON.parse(prior!.sources_json) as JudgmentSource[];
    const id = randomUUID();
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare(`INSERT INTO vc_judgment_notes (id,deal_id,subject_key,status,finding,verified_value,evidence_json,ic_impact,price_impact,next_step,drl_item_id,sources_json,author,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, dealId, subjectKey, status, finding, verifiedValue, JSON.stringify(evidenceIds), icImpact, priceImpact, nextStep, drlItemId, JSON.stringify(sources), author, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), dealId, author, "judgment.recorded", "judgment_note", id, JSON.stringify({ subjectKey, status, icImpact, priceImpact }), now, now, now);
    })();
    return this.judgmentNotes(dealId).find((n) => n.id === id)!;
  }

  private judgmentNotes(dealId: string): JudgmentNoteDto[] {
    const rows = this.sqlite.prepare("SELECT * FROM vc_judgment_notes WHERE deal_id=? ORDER BY seq").all(dealId) as Array<Record<string, unknown>>;
    const independent = independentEvidence(this.sqlite, dealId);
    return rows.map((r) => ({
      independent: (JSON.parse(String(r.evidence_json)) as string[]).some((id) => independent.has(id)),
      evidenceWithdrawn: !citationsStand(this.sqlite, JSON.parse(String(r.evidence_json)) as string[]),
      id: String(r.id), subjectKey: String(r.subject_key), status: r.status as JudgmentStatus, finding: String(r.finding),
      verifiedValue: r.verified_value == null ? null : String(r.verified_value), evidenceIds: JSON.parse(String(r.evidence_json)) as string[],
      icImpact: r.ic_impact as JudgmentIcImpact, priceImpact: r.price_impact as JudgmentPriceImpact,
      nextStep: r.next_step == null ? null : String(r.next_step), drlItemId: r.drl_item_id == null ? null : String(r.drl_item_id),
      sources: JSON.parse(String(r.sources_json)) as JudgmentSource[], author: String(r.author), createdAt: new Date(Number(r.created_at)).toISOString(),
    }));
  }

  /** One subject per open conflict, plus any subject that already has a record (so history outlives the conflict). */
  private judgmentSubjects(dealId: string, conflicts: Array<{ id: string; metricKey: string; periodLabel: string; members: Parameters<VcDdWorkflowService["judgmentSources"]>[0]["members"] }>, requests: DrlItemDto[], evidence: Array<{ id: string; materialId: string; materialTitle: string; locationType: string; locationValue: string; quotedText: string; disabledAt?: string | null }>): JudgmentSubjectDto[] {
    const notes = this.judgmentNotes(dealId);
    const received = (key: string, latest: JudgmentNoteDto | null) => {
      const request = requests.find((r) => r.id === latest?.drlItemId) ?? requests.find((r) => r.itemKey === key);
      if (!request?.materialId) return [];
      return evidence.filter((e) => e.materialId === request.materialId && !e.disabledAt).slice(0, 20)
        .map((e) => ({ evidenceId: e.id, materialTitle: e.materialTitle, location: `${e.locationType}:${e.locationValue}`, quote: e.quotedText.replace(/\s+/g, " ").slice(0, 300) }));
    };
    const subjects: JudgmentSubjectDto[] = conflicts.map((c) => {
      const key = `conflict:${c.id}`;
      const history = notes.filter((n) => n.subjectKey === key).reverse();
      return { key, metricKey: c.metricKey, periodLabel: c.periodLabel, open: true, sources: this.judgmentSources(c), latest: history[0] ?? null, history, receivedEvidence: received(key, history[0] ?? null) };
    });
    for (const key of new Set(notes.map((n) => n.subjectKey))) {
      if (subjects.some((s) => s.key === key)) continue;
      const history = notes.filter((n) => n.subjectKey === key).reverse();
      const closed = this.sqlite.prepare("SELECT metric_key,period_label FROM claim_conflicts WHERE id=? AND deal_id=?").get(key.replace(/^conflict:/, ""), dealId) as { metric_key: string; period_label: string } | undefined;
      subjects.push({ key, metricKey: closed?.metric_key ?? null, periodLabel: closed?.period_label ?? null, open: false, sources: history[0]!.sources, latest: history[0]!, history, receivedEvidence: received(key, history[0]!) });
    }
    return subjects;
  }

  reviewRisk(riskId: string, input: { action?: unknown; reviewer?: unknown; reason?: unknown; evidenceIds?: unknown }): void {
    const reviewer = typeof input.reviewer === "string" ? input.reviewer.trim() : "";
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    const evidenceIds = Array.isArray(input.evidenceIds) ? [...new Set(input.evidenceIds.filter((id): id is string => typeof id === "string" && id.length > 0))] : [];
    const { action } = input;
    if ((action !== "propose" && action !== "exclude" && action !== "reopen") || !reviewer || reviewer.length > 200 || !reason || reason.length > 2000) {
      throw new VcImportError("vc_dd_risk_review_invalid", 422);
    }
    this.sqlite.transaction(() => {
      const dealId = this.dealOfRow("vc_dd_risks", riskId);
      const row = this.sqlite.prepare("SELECT source_key FROM vc_dd_risks WHERE id=?").get(riskId) as { source_key: string | null };
      const conflictId = sourceConflictId(row.source_key);
      if (!conflictId) throw new VcImportError("vc_dd_risk_not_conflict_derived", 409);
      const sources = this.conflictSources(dealId);
      const eligible = this.eligibleConflict(sources, row.source_key);
      const latest = this.sqlite.prepare("SELECT * FROM vc_dd_risk_reviews WHERE risk_id=? AND action IN ('exclude','reopen') ORDER BY seq DESC LIMIT 1").get(riskId) as RiskReviewRow | undefined;
      if (action === "exclude") {
        // Default deny: without an explicitly designated reviewer nobody can lift a block.
        const designated = this.riskReviewer(dealId);
        if (!designated) throw new VcImportError("vc_dd_risk_reviewer_unassigned", 409);
        if (designated.reviewer.toLowerCase() !== reviewer.toLowerCase()) throw new VcImportError("vc_dd_risk_reviewer_not_authorized", 403);
        if (!eligible) throw new VcImportError("vc_dd_risk_conflict_not_dismissed", 409);
        if (evidenceIds.length === 0) throw new VcImportError("vc_dd_risk_review_evidence_required", 422);
        const known = new Set(this.reviewEvidence(dealId).map((e) => e.id));
        if (evidenceIds.some((id) => !known.has(id))) throw new VcImportError("vc_dd_risk_review_evidence_invalid", 422);
        if (latest?.action === "exclude" && latest.conflict_updated_at === eligible.updated_at && this.exclusionSupported(dealId,latest)) return;
      }
      if (action === "reopen" && latest?.action !== "exclude") throw new VcImportError("vc_dd_risk_not_excluded", 409);
      const source = sources.find((s) => s.id === conflictId);
      this.sqlite.prepare(`INSERT INTO vc_dd_risk_reviews (risk_id,action,reviewer,reason,conflict_id,conflict_updated_at,reviewed_at,evidence_json)
        VALUES (?,?,?,?,?,?,?,?)`).run(riskId, action, reviewer, reason, conflictId,
          eligible?.updated_at ?? (action === "reopen" ? latest!.conflict_updated_at : source?.updated_at ?? 0), Date.now(), JSON.stringify(evidenceIds));
    })();
  }

  /**
   * Adds a mitigation and, so it can ever count, links it to something checkable: a DD action gets a DRL item
   * (an existing one, or a new request), a deal term gets an entry in the term-sheet ask list.
   */
  addMitigation(riskId: string, input: { type: MitigationType; description: string; drlItemId?: string | null; termKey?: TermKey | null; line?: DdLine | null }, actor: string): void {
    const dealId = this.dealOfRow("vc_dd_risks", riskId);
    if (!["dd_action", "deal_term", "post_investment"].includes(input.type) || !input.description?.trim()) throw new VcImportError("vc_dd_mitigation_invalid", 422);
    const description = input.description.trim().slice(0, 1000);
    let drlItemId: string | null = null;
    let termAskId: string | null = null;
    if (input.type === "dd_action") {
      if (input.drlItemId) {
        if (this.dealOfRow("vc_dd_requests", input.drlItemId) !== dealId) throw new VcImportError("vc_dd_mitigation_invalid", 422);
        drlItemId = input.drlItemId;
      } else {
        const line = input.line && DD_LINES.includes(input.line) ? input.line : "commercial";
        drlItemId = this.addRequest(dealId, { line, priority: "P0", title: description, purpose: "风险缓释所需资料" }, actor).id;
      }
    } else if (input.type === "deal_term") {
      termAskId = this.addTermAsk(dealId, { termKey: input.termKey && TERM_KEYS.includes(input.termKey) ? input.termKey : "other", description }, actor).id;
    }
    const row = this.sqlite.prepare("SELECT mitigations_json FROM vc_dd_risks WHERE id=?").get(riskId) as { mitigations_json: string };
    const list = parse<Mitigation[]>(row.mitigations_json, []);
    list.push({ id: randomUUID(), type: input.type, description, drlItemId, termAskId });
    this.sqlite.prepare("UPDATE vc_dd_risks SET mitigations_json=?,updated_at=?,updated_by=? WHERE id=?").run(JSON.stringify(list), Date.now(), actor, riskId);
  }

  removeMitigation(riskId: string, mitigationId: string, actor: string): void {
    this.dealOfRow("vc_dd_risks", riskId);
    const row = this.sqlite.prepare("SELECT mitigations_json FROM vc_dd_risks WHERE id=?").get(riskId) as { mitigations_json: string };
    const list = parse<Mitigation[]>(row.mitigations_json, []).filter((m) => m.id !== mitigationId);
    this.sqlite.prepare("UPDATE vc_dd_risks SET mitigations_json=?,updated_at=?,updated_by=? WHERE id=?").run(JSON.stringify(list), Date.now(), actor, riskId);
  }

  // ---------------------------------------------------------------- Revenue quality & IC plan

  private dealInputs(dealId: string): { revenue: RevenueQualityInput; plan: IcPlan } {
    const row = this.sqlite.prepare("SELECT revenue_quality_json, ic_plan_json FROM vc_dd_deal_inputs WHERE deal_id=?").get(dealId) as { revenue_quality_json: string | null; ic_plan_json: string | null } | undefined;
    return {
      revenue: { ...emptyRevenueQualityInput(), ...parse<Partial<RevenueQualityInput>>(row?.revenue_quality_json, {}) },
      plan: { ...emptyIcPlan(), ...parse<Partial<IcPlan>>(row?.ic_plan_json, {}) },
    };
  }

  private summaryArrClaims(dealId: string) {
    const rows = this.sqlite
      .prepare(`SELECT id, claim_text, normalized_value_numeric, normalized_unit, period_label FROM claims c WHERE deal_id=? AND metric_key='arr' AND claim_type<>'inference' AND normalized_value_numeric IS NOT NULL AND ${CLAIM_STANDS}`)
      .all(dealId) as Array<{ id: string; claim_text: string; normalized_value_numeric: number; normalized_unit: string | null; period_label: string | null }>;
    return rows
      .filter((r) => (r.normalized_unit ?? "") !== "percent")
      .map((r) => ({ claimId: r.id, value: Number(r.normalized_value_numeric), periodLabel: r.period_label, currency: /^(USD|GBP|EUR|CNY|SGD)\b/.exec(r.normalized_unit ?? "")?.[1] ?? null, text: r.claim_text }));
  }

  revenueQuality(dealId: string) {
    this.workspace.company(dealId);
    const input = this.dealInputs(dealId).revenue;
    return { input, output: analyzeRevenueQuality(input, this.summaryArrClaims(dealId)) };
  }

  saveRevenueQuality(dealId: string, input: RevenueQualityInput, actor: string) {
    this.workspace.company(dealId);
    if (!input || !Array.isArray(input.years) || !Array.isArray(input.revenueLines) || input.years.length > 15 || input.revenueLines.length > 40) throw new VcImportError("vc_dd_revenue_invalid", 422);
    const clean: RevenueQualityInput = { ...emptyRevenueQualityInput(), ...input, currency: input.currency && REVENUE_CURRENCIES.includes(input.currency) ? input.currency : null,
      salesCapacity: { ...emptyRevenueQualityInput().salesCapacity, ...(input.salesCapacity ?? {}) } };
    this.upsertInputs(dealId, "revenue_quality_json", JSON.stringify(clean), actor);
    return this.revenueQuality(dealId);
  }

  saveIcPlan(dealId: string, plan: IcPlan, actor: string): IcPlan {
    this.workspace.company(dealId);
    if (!plan || !Array.isArray(plan.milestones) || !Array.isArray(plan.exitOptions) || plan.milestones.length > 20 || plan.exitOptions.length > 20) throw new VcImportError("vc_dd_plan_invalid", 422);
    const clean: IcPlan = {
      useOfFunds: String(plan.useOfFunds ?? "").slice(0, 4000),
      milestones: plan.milestones.filter((m) => m?.milestone?.trim()).map((m) => ({ milestone: m.milestone.trim(), metric: String(m.metric ?? "").trim(), targetDate: String(m.targetDate ?? "").trim() })),
      fundSupport: (plan.fundSupport ?? []).map((s) => String(s).trim()).filter(Boolean).slice(0, 20),
      // An exit buyer is a hypothesis until confirmed; keep the analyst's flag, default unverified.
      exitOptions: plan.exitOptions.filter((e) => e?.name?.trim() || e?.rationale?.trim()).map((e) => ({ route: (["strategic", "financial", "ipo", "secondary"] as const).includes(e.route) ? e.route : "strategic", name: String(e.name ?? "").trim(), rationale: String(e.rationale ?? "").trim(), verified: e.verified === true })),
    };
    this.upsertInputs(dealId, "ic_plan_json", JSON.stringify(clean), actor);
    return clean;
  }

  private upsertInputs(dealId: string, column: "revenue_quality_json" | "ic_plan_json", value: string, actor: string) {
    this.sqlite
      .prepare(`INSERT INTO vc_dd_deal_inputs (deal_id, ${column}, updated_at, updated_by) VALUES (?,?,?,?)
        ON CONFLICT(deal_id) DO UPDATE SET ${column}=excluded.${column}, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
      .run(dealId, value, Date.now(), actor);
  }

  // ---------------------------------------------------------------- Workflow view

  workflow(dealId: string, comp = this.workspace.company(dealId),
    valuation = this.analytics.getValuation(dealId, comp),
    waterfall = this.analytics.getWaterfall(dealId, valuation, comp.evidence)) {
    // Read-only: opening a deal never adds or changes requests. Suggestions are reported, and generated on request.
    const active = new Map(activeEvidence(comp).map(e => [e.id,e]));
    const supported = supportedRequests(comp.conflicts,active);
    const syncPlan = this.planRequestSync(dealId,comp,supported);
    const suggestedRequests = {
      add: syncPlan.add.length,
      bySource: syncPlan.add.reduce<Record<string, number>>((acc, { source }) => ({ ...acc, [source]: (acc[source] ?? 0) + 1 }), {}),
      close: syncPlan.close.length,
      reopen: syncPlan.reopen.length,
    };
    const documents = this.requestDocuments(dealId);
    const termAsks = this.listTermAsks(dealId);
    const currentEvidence = this.reviewEvidence(dealId, comp.evidence, documents).filter(e=>active.has(e.id));
    const checks = decisionChecks(currentEvidence);
    const requests = currentRequests(this.listRequests(dealId, documents),supported)
      .filter(r=>!r.itemKey.startsWith("review:") || checks.some(c=>c.itemKey===r.itemKey));
    const historicalEvidence = new Map(comp.evidence.map(e => [e.id, e]));
    const activeRevisions = new Map<string, string>();
    // Reclassifying a quote (e.g. marking the same passage fact-checked) changes its ID but not the risk it supports.
    for (const live of currentEvidence) {
      for (let id = live.supersedesId; id;) {
        const prior = historicalEvidence.get(id);
        if (!prior || prior.quotedText !== live.quotedText || activeRevisions.has(id)) break;
        activeRevisions.set(id, live.id);
        id = prior.supersedesId;
      }
    }
    const liveByConflict = new Map(comp.conflicts.map(c => [c.id, c.members.flatMap(m => m.evidence.map(e => e.id))]));
    const risks = this.listRisks(dealId, requests, termAsks, comp.deal.requestedCheckSize ?? null).map(r => {
      const conflictId = sourceConflictId(r.sourceKey);
      const cited = [...r.evidenceIds, ...(conflictId ? liveByConflict.get(conflictId) ?? [] : [])];
      const evidenceIds = [...new Set(cited.map(id => activeRevisions.get(id) ?? id))];
      // Keep the original risk and all review decisions in storage. A generated
      // observation is a snapshot and must not quote a superseded disclosure.
      const changed = !!r.sourceKey && (evidenceIds.some(id=>!active.has(id)) ||
        (conflictId && (!liveByConflict.has(conflictId) ||
          evidenceIds.some(id=>!liveByConflict.get(conflictId)!.includes(id)))));
      if(changed) return {...r,evidenceIds:evidenceIds.filter(id=>active.has(id)),
        title:conflictId && /^数据冲突：/.test(r.title) ? r.title : "风险依据已变更，待复核",
        observation:"原文或材料权限已变更，请核对当前依据。"};
      return { ...r, evidenceIds };
    });
    // An open hard conflict blocks even before anyone imports it into the register (viewing never writes).
    const registered = new Set(risks.map((r) => sourceConflictId(r.sourceKey)).filter(Boolean));
    const unregisteredConflicts = comp.conflicts.filter((c) => !registered.has(c.id))
      .map((c) => ({ id: c.id, metricKey: c.metricKey, periodLabel: c.periodLabel, summary: c.summary,
        values: c.members.filter(m=>m.evidence.some(e=>active.has(e.id))).map(rawConflictValue) }));
    const gate = riskGate([
      ...risks.filter((r) => !r.excludedFromGate).map((r) => r.residualRating),
      ...unregisteredConflicts.map(() => "critical" as const),
    ]);
    const { revenue, plan } = this.dealInputs(dealId);
    const revenueOutput = analyzeRevenueQuality(revenue, this.summaryArrClaims(dealId));
    const run = comp.runs[0];
    const readiness = icReadiness({
      criteria: (run?.criteria ?? []).map((c) => ({ criterionKey: c.criterionKey, rawScore: c.rawScore, verified: c.verified })),
      // Placeholder multiples are not comparables anyone found.
      compsPeerCount: valuation.output.peersAssumed ? 0 : valuation.output.comps.peerCount,
      valuationSaved: valuation.persisted,
      revenueLinesEntered: revenue.revenueLines.length,
      termsInSheet: termAsks.filter((t) => t.status === "in_term_sheet" || t.status === "agreed").length,
      waterfallSaved: waterfall.persisted && waterfall.input.termsStatus !== "hypothetical",
      plan,
      riskCount: risks.length,
      riskGate: gate.gate,
    });
    const documentTexts = currentEvidence.map((e) => ({ evidenceId: e.id, text: e.quotedText }));
    const materials = Array.from(documents.values(), ({ id, title, usable }) => ({ id, title, canVerify: Boolean(usable) }));
    const counts = Object.fromEntries(DRL_STATUSES.map((s) => [s, requests.filter((r) => r.status === s).length])) as Record<DrlStatus, number>;
    return {
      dealId,
      decisionChecks: checks,
      requests,
      requestCounts: counts,
      materials,
      risks,
      unregisteredConflicts,
      suggestedRequests,
      judgment: this.judgmentSubjects(dealId, comp.conflicts, requests, currentEvidence).map(s=>{
        const sources = s.sources.filter(ref=>ref.evidenceId && active.has(ref.evidenceId));
        // A note may discuss all figures in the comparison even when only
        // one was selected as its primary citation. Keep old prose in history.
        const current = (id:string) => active.has(activeRevisions.get(id) ?? id);
        const stale = sources.length!==s.sources.length || s.latest?.evidenceIds.some(id=>!current(id)) ||
          s.latest?.sources.some(ref=>ref.evidenceId && !current(ref.evidenceId));
        return {...s, sources, latest:stale && s.latest ? {...s.latest,evidenceWithdrawn:true} : s.latest};
      }),
      dealOwner: comp.deal.owner,
      riskReviewer: this.riskReviewer(dealId),
      // Labels for the evidence that risks cite, so a reviewer can pick what they checked.
      evidenceLabels: Object.fromEntries(currentEvidence.filter((e) => risks.some((r) => r.evidenceIds.includes(e.id)))
        .map((e) => [e.id, `${e.materialTitle} · ${e.quotedText.replace(/\s+/g, " ").slice(0, 80)}`])),
      riskGate: gate,
      termAsks,
      protections: protectionChecklist(termAsks, documentTexts),
      revenueQuality: { input: revenue, output: revenueOutput },
      icPlan: plan,
      icReadiness: readiness,
    };
  }
}
