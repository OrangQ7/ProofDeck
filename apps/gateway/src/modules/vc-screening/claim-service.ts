import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { statementClaims, calendarSpan } from "./statement-claims.js";
import { isPublicLead, PUBLIC_LEAD_SOURCE_KIND } from "./extraction-source.js";
import { VcImportError } from "./import-service.js";
import type { VcClaimConflict, VcClaimItem, VcEvidenceItem, VcMissingInformation } from "./types.js";
import {
  extractAllClaimFields, extractClaimFields, extractMetricsFromText, METRIC_LABEL_ZH,
  reportedStep, updateExtractionContext, type ExtractedFields, type ExtractionContext,
} from "./claim-fields.js";

export {
  extractAllClaimFields, extractClaimFields, METRIC_LABEL_ZH, reportedStep,
  updateExtractionContext, type ExtractionContext,
};

type ClaimType = VcClaimItem["claimType"];
type EvidenceType = VcEvidenceItem["evidenceType"];
interface EvidenceRow { location_type: VcEvidenceItem["locationType"]; material_id:string; material_title:string; content_hash:string; transcribed:number|null; block_index: number; location_value: string; id: string; deal_id: string; quoted_text: string; evidence_type: EvidenceType; source_kind: string; source_version_id: string; }

function hash(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }
function claimTypeForEvidence(type: EvidenceType): ClaimType { return type === "external_evidence" ? "verified_fact" : type; }
function baseState(type: ClaimType): VcClaimItem["verificationState"] { return type === "verified_fact" ? "confirmed" : type === "founder_claim" ? "plausible" : "unknown"; }
function confidence(type: ClaimType): number | null { return type === "verified_fact" ? 0.95 : type === "founder_claim" ? 0.8 : type === "analyst_note" ? 0.7 : null; }

/** Bump whenever extraction rules change, so stored claims are re-derived once on the next start. */
export const CLAIM_EXTRACTOR_VERSION = "2026-12-22-customer-scope-19";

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
