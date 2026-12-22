import { randomUUID } from "node:crypto";
import { isPublicLead } from "./evidence-service.js";
import type Database from "better-sqlite3";

import type { VcDealSummary, VcEvidenceItem, VcTimelineEvent, VcWorkspaceSnapshot } from "./types.js";

function iso(value: number): string { return new Date(value).toISOString(); }
function json(value: unknown): string { return JSON.stringify(value); }

interface DealRow {
  id: string; company_id: string; company_name: string; sector: string | null; geography: string | null;
  stage: string; round_name: string; requested_check_size: number | null; status: string; owner: string | null; next_action: string | null;
  screening_score: number | null; evidence_coverage: number | null; fund_fit: VcDealSummary["fundFit"];
  suggested_result: VcDealSummary["suggestedResult"]; evidence_count: number; updated_at: number;
}

export class VcScreeningRepository {
  constructor(private readonly sqlite: Database.Database) {}

  createCompanyDeal(input: { fundId: string; name: string; stage: string; sector?: string; geography?: string; owner?: string; actor: string }): { companyId: string; dealId: string } {
    const name = input.name.trim();
    if (!name) throw new Error("vc_company_name_required");
    const companyId = randomUUID(); const dealId = randomUUID(); const eventId = randomUUID(); const auditId = randomUUID(); const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO companies(id,name,canonical_name,sector,geography,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
        .run(companyId, name, name.toLocaleLowerCase(), input.sector?.trim() || null, input.geography?.trim() || null, now, now);
      this.sqlite.prepare("INSERT INTO deals(id,fund_id,company_id,stage,round_name,status,owner,opened_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(dealId, input.fundId, companyId, input.stage, input.stage, "new", input.owner?.trim() || null, now, now, now);
      this.sqlite.prepare("INSERT INTO deal_status_events(id,deal_id,from_status,to_status,reason,actor,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(eventId, dealId, null, "new", "Deal created", input.actor, now, now, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(auditId, input.fundId, dealId, input.actor, "deal.created", "deal", dealId, json({ companyId, stage: input.stage }), now, now, now);
    })();
    return { companyId, dealId };
  }

  transitionDeal(input: { dealId: string; toStatus: string; reason: string; actor: string }): void {
    if (!input.reason.trim()) throw new Error("vc_status_reason_required");
    const current = this.sqlite.prepare("SELECT fund_id,status FROM deals WHERE id=? AND deleted_at IS NULL").get(input.dealId) as { fund_id: string; status: string } | undefined;
    if (!current) throw new Error("vc_deal_not_found");
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO deal_status_events(id,deal_id,from_status,to_status,reason,actor,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), input.dealId, current.status, input.toStatus, input.reason.trim(), input.actor, now, now, now);
      this.sqlite.prepare("UPDATE deals SET status=?,updated_at=? WHERE id=?").run(input.toStatus, now, input.dealId);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), current.fund_id, input.dealId, input.actor, "deal.status_changed", "deal", input.dealId, json({ status: current.status }), json({ status: input.toStatus }), input.reason.trim(), now, now, now);
    })();
  }

  softDeleteDeal(input: { dealId: string; reason: string; actor: string }): void {
    if (!input.reason.trim()) throw new Error("vc_delete_reason_required");
    const row = this.sqlite.prepare("SELECT fund_id FROM deals WHERE id=? AND deleted_at IS NULL").get(input.dealId) as { fund_id: string } | undefined;
    if (!row) throw new Error("vc_deal_not_found");
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE deals SET deleted_at=?,updated_at=? WHERE id=?").run(now, now, input.dealId);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), row.fund_id, input.dealId, input.actor, "deal.soft_deleted", "deal", input.dealId, json({ deletedAt: now }), input.reason.trim(), now, now, now);
    })();
  }

  /** A fresh install needs one fund to hold deals; it starts empty and the user edits its thesis in Fund Settings. */
  ensureDefaultFund(): { created: boolean; fundId: string } {
    const existing = this.sqlite.prepare("SELECT id FROM funds WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
    if (existing) return { created: false, fundId: existing.id };
    const fundId = randomUUID(); const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO funds(id,name,thesis,base_currency,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(fundId, "我的基金", "请在「基金设置」中填写投资主题。", "USD", now, now);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,actor,action,entity_type,entity_id,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(), fundId, "system", "fund.default_created", "fund", fundId, now, now, now);
    })();
    return { created: true, fundId };
  }

  workspace(): VcWorkspaceSnapshot {
    const fund = this.sqlite.prepare("SELECT id,name,thesis,base_currency FROM funds WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1").get() as { id: string; name: string; thesis: string; base_currency: string } | undefined;
    if (!fund) return { seeded: false, fund: null, rubric: null, memories: [], deals: [] };
    const rubricRow = this.sqlite.prepare("SELECT id,stage,version,name FROM rubric_versions WHERE fund_id=? AND status='published' AND deleted_at IS NULL ORDER BY version DESC LIMIT 1").get(fund.id) as { id: string; stage: string; version: number; name: string } | undefined;
    const dimensionRows = rubricRow ? this.sqlite.prepare("SELECT dimension_key,label,weight_bps FROM rubric_dimensions WHERE rubric_version_id=? AND deleted_at IS NULL ORDER BY ordinal").all(rubricRow.id) as Array<{ dimension_key: string; label: string; weight_bps: number }> : [];
    const memories = this.sqlite.prepare("SELECT id,memory_type,content,status FROM fund_memories WHERE fund_id=? AND deleted_at IS NULL ORDER BY created_at").all(fund.id) as Array<{ id: string; memory_type: string; content: string; status: string }>;
    return {
      seeded: true,
      fund: { id: fund.id, name: fund.name, thesis: fund.thesis, baseCurrency: fund.base_currency },
      rubric: rubricRow ? { ...rubricRow, dimensions: dimensionRows.map((row) => ({ key: row.dimension_key, label: row.label, weightBps: row.weight_bps })) } : null,
      memories: memories.map((row) => ({ id: row.id, memoryType: row.memory_type, content: row.content, status: row.status })),
      deals: this.listDeals(),
    };
  }

  listDeals(dealId?: string): VcDealSummary[] {
    const rows = this.sqlite.prepare(`SELECT d.id,d.company_id,c.name company_name,c.sector,c.geography,d.stage,d.round_name,d.requested_check_size,d.status,d.owner,d.next_action,d.updated_at,
      sr.screening_score,sr.evidence_coverage,sr.fund_fit,sr.suggested_result,
      (SELECT COUNT(*) FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id JOIN evidence_items ei ON ei.source_version_id=sv.id WHERE dm.deal_id=d.id AND dm.deleted_at IS NULL AND ei.disabled_at IS NULL) evidence_count
      FROM deals d JOIN companies c ON c.id=d.company_id
      LEFT JOIN screening_runs run ON run.id=(SELECT id FROM screening_runs WHERE deal_id=d.id AND status='completed' AND deleted_at IS NULL ORDER BY completed_at DESC,id DESC LIMIT 1)
      LEFT JOIN screening_results sr ON sr.screening_run_id=run.id
      WHERE d.deleted_at IS NULL AND c.deleted_at IS NULL ${dealId === undefined ? "" : "AND d.id=?"}
      ORDER BY d.updated_at DESC,d.id`).all(...(dealId === undefined ? [] : [dealId])) as DealRow[];
    return rows.map((row) => ({ id: row.id, companyId: row.company_id, companyName: row.company_name, sector: row.sector, geography: row.geography, stage: row.stage, roundName: row.round_name, requestedCheckSize: row.requested_check_size, status: row.status, owner: row.owner, nextAction: row.next_action, screeningScore: row.screening_score, evidenceCoverage: row.evidence_coverage, fundFit: row.fund_fit, suggestedResult: row.suggested_result, evidenceCount: row.evidence_count, updatedAt: iso(row.updated_at) }));
  }

  evidenceForDeal(dealId: string): VcEvidenceItem[] {
    const rows = this.sqlite.prepare(`SELECT ei.*,dm.id material_id,dm.title material_title,dm.source_kind,dm.rights_class,dm.ai_processing_allowed,dm.storage_allowed,sv.id source_version_id,sv.version source_version,sv.storage_file_id,sv.mime_type,sv.parsed_content_hash
      FROM deal_materials dm JOIN source_versions sv ON sv.deal_material_id=dm.id JOIN evidence_items ei ON ei.source_version_id=sv.id
      WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND ei.disabled_at IS NULL ORDER BY dm.created_at,sv.version,ei.created_at`).all(dealId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({ id: String(row.id), materialId: String(row.material_id), materialTitle: String(row.material_title), sourceVersionId: String(row.source_version_id), sourceVersion: Number(row.source_version), locationType: row.location_type as VcEvidenceItem["locationType"], locationValue: String(row.location_value), quotedText: String(row.quoted_text), evidenceType: row.evidence_type as VcEvidenceItem["evidenceType"], contentHash: String(row.content_hash), blockIndex: row.block_index === null ? null : Number(row.block_index), locatorMetadata: typeof row.locator_metadata === "string" ? JSON.parse(row.locator_metadata) : {}, disabledAt: row.disabled_at === null ? null : iso(Number(row.disabled_at)), disabledReason: row.disabled_reason === null ? null : String(row.disabled_reason), supersedesId: row.supersedes_id === null ? null : String(row.supersedes_id), createdBy: String(row.created_by), storageFileId: row.storage_file_id === null ? null : String(row.storage_file_id), mimeType: row.mime_type === null ? null : String(row.mime_type), parsedContentHash: row.parsed_content_hash === null ? null : String(row.parsed_content_hash), rightsClass: row.rights_class as VcEvidenceItem["rightsClass"], aiProcessingAllowed: Boolean(row.ai_processing_allowed), storageAllowed: Boolean(row.storage_allowed), publicLead: isPublicLead(row.source_kind, row.evidence_type) }));
  }

  timeline(dealId: string): VcTimelineEvent[] {
    const exists = this.sqlite.prepare("SELECT 1 FROM deals WHERE id=? AND deleted_at IS NULL").get(dealId);
    if (!exists) throw new Error("vc_deal_not_found");
    const rows = this.sqlite.prepare(`
      SELECT id,'status' type,occurred_at,('Status → '||to_status) title,reason detail,id entity_id FROM deal_status_events WHERE deal_id=?
      UNION ALL SELECT id,'material',created_at,('Material · '||title),material_type,id FROM deal_materials WHERE deal_id=? AND deleted_at IS NULL
      UNION ALL SELECT sv.id,'material',sv.created_at,('Source version '||sv.version||' · '||dm.title),sv.content_hash,sv.id FROM source_versions sv JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=?
      UNION ALL SELECT id,'screening',created_at,('Screening · '||status),prompt_version,id FROM screening_runs WHERE deal_id=? AND deleted_at IS NULL
      UNION ALL SELECT result.id,'screening',result.created_at,('Result · '||result.suggested_result),result.summary,result.id FROM screening_results result JOIN screening_runs run ON run.id=result.screening_run_id WHERE run.deal_id=?
      UNION ALL SELECT o.id,'decision',o.created_at,('Override · '||o.original_result||' → '||o.overridden_result),o.reason,o.id FROM decision_overrides o JOIN screening_results result ON result.id=o.screening_result_id JOIN screening_runs run ON run.id=result.screening_run_id WHERE run.deal_id=? AND o.deleted_at IS NULL
      UNION ALL SELECT id,'decision',created_at,('Decision memory · '||status),content,id FROM decision_memories WHERE deal_id=? AND deleted_at IS NULL
      UNION ALL SELECT id,'audit',occurred_at,action,reason,entity_id FROM audit_events WHERE deal_id=?
      ORDER BY occurred_at,id`).all(dealId, dealId, dealId, dealId, dealId, dealId, dealId, dealId) as Array<{ id: string; type: VcTimelineEvent["type"]; occurred_at: number; title: string; detail: string | null; entity_id: string }>;
    return rows.map((row) => ({ id: row.id, type: row.type, occurredAt: iso(row.occurred_at), title: row.title, detail: row.detail, entityId: row.entity_id }));
  }
}
