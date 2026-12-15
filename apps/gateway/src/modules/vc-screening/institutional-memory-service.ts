import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { VcImportError } from './import-service.js';

export type MemoryType = 'fund' | 'deal_history' | 'decision' | 'evidence';
export type MemoryStatus = 'candidate' | 'reviewed' | 'approved' | 'rejected' | 'superseded';
type Row = Record<string, unknown>;
const json = JSON.stringify;
function parse<T>(value: unknown, fallback: T): T { try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
const str = (v: unknown): string | null => v == null ? null : String(v);
const iso = (v: unknown): string | null => v == null ? null : new Date(Number(v)).toISOString();
const norm = (v: unknown) => String(v ?? '').trim().toLocaleLowerCase();
const dimensions = ['team', 'problem', 'market', 'product', 'traction', 'business_gtm', 'competition_moat', 'financing_deal'];
const results = ['reject', 'watch', 'watch_requires_review', 'proceed'];
export interface CreateMemoryInput {
  fundId?: string; dealId?: string; memoryType: MemoryType; content: string; dimensionKey?: string; stage?: string; sector?: string;
  sourceRunId?: string; sourceOverrideId?: string; evidenceIds?: string[]; evidenceRelationship?: 'supports' | 'refutes' | 'context'; supersedesId?: string; actor: string; reason: string;
}

/** Local institutional ledger. No remote recall and no automatic approval. */
export class VcInstitutionalMemoryService {
  constructor(private readonly sqlite: Database.Database) {}

  list(input: { fundId?: string; dealId?: string; status?: string } = {}) {
    const fundId = input.fundId ?? this.defaultFund();
    return (this.sqlite.prepare("SELECT m.*,c.name company_name FROM vc_memories m LEFT JOIN deals d ON d.id=m.deal_id LEFT JOIN companies c ON c.id=d.company_id WHERE m.fund_id=? AND m.deleted_at IS NULL ORDER BY m.created_at DESC,m.id DESC").all(fundId) as Row[])
      .filter((r) => (!input.dealId || r.deal_id === input.dealId) && (!input.status || r.status === input.status)).map((r) => this.dto(r));
  }

  detail(id: string) {
    const row = this.row(id);
    const history = this.sqlite.prepare("SELECT actor,action,before_value,after_value,reason,occurred_at FROM audit_events WHERE entity_type='vc_memory' AND entity_id=? ORDER BY occurred_at,id").all(id) as Row[];
    return { memory: this.dto(row), audit: history.map((r) => ({ actor: String(r.actor), action: String(r.action), before: parse(r.before_value, null), after: parse(r.after_value, null), reason: str(r.reason), occurredAt: iso(r.occurred_at)! })), sources: this.sourceEvidence(row) };
  }

  create(input: CreateMemoryInput) { this.assertHuman(input.actor); return this.insert(input); }

  private insert(input: CreateMemoryInput, sourceKey?: string) {
    if (!input.content.trim() || input.content.length > 6000 || !input.reason.trim()) throw new VcImportError('vc_memory_content_reason_required', 422);
    if (!['fund','deal_history','decision','evidence'].includes(input.memoryType)) throw new VcImportError('vc_memory_type_invalid', 422);
    if (input.dimensionKey && !dimensions.includes(input.dimensionKey)) throw new VcImportError('vc_memory_dimension_invalid', 422);
    const deal = input.dealId ? this.deal(input.dealId) : null;
    const fundId = input.fundId ?? (deal ? String(deal.fund_id) : this.defaultFund());
    if (!this.sqlite.prepare('SELECT 1 FROM funds WHERE id=? AND deleted_at IS NULL').get(fundId) || (deal && deal.fund_id !== fundId)) throw new VcImportError('vc_memory_wrong_fund', 422);
    if (input.memoryType !== 'fund' && !deal) throw new VcImportError('vc_memory_deal_required', 422);
    let evidenceIds = [...new Set(input.evidenceIds ?? [])]; this.validateEvidence(fundId, input.dealId ?? null, evidenceIds);
    let snapshot: Row = { declaredBy: input.actor, declarationReason: input.reason.trim() };
    if (input.sourceRunId && !deal) throw new VcImportError('vc_memory_deal_required', 422);
    if (input.sourceRunId) { snapshot = { ...snapshot, ...this.runSnapshot(input.sourceRunId, input.dealId) }; }
    if (input.sourceOverrideId) {
      const override = this.sqlite.prepare('SELECT o.*,sr.id run_id,sr.deal_id FROM decision_overrides o JOIN screening_results r ON r.id=o.screening_result_id JOIN screening_runs sr ON sr.id=r.screening_run_id WHERE o.id=? AND o.deleted_at IS NULL').get(input.sourceOverrideId) as Row | undefined;
      if (!override || override.deal_id !== input.dealId || (input.sourceRunId && override.run_id !== input.sourceRunId)) throw new VcImportError('vc_memory_decision_source_invalid', 422);
      evidenceIds = [...new Set([...evidenceIds, ...parse<string[]>(override.evidence_ids, [])])];
      this.validateEvidence(fundId, input.dealId ?? null, evidenceIds);
      snapshot = { ...snapshot, ...this.runSnapshot(String(override.run_id), input.dealId), overrideId: override.id, decision: override.overridden_result, decisionReason: override.reason, reviewer: override.reviewer, decisionAt: iso(override.created_at) };
      input = { ...input, sourceRunId: String(override.run_id) };
    }
    if (input.memoryType === 'decision' && !input.sourceOverrideId) throw new VcImportError('vc_memory_human_decision_required', 422);
    if (input.memoryType === 'deal_history' && !input.sourceRunId) throw new VcImportError('vc_memory_run_required', 422);
    if (input.memoryType === 'evidence' && !evidenceIds.length) throw new VcImportError('vc_memory_evidence_required', 422);
    if (input.supersedesId) this.assertReplacement(this.row(input.supersedesId), { fund_id: fundId, deal_id: input.dealId ?? null, memory_type: input.memoryType, dimension_key: input.dimensionKey || null, stage: input.stage?.trim() || null, sector: input.sector?.trim() || null });
    const id = randomUUID(), now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO vc_memories(id,fund_id,deal_id,memory_type,content,status,dimension_key,stage,sector,source_run_id,source_override_id,evidence_ids,evidence_relationship,source_snapshot,source_key,supersedes_id,created_by,created_at,updated_at) VALUES(?,?,?,?,?,'candidate',?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, fundId, input.dealId ?? null, input.memoryType, input.content.trim(), input.dimensionKey || null, input.stage?.trim() || null, input.sector?.trim() || null, input.sourceRunId ?? null, input.sourceOverrideId ?? null, json(evidenceIds), input.evidenceRelationship ?? 'context', json(snapshot), sourceKey ?? null, input.supersedesId ?? null, input.actor, now, now);
      this.audit(this.row(id), input.actor, 'memory.created_candidate', null, { status: 'candidate', content: input.content.trim(), source: snapshot }, input.reason, now);
    })();
    return this.dto(this.row(id));
  }

  transition(id: string, action: 'review' | 'approve' | 'reject' | 'archive', actor: string, reason: string) {
    this.assertHuman(actor); if (!reason.trim()) throw new VcImportError('vc_memory_review_reason_required', 422);
    this.sqlite.transaction(() => {
      const row = this.row(id); if (row.deleted_at != null) throw new VcImportError('vc_memory_archived', 409);
      const allowed = action === 'review' ? ['candidate'] : action === 'approve' ? ['reviewed'] : action === 'reject' ? ['candidate','reviewed','approved'] : ['candidate','reviewed','approved','rejected','superseded'];
      if (!allowed.includes(String(row.status))) throw new VcImportError('vc_memory_transition_invalid', 409);
      // Do not lock a Run midway through an active retry.
      if (action === 'review' && row.source_run_id) this.runSnapshot(String(row.source_run_id));
      const now = Date.now(); const next = action === 'review' ? 'reviewed' : action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : row.status === 'approved' ? 'rejected' : String(row.status);
      if (action === 'approve') {
        const issue = this.sourceIssue(row); if (issue) throw new VcImportError('vc_memory_source_invalid', 422, { message: issue });
        if (row.supersedes_id) {
          const old = this.row(String(row.supersedes_id)); this.assertReplacement(old, row);
          this.sqlite.prepare("UPDATE vc_memories SET status='superseded',replaced_by_id=?,updated_at=? WHERE id=?").run(id, now, old.id);
          this.audit(old, actor, 'memory.superseded', { status: old.status }, { status: 'superseded', replacedById: id }, reason, now);
        }
      }
      this.sqlite.prepare('UPDATE vc_memories SET status=?,reviewed_by=CASE WHEN ? THEN ? ELSE reviewed_by END,reviewed_at=CASE WHEN ? THEN ? ELSE reviewed_at END,approved_by=CASE WHEN ? THEN ? ELSE approved_by END,approved_at=CASE WHEN ? THEN ? ELSE approved_at END,deleted_at=CASE WHEN ? THEN ? ELSE deleted_at END,updated_at=? WHERE id=?').run(next, action === 'review' ? 1 : 0, actor, action === 'review' ? 1 : 0, now, action === 'approve' ? 1 : 0, actor, action === 'approve' ? 1 : 0, now, action === 'archive' ? 1 : 0, now, now, id);
      this.audit(row, actor, `memory.${action}`, { status: row.status, deletedAt: iso(row.deleted_at) }, { status: next, deletedAt: action === 'archive' ? iso(now) : null }, reason, now);
    })();
    return this.dto(this.row(id));
  }

  generateForRun(runId: string) {
    const snapshot = this.runSnapshot(runId); const run = this.sqlite.prepare('SELECT deal_id FROM screening_runs WHERE id=?').get(runId) as { deal_id: string };
    const key = `run:${runId}:${createHash('sha256').update(json(snapshot)).digest('hex')}`;
    const previous = this.sqlite.prepare('SELECT id FROM vc_memories WHERE source_key=?').get(key) as { id: string } | undefined;
    if (previous) return this.dto(this.row(previous.id));
    return this.insert({ dealId: run.deal_id, memoryType: 'deal_history', content: `自动筛选记录（不是人工决定）：Run ${runId}；Score ${snapshot.score ?? 'Unknown'}；Coverage ${snapshot.coverage}%；建议 ${snapshot.suggestedResult}。仅用于历史时间线，不直接进入评分上下文。`, sourceRunId: runId, actor: 'screening-agent', reason: 'Screening completed; automatic candidate only' }, key);
  }

  recordOverride(runId: string, input: { result: string; reason: string; actor: string; evidenceIds?: string[]; promoteToMemory?: boolean }) {
    this.assertHuman(input.actor); if (!results.includes(input.result) || !input.reason.trim()) throw new VcImportError('vc_decision_result_reason_required', 422);
    const snapshot = this.runSnapshot(runId); const deal = this.deal(String(snapshot.dealId)); const ids = [...new Set(input.evidenceIds ?? [])]; this.validateEvidence(String(deal.fund_id), String(deal.id), ids);
    const previous = this.sqlite.prepare('SELECT id FROM decision_overrides WHERE screening_result_id=? AND deleted_at IS NULL ORDER BY created_at DESC,rowid DESC LIMIT 1').get(snapshot.resultId) as { id: string } | undefined;
    const id = randomUUID(), now = Date.now(); let memoryId: string | null = null;
    this.sqlite.transaction(() => {
      this.sqlite.prepare('INSERT INTO decision_overrides(id,screening_result_id,original_result,overridden_result,reason,reviewer,evidence_ids,source_snapshot,previous_override_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id, snapshot.resultId, snapshot.suggestedResult, input.result, input.reason.trim(), input.actor, json(ids), json(snapshot), previous?.id ?? null, now, now);
      this.sqlite.prepare('INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), deal.fund_id, deal.id, input.actor, 'decision.override_recorded', 'decision_override', id, json({ aiSuggestion: snapshot.suggestedResult, previousOverrideId: previous?.id ?? null }), json({ result: input.result, sourceRunId: runId }), input.reason.trim(), now, now, now);
      if (input.promoteToMemory) memoryId = this.insert({ dealId: String(deal.id), memoryType: 'decision', content: `人工决定：${input.result}。理由：${input.reason.trim()}。原 AI/规则建议：${snapshot.suggestedResult}。`, sourceRunId: runId, sourceOverrideId: id, evidenceIds: ids, actor: input.actor, reason: 'Explicit opt-in to create a candidate Decision Memory' }).id;
    })();
    return { id, runId, memoryId, originalResult: String(snapshot.suggestedResult), overriddenResult: input.result };
  }

  overrides(dealId: string) {
    this.deal(dealId);
    return (this.sqlite.prepare('SELECT o.*,r.screening_run_id FROM decision_overrides o JOIN screening_results r ON r.id=o.screening_result_id JOIN screening_runs sr ON sr.id=r.screening_run_id WHERE sr.deal_id=? AND o.deleted_at IS NULL ORDER BY o.created_at DESC,o.rowid DESC').all(dealId) as Row[]).map((r) => ({ id: String(r.id), runId: String(r.screening_run_id), originalResult: String(r.original_result), overriddenResult: String(r.overridden_result), reason: String(r.reason), reviewer: String(r.reviewer), evidenceIds: parse<string[]>(r.evidence_ids, []), sourceSnapshot: parse<Row>(r.source_snapshot, {}), previousOverrideId: str(r.previous_override_id), createdAt: iso(r.created_at)! }));
  }

  similar(dealId: string, dimensionKey?: string, limit = 5) {
    const target = this.deal(dealId);
    const candidates = this.approvedRows(String(target.fund_id)).filter((r) => r.memory_type === 'decision' && r.deal_id !== dealId && r.company_id !== target.company_id && this.scopeMatches(r, target, dimensionKey));
    const ranked = candidates.map((r) => {
      const reasons: string[] = []; let similarity = 0;
      if (norm(r.deal_stage) === norm(target.stage) && norm(target.stage)) { similarity += 3; reasons.push(`同阶段：${target.stage}`); }
      if (norm(r.deal_sector) === norm(target.sector) && norm(target.sector)) { similarity += 4; reasons.push(`同行业：${target.sector}`); }
      if (similarity && norm(r.geography) === norm(target.geography) && norm(target.geography)) { similarity += 1; reasons.push(`同地域：${target.geography}`); }
      return { row: r, similarity, reasons };
    }).filter((item) => item.similarity > 0).sort((a, b) => b.similarity - a.similarity || Number(b.row.approved_at) - Number(a.row.approved_at) || String(a.row.id).localeCompare(String(b.row.id)));
    const seen = new Set<string>();
    return ranked.filter((item) => { const company = String(item.row.company_id); if (seen.has(company)) return false; seen.add(company); return true; }).slice(0, Math.max(0, Math.min(5, limit))).map((item) => ({ memory: this.dto(item.row), similarity: item.similarity, reasons: item.reasons }));
  }

  context(dealId: string, dimensionKey: string) {
    const target = this.deal(dealId); const rows = this.approvedRows(String(target.fund_id)).filter((r) => this.scopeMatches(r, target, dimensionKey));
    const fund = rows.filter((r) => r.memory_type === 'fund' && (r.deal_id == null || r.deal_id === dealId)).slice(0, 8);
    const history = rows.filter((r) => r.memory_type === 'decision' && r.company_id === target.company_id).slice(0, 3);
    const evidence = rows.filter((r) => r.memory_type === 'evidence' && r.deal_id === dealId).slice(0, 3);
    const similar = this.similar(dealId, dimensionKey, 5);
    const candidates = [...fund, ...history, ...evidence].map((r) => ({ memory: this.dto(r), reasons: [r.memory_type === 'fund' ? '已批准基金规则' : r.memory_type === 'evidence' ? '当前 Deal 的已批准来源记录' : '同公司历史人工决定'] })).concat(similar.map((item) => ({ memory: item.memory, reasons: item.reasons })));
    let chars = 0; const seen = new Set<string>();
    return candidates.filter(({ memory }) => { if (seen.has(memory.id) || chars + memory.content.length > 6000) return false; seen.add(memory.id); chars += memory.content.length; return true; }).map(({ memory, reasons }) => ({ id: memory.id, content: memory.content, memoryType: memory.memoryType, sourceRunId: memory.sourceRunId, sourceOverrideId: memory.sourceOverrideId, evidenceIds: memory.evidenceIds, reasons }));
  }

  assertRunMutable(runId: string) {
    if (this.sqlite.prepare('SELECT 1 FROM vc_module_reviews WHERE screening_run_id=? LIMIT 1').get(runId)) throw new VcImportError('vc_reviewed_run_requires_new_run', 409);
    const decided = this.sqlite.prepare('SELECT 1 FROM decision_overrides o JOIN screening_results r ON r.id=o.screening_result_id WHERE r.screening_run_id=? LIMIT 1').get(runId);
    const reviewed = this.sqlite.prepare("SELECT 1 FROM vc_memories WHERE source_run_id=? AND (reviewed_at IS NOT NULL OR approved_at IS NOT NULL) LIMIT 1").get(runId);
    if (decided || reviewed) throw new VcImportError('vc_reviewed_run_requires_new_run', 409);
  }

  private approvedRows(fundId: string) {
    return (this.sqlite.prepare("SELECT m.*,d.company_id,d.stage deal_stage,c.sector deal_sector,c.geography,c.name company_name FROM vc_memories m LEFT JOIN deals d ON d.id=m.deal_id LEFT JOIN companies c ON c.id=d.company_id WHERE m.fund_id=? AND m.status='approved' AND m.deleted_at IS NULL AND (m.deal_id IS NULL OR (d.deleted_at IS NULL AND c.deleted_at IS NULL)) ORDER BY m.approved_at DESC,m.id").all(fundId) as Row[]).filter((r) => !this.sourceIssue(r));
  }
  private scopeMatches(r: Row, target: Row, dimension?: string) { return (!dimension || !r.dimension_key || r.dimension_key === dimension) && (!r.stage || norm(r.stage) === norm(target.stage)) && (!r.sector || norm(r.sector) === norm(target.sector)); }
  private sourceIssue(r: Row): string | null {
    try {
      if (r.deal_id) this.deal(String(r.deal_id));
      this.validateEvidence(String(r.fund_id), str(r.deal_id), parse<string[]>(r.evidence_ids, []));
      if (r.memory_type === 'evidence' && !parse<string[]>(r.evidence_ids, []).length) return 'Evidence Memory 缺少原始引用';
      if (r.source_run_id) {
        const current = this.runSnapshot(String(r.source_run_id), str(r.deal_id) ?? undefined);
        const sourceDeal = this.deal(String(current.dealId));
        if (sourceDeal.fund_id !== r.fund_id) return '来源 Run 不属于当前基金';
        const old = parse<Row>(r.source_snapshot, {});
        if (old.resultId && old.resultId !== current.resultId) return '来源 Run 已刷新，请从新结果生成候选';
        const run = this.sqlite.prepare('SELECT input_evidence_ids FROM screening_runs WHERE id=?').get(r.source_run_id) as Row;
        this.validateEvidence(String(r.fund_id), String(current.dealId), parse<string[]>(run.input_evidence_ids, []));
      }
      if (r.memory_type === 'deal_history' && !r.source_run_id) return '缺少历史 Run';
      if (r.memory_type === 'decision') {
        if (!r.source_override_id) return '缺少可追溯的人工决定，请重新记录人工 override';
        const override = this.sqlite.prepare('SELECT 1 FROM decision_overrides o JOIN screening_results res ON res.id=o.screening_result_id JOIN screening_runs sr ON sr.id=res.screening_run_id WHERE o.id=? AND o.deleted_at IS NULL AND sr.deal_id=?').get(r.source_override_id, r.deal_id);
        if (!override) return '来源人工决定不可用';
        if (this.sqlite.prepare('SELECT 1 FROM decision_overrides WHERE previous_override_id=? AND deleted_at IS NULL LIMIT 1').get(r.source_override_id)) return '此人工决定已有后续修订，不再用于新筛选';
        if (this.sqlite.prepare("SELECT 1 FROM claim_conflicts WHERE deal_id=? AND status='open' LIMIT 1").get(r.deal_id)) return '来源 Deal 仍有未解决冲突，不能提升为可复用决定';
      }
      return null;
    } catch (err) { return err instanceof VcImportError ? err.code : '来源校验失败'; }
  }
  private validateEvidence(fundId: string, dealId: string | null, ids: string[]) {
    for (const id of ids) { const r = this.sqlite.prepare('SELECT d.fund_id,dm.deal_id FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id JOIN deals d ON d.id=dm.deal_id WHERE ei.id=? AND ei.disabled_at IS NULL AND dm.deleted_at IS NULL AND d.deleted_at IS NULL AND dm.ai_processing_allowed=1 AND dm.storage_allowed=1').get(id) as Row | undefined; if (!r || r.fund_id !== fundId || (dealId && r.deal_id !== dealId)) throw new VcImportError('vc_memory_evidence_invalid', 422); }
  }
  private runSnapshot(runId: string, dealId?: string): Row {
    const r = this.sqlite.prepare("SELECT sr.deal_id,sr.rubric_version_id,sr.rubric_content_hash,sr.model,res.id result_id,res.screening_score,res.evidence_coverage,res.suggested_result FROM screening_runs sr JOIN screening_results res ON res.screening_run_id=sr.id WHERE sr.id=? AND sr.status='completed' AND sr.deleted_at IS NULL").get(runId) as Row | undefined;
    if (!r || (dealId && r.deal_id !== dealId)) throw new VcImportError('vc_memory_completed_run_required', 422);
    return { runId, dealId: r.deal_id, resultId: r.result_id, rubricVersionId: r.rubric_version_id, rubricContentHash: r.rubric_content_hash, model: r.model, score: r.screening_score, coverage: r.evidence_coverage, suggestedResult: r.suggested_result };
  }
  private sourceEvidence(r: Row) { return parse<string[]>(r.evidence_ids, []).flatMap((id) => { const source = this.sqlite.prepare('SELECT ei.id,ei.quoted_text,ei.location_type,ei.location_value,ei.disabled_at,sv.version,dm.title,dm.deal_id FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id JOIN deals d ON d.id=dm.deal_id WHERE ei.id=? AND d.fund_id=? AND ( ? IS NULL OR dm.deal_id=? )').get(id, r.fund_id, r.deal_id, r.deal_id) as Row | undefined; return source ? [{ id: String(source.id), quote: String(source.quoted_text), materialTitle: String(source.title), version: Number(source.version), locationType: String(source.location_type), locationValue: String(source.location_value), disabled: source.disabled_at != null }] : []; }); }
  private dto(r: Row) { const issue = this.sourceIssue(r); return { id: String(r.id), fundId: String(r.fund_id), dealId: str(r.deal_id), companyName: str(r.company_name), memoryType: r.memory_type as MemoryType, content: String(r.content), status: r.status as MemoryStatus, dimensionKey: str(r.dimension_key), stage: str(r.stage), sector: str(r.sector), sourceRunId: str(r.source_run_id), sourceOverrideId: str(r.source_override_id), evidenceIds: parse<string[]>(r.evidence_ids, []), evidenceRelationship: String(r.evidence_relationship), sourceSnapshot: parse<Row>(r.source_snapshot, {}), supersedesId: str(r.supersedes_id), replacedById: str(r.replaced_by_id), reviewedBy: str(r.reviewed_by), approvedBy: str(r.approved_by), reviewedAt: iso(r.reviewed_at), approvedAt: iso(r.approved_at), createdBy: String(r.created_by), createdAt: iso(r.created_at)!, deletedAt: iso(r.deleted_at), sourceValid: issue === null, sourceIssue: issue }; }
  private row(id: string): Row { const row = this.sqlite.prepare('SELECT m.*,c.name company_name FROM vc_memories m LEFT JOIN deals d ON d.id=m.deal_id LEFT JOIN companies c ON c.id=d.company_id WHERE m.id=?').get(id) as Row | undefined; if (!row) throw new VcImportError('vc_memory_not_found', 404); return row; }
  private deal(id: string): Row { const r = this.sqlite.prepare('SELECT d.*,c.name,c.sector,c.geography FROM deals d JOIN companies c ON c.id=d.company_id WHERE d.id=? AND d.deleted_at IS NULL AND c.deleted_at IS NULL').get(id) as Row | undefined; if (!r) throw new VcImportError('vc_deal_not_found', 404); return r; }
  private defaultFund(): string { const f = this.sqlite.prepare('SELECT id FROM funds WHERE deleted_at IS NULL ORDER BY created_at,id LIMIT 1').get() as { id: string } | undefined; if (!f) throw new VcImportError('vc_fund_not_found', 404); return f.id; }
  private assertHuman(actor: string) { if (!actor.trim() || /^(system|agent|screening-agent)$/i.test(actor.trim())) throw new VcImportError('vc_memory_human_review_required', 403); }
  private assertReplacement(old: Row, next: Row) { if (old.status !== 'approved' || old.deleted_at != null || ['fund_id','deal_id','memory_type','dimension_key','stage','sector'].some((key) => (old[key] ?? null) !== (next[key] ?? null))) throw new VcImportError('vc_memory_replacement_scope_invalid', 409); }
  private audit(r: Row, actor: string, action: string, before: unknown, after: unknown, reason: string, now: number) { this.sqlite.prepare('INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), r.fund_id, r.deal_id, actor, action, 'vc_memory', r.id, before == null ? null : json(before), json(after), reason.trim(), now, now, now); }
}
