import { memoSourceMatches } from "../../../../shared/memo-source.js";
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { isPublicLead } from './extraction-source.js';
import { VcImportError } from './import-service.js';
import { VcInstitutionalMemoryService } from './institutional-memory-service.js';
import type { ModuleReview, ModuleReviewInput, ReportDto, ReportInput, ReportSnapshot, ReviewedCriterion } from './report-types.js';
type Row = Record<string, any>;
function memoSource(row: Row) {
  return {
    id: row.id, sourceVersionId: row.source_version_id, blockIndex: row.block_index, quotedText: row.quoted_text,
    locationType: row.location_type, locationValue: row.location_value, supersedesId: row.supersedes_id,
    locatorMetadata: row.locator_metadata ? JSON.parse(row.locator_metadata) : {},
  };
}
const parse = <T>(v: string): T => JSON.parse(v) as T;
const dimensions = ['team','problem','market','product','traction','business_gtm','competition_moat','financing_deal'];
const round = (n: number) => Math.round(n * 100) / 100;

/** Review revisions and reports are append-only. Original AI scores are never updated. */
export class VcReportService {
  constructor(private readonly sqlite: Database.Database) {}
  private source(runId: string) {
    const run = this.sqlite.prepare("SELECT sr.*,r.id result_id,r.screening_score,r.evidence_coverage,r.suggested_result,r.fund_fit,d.fund_id,d.stage,c.name company_name,rv.version rubric_version FROM screening_runs sr JOIN screening_results r ON r.screening_run_id=sr.id JOIN deals d ON d.id=sr.deal_id JOIN companies c ON c.id=d.company_id JOIN rubric_versions rv ON rv.id=sr.rubric_version_id WHERE sr.id=? AND sr.status='completed' AND sr.deleted_at IS NULL AND d.deleted_at IS NULL AND c.deleted_at IS NULL").get(runId) as Row | undefined;
    if (!run) throw new VcImportError('vc_report_completed_run_required', 422);
    const criteria = (this.sqlite.prepare('SELECT * FROM dimension_scores WHERE screening_run_id=? ORDER BY dimension_key,criterion_key').all(runId) as Row[]).map((r): ReviewedCriterion => {
      const s = parse<Row>(r.criterion_snapshot);
      return { criterionKey: r.criterion_key, dimensionKey: r.dimension_key, label: s.label ?? r.criterion_key, weightBps: s.weightBps, originalScore: r.raw_score, score: r.raw_score, rationale: r.rationale, evidenceIds: parse<string[]>(r.evidence_ids) };
    });
    if (dimensions.some((d) => !criteria.some((c) => c.dimensionKey === d)) || criteria.some((c) => !Number.isInteger(c.weightBps) || c.weightBps < 0) || criteria.reduce((s,c) => s+c.weightBps, 0) !== 10000) throw new VcImportError('vc_report_criterion_snapshot_incomplete', 422);
    return { run, criteria };
  }
  reviewState(runId: string) {
    const { run, criteria } = this.source(runId);
    const history = (this.sqlite.prepare('SELECT * FROM vc_module_reviews WHERE screening_run_id=? ORDER BY created_at DESC,rowid DESC').all(runId) as Row[]).map((r) => this.reviewDto(r));
    const latest = dimensions.flatMap((dimension) => { const r = history.find((r) => r.dimensionKey === dimension); return r ? [r] : []; });
    return { runId, sourceResultId: String(run.result_id), criteria, latest, history, dimensions };
  }
  review(runId: string, input: ModuleReviewInput, actor = 'local-user'): ModuleReview {
    if (!input.reason.trim() || input.reason.length > 4000 || !dimensions.includes(input.dimensionKey) || !['approve','edit','flag'].includes(input.action)) throw new VcImportError('vc_report_review_invalid', 422);
    return this.sqlite.transaction(() => {
      const state = this.reviewState(runId), previous = state.latest.find((m) => m.dimensionKey === input.dimensionKey);
      if ((previous?.id ?? null) !== input.expectedReviewId) throw new VcImportError('vc_report_review_stale_reload', 409);
      let criteria = state.criteria.filter((c) => c.dimensionKey === input.dimensionKey);
      if (input.action === 'edit') {
        if (!input.criteria || input.criteria.length !== criteria.length || new Set(input.criteria.map((c) => c.criterionKey)).size !== criteria.length) throw new VcImportError('vc_report_edit_criteria_required', 422);
        criteria = criteria.map((original) => {
          const edit = input.criteria!.find((c) => c.criterionKey === original.criterionKey);
          if (!edit || !(edit.score === null || Number.isInteger(edit.score) && edit.score >= 0 && edit.score <= 4) || !edit.rationale.trim() || edit.rationale.length > 4000) throw new VcImportError('vc_report_score_reason_invalid', 422);
          return { ...original, score: edit.score, rationale: edit.rationale.trim(), evidenceIds: [...new Set(edit.evidenceIds)] };
        });
      } else if (input.criteria?.length) throw new VcImportError('vc_report_approve_cannot_edit', 422);
      const { run } = this.source(runId);
      if (input.action !== 'flag') this.validateCriteria(run.deal_id, criteria);
      const review: ModuleReview = { id: randomUUID(), runId, dimensionKey: input.dimensionKey, action: input.action, reason: input.reason.trim(), criteria, version: (previous?.version ?? 0) + 1, sourceResultId: state.sourceResultId, reviewer: actor, createdAt: new Date().toISOString() };
      this.sqlite.prepare('INSERT INTO vc_module_reviews(id,screening_run_id,dimension_key,version,action,reason,criterion_snapshot,source_result_id,reviewer,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(review.id, runId, review.dimensionKey, review.version, review.action, review.reason, JSON.stringify(criteria), state.sourceResultId, actor, Date.parse(review.createdAt));
      this.audit(run, actor, 'report.module_reviewed', review.id, { previousReviewId: previous?.id ?? null, ...review });
      return review;
    })();
  }
  create(runId: string, input: ReportInput, actor = 'local-user'): ReportDto {
    const requestHash = createHash('sha256').update(JSON.stringify({ runId,input,actor })).digest('hex');
    const existing = this.sqlite.prepare('SELECT id,screening_run_id,request_hash FROM vc_screening_reports WHERE request_id=?').get(input.requestId) as Row | undefined;
    if (existing) { if (existing.screening_run_id !== runId || existing.request_hash !== requestHash) throw new VcImportError('vc_report_request_conflict', 409); return this.get(existing.id); }
    if (!input.decisionReason.trim() || input.decisionReason.length > 4000 || !['reject','watch','watch_requires_review','proceed'].includes(input.finalDecision) || !input.nextActions.trim() || ['support','against','unknowns','conflicts','nextActions'].some((k) => String(input[k as keyof ReportInput]).length > 280)) throw new VcImportError('vc_report_summary_invalid', 422);
    return this.sqlite.transaction(() => {
      const { run } = this.source(runId), state = this.reviewState(runId);
      if (state.latest.length !== 8 || state.latest.some((m) => m.action === 'flag' || m.sourceResultId !== state.sourceResultId)) throw new VcImportError('vc_report_all_modules_review_required', 409);
      if (input.reviewIds.length !== 8 || new Set(input.reviewIds).size !== 8 || state.latest.some((m) => !input.reviewIds.includes(m.id))) throw new VcImportError('vc_report_review_stale_reload', 409);
      const criteria = state.latest.flatMap((m) => m.criteria); this.validateCriteria(run.deal_id, criteria);
      const conflictRows = this.sqlite.prepare("SELECT DISTINCT cc.id conflict_id,cel.evidence_item_id FROM claim_conflicts cc JOIN claim_conflict_members cm ON cm.conflict_id=cc.id JOIN claims c ON c.id=cm.claim_id JOIN claim_evidence_links cel ON cel.claim_id=c.id WHERE cc.deal_id=? AND c.deal_id=cc.deal_id AND cc.status='open' AND cel.deleted_at IS NULL AND cel.relationship<>'context' ORDER BY cc.id,cel.evidence_item_id").all(run.deal_id) as Row[];
      const ids = [...new Set([...criteria.flatMap((c) => c.evidenceIds), ...input.evidenceIds, ...conflictRows.map((r) => String(r.evidence_item_id))])];
      // A citation collected for another criterion or an open conflict is not
      // an endorsement of the reviewer's summary. Require its own sources.
      const disputed = new Set(conflictRows.map(row => String(row.evidence_item_id)));
      if ((input.support.trim() || input.against.trim()) && !input.evidenceIds.length) throw new VcImportError('vc_report_summary_citation_required', 422);
      const citations = ids.map((id, i) => this.citation(run.deal_id, id, i));
      if (input.finalDecision === 'proceed' || input.finalDecision === 'reject') {
        const support = [...input.evidenceIds, ...criteria.filter(c => c.score !== null).flatMap(c => c.evidenceIds)];
        if (!support.length || support.some(id => disputed.has(id)))
          throw new VcImportError('vc_report_decision_evidence_review_required', 422);
      }
      const overridden = new VcInstitutionalMemoryService(this.sqlite).recordOverride(runId, { result: input.finalDecision, reason: input.decisionReason, evidenceIds: ids, actor, promoteToMemory: false });
      const version = (this.sqlite.prepare('SELECT COALESCE(MAX(version),0)+1 n FROM vc_screening_reports WHERE deal_id=?').get(run.deal_id) as { n: number }).n;
      const scored = criteria.filter((c) => c.score !== null), scoredWeight = scored.reduce((s,c) => s+c.weightBps, 0);
      const openConflicts = (this.sqlite.prepare("SELECT id,summary FROM claim_conflicts WHERE deal_id=? AND status='open' ORDER BY id").all(run.deal_id) as Row[]).map((r) => ({ id: String(r.id), summary: String(r.summary), evidenceIds: conflictRows.filter((c) => c.conflict_id === r.id).map((c) => String(c.evidence_item_id)) }));
      const missing = (this.sqlite.prepare("SELECT dimension_key,reason FROM missing_information WHERE deal_id=? AND rubric_version_id=? AND status='unknown' ORDER BY dimension_key").all(run.deal_id,run.rubric_version_id) as Row[]).map((r) => ({ dimensionKey: String(r.dimension_key), reason: String(r.reason) }));
      const snapshot: ReportSnapshot = {
        id: randomUUID(), version, generatedAt: new Date().toISOString(), reviewer: actor, companyName: run.company_name, dealId: run.deal_id, stage: run.stage,
        runId, sourceResultId: run.result_id, model: run.model ?? 'Unknown', rubricVersionId: run.rubric_version_id, rubricVersion: run.rubric_version, rubricContentHash: run.rubric_content_hash ?? '',
        originalScore: run.screening_score, originalCoverage: run.evidence_coverage, reviewedScore: scoredWeight ? round(scored.reduce((s,c) => s+c.score!/4*c.weightBps, 0)/scoredWeight*100) : null,
        reviewedCoverage: round(criteria.filter((c) => c.evidenceIds.length > 0).reduce((s,c) => s+c.weightBps, 0)/100), fundFit: run.fund_fit,
        aiSuggestion: run.suggested_result, finalDecision: input.finalDecision, decisionReason: input.decisionReason.trim(), decisionOverrideId: overridden.id,
        support: input.support.trim(), against: input.against.trim(), unknowns: input.unknowns.trim(), conflicts: input.conflicts.trim(), nextActions: input.nextActions.trim(),
        modules: state.latest, citations, openConflicts, missing,
        sourceWarnings: [
          ...(String(run.model).startsWith('local-') || run.model === 'seed-fixture' ? ['本机规则演示 / 样例，不是外部模型质量验证。'] : []),
          ...(openConflicts.length ? [openConflicts.length + ' 项未解决冲突，详见附录。'] : []),
          ...(criteria.some((c) => c.score === null) ? [criteria.filter((c) => c.score === null).length + ' 项人工复核后仍为 Unknown。'] : []),
          ...(run.fund_fit !== 'pass' ? ['Fund Fit: ' + run.fund_fit + '；人工决定不改变原硬门槛判断。'] : []),
          ...(this.sqlite.prepare("SELECT 1 FROM screening_module_runs WHERE screening_run_id=? AND status<>'completed' LIMIT 1").get(runId) ? ['原运行存在未完成模块；人工复核不是模型成功执行的证明。'] : []),
        ],
      };
      const serialized = JSON.stringify(snapshot), hash = createHash('sha256').update(serialized).digest('hex');
      this.sqlite.prepare('INSERT INTO vc_screening_reports(id,deal_id,screening_run_id,decision_override_id,version,request_id,request_hash,snapshot,content_hash,reviewer,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(snapshot.id, snapshot.dealId, runId, overridden.id, version, input.requestId, requestHash, serialized, hash, actor, Date.parse(snapshot.generatedAt));
      this.audit(run, actor, 'report.finalized', snapshot.id, { version, contentHash: hash, reviewIds: input.reviewIds, decisionOverrideId: overridden.id });
      return this.get(snapshot.id);
    })();
  }
  list(dealId: string) {
    return (this.sqlite.prepare('SELECT id,version,screening_run_id,reviewer,created_at,content_hash FROM vc_screening_reports WHERE deal_id=? ORDER BY version DESC').all(dealId) as Row[]).map((r) => ({ id: String(r.id), version: Number(r.version), runId: String(r.screening_run_id), reviewer: String(r.reviewer), createdAt: new Date(r.created_at).toISOString(), contentHash: String(r.content_hash) }));
  }
  get(id: string): ReportDto {
    const r = this.sqlite.prepare('SELECT * FROM vc_screening_reports WHERE id=?').get(id) as Row | undefined;
    if (!r) throw new VcImportError('vc_report_not_found', 404);
    if (createHash('sha256').update(r.snapshot).digest('hex') !== r.content_hash) throw new VcImportError('vc_report_snapshot_integrity_failed', 409);
    const snapshot = parse<ReportSnapshot>(r.snapshot), warnings: string[] = [];
    snapshot.citations.forEach((c,i) => { try { const current = this.citation(snapshot.dealId,c.id,i); if (current.contentHash !== c.contentHash) warnings.push(c.label + ' 当前来源内容与历史快照不同。'); } catch { warnings.push(c.label + ' 当前已不可用；原报告为历史快照。'); } });
    if (snapshot.modules.some((m) => this.sqlite.prepare('SELECT 1 FROM vc_module_reviews WHERE screening_run_id=? AND dimension_key=? AND version>? LIMIT 1').get(snapshot.runId,m.dimensionKey,m.version))) warnings.push('模块审核已有后续版本；此报告保留原定稿时的审核快照。');
    if (this.sqlite.prepare('SELECT 1 FROM decision_overrides WHERE previous_override_id=? LIMIT 1').get(snapshot.decisionOverrideId)) warnings.push('人工决定已有后续修订；此报告不是当前最终决定。');
    const latest = this.list(snapshot.dealId)[0]; if (latest && latest.id !== id) warnings.push('已有更新报告版本 v' + latest.version + '。');
    return { id, version: snapshot.version, contentHash: r.content_hash, snapshot, warnings };
  }
  private validateCriteria(dealId: string, criteria: ReviewedCriterion[]) {
    for (const c of criteria) {
      if (c.score !== null && !c.evidenceIds.length) throw new VcImportError('vc_report_score_citation_required', 422);
      c.evidenceIds.forEach((id,i) => this.citation(dealId,id,i));
    }
  }
  private citation(dealId: string, id: string, index: number): ReportSnapshot['citations'][number] {
    const e = this.sqlite.prepare('SELECT ei.*,sv.version,dm.title,dm.source_kind FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id JOIN deals d ON d.id=dm.deal_id WHERE ei.id=? AND dm.deal_id=? AND ei.disabled_at IS NULL AND dm.deleted_at IS NULL AND d.deleted_at IS NULL AND dm.ai_processing_allowed=1 AND dm.storage_allowed=1 AND sv.version=dm.current_version').get(id,dealId) as Row | undefined;
    if (!e || isPublicLead(e.source_kind, e.evidence_type) || e.evidence_type === 'analyst_note' || !e.title?.trim() ||
        !memoSourceMatches(memoSource(e), previousId => {
          const row = this.sqlite.prepare('SELECT * FROM evidence_items WHERE id=? AND source_version_id=?').get(previousId, e.source_version_id) as Row | undefined;
          return row ? memoSource(row) : undefined;
        })) throw new VcImportError('vc_report_evidence_unavailable', 422, { evidenceId: id });
    return { id, label: 'E'+(index+1), quote: e.quoted_text, sourceVersionId: e.source_version_id, version: e.version, materialTitle: e.title, locationType: e.location_type, locationValue: e.location_value, contentHash: e.content_hash };
  }
  private reviewDto(r: Row): ModuleReview { return { id: r.id, runId: r.screening_run_id, dimensionKey: r.dimension_key, version: r.version, action: r.action, reason: r.reason, criteria: parse(r.criterion_snapshot), sourceResultId: r.source_result_id, reviewer: r.reviewer, createdAt: new Date(r.created_at).toISOString() }; }
  private audit(run: Row, actor: string, action: string, id: string, value: unknown) { const now = Date.now(); this.sqlite.prepare('INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),run.fund_id,run.deal_id,actor,action,'screening_report',id,JSON.stringify(value),now,now,now); }
}
