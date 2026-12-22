import { calendarSpan } from "./statement-claims.js";
import { originalTransaction } from "./transaction-terms.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { VcImportError } from "./import-service.js";
import type { VcScreeningRepository } from "./repository.js";
import { reportedStep, type VcClaimService } from "./claim-service.js";
import type { VcEvidenceService } from "./evidence-service.js";
import {
  explainSuggestion, MIN_COVERAGE_FOR_REJECT, MIN_COVERAGE_FOR_PROCEED, MIN_SCORE_FOR_PROCEED, type ReviewContext,
} from "./rubric-service.js";

type Row = Record<string, unknown>;
function read<T>(value: unknown, fallback: T): T { try { return typeof value === "string" ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
const numberOrNull = (value: unknown): number | null => value == null ? null : Number(value);
const textOrNull = (value: unknown): string | null => value == null ? null : String(value);

/** Read models only: comparing versions must never invoke an Agent or recalculate historical scores. */
export class VcCompanyWorkspaceService {
  constructor(private readonly sqlite: Database.Database, private readonly repository: VcScreeningRepository, private readonly claims: VcClaimService, private readonly evidence: VcEvidenceService) {}

  dashboard(dealId?: string) {
    // Loading a detail view must not calculate every other company's scores.
    // Prepare each statement only once per list, even for a long pipeline.
    const statements = new Map<string, Database.Statement>();
    const query = (sql: string) => {
      let stmt = statements.get(sql);
      if (!stmt) { stmt = this.sqlite.prepare(sql); statements.set(sql, stmt); }
      return stmt;
    };
    return this.repository.listDeals(dealId).map((deal) => {
      const run = query("SELECT sr.id,sr.model,sr.created_at,rv.status rubric_status FROM screening_runs sr JOIN rubric_versions rv ON rv.id=sr.rubric_version_id WHERE sr.deal_id=? AND sr.status='completed' AND sr.deleted_at IS NULL ORDER BY sr.completed_at DESC,sr.id DESC LIMIT 1").get(deal.id) as { id: string; model: string | null; created_at: number; rubric_status: string } | undefined;
      const count = (sql: string, id: string) => (query(sql).get(id) as { n: number }).n;
      // The last successful score remains in history. Do not present it as a
      // current investment signal after a blocked refresh or a status edit.
      const blocked = query(`SELECT 1 FROM screening_runs sr JOIN screening_module_runs sm ON sm.screening_run_id=sr.id
        WHERE sr.deal_id=? AND sr.deleted_at IS NULL AND sr.status='failed' AND sr.created_at>=?
          AND sm.error_code IN ('vc_screening_business_mismatch','vc_screening_evidence_changed') LIMIT 1`)
        .get(deal.id,run?.created_at??0);
      const changed = run && query(`SELECT 1 FROM screening_module_runs sm,
          json_each(CASE WHEN json_valid(sm.input_snapshot) THEN sm.input_snapshot ELSE '{}' END,'$.evidence') j
        LEFT JOIN evidence_items ei ON ei.id=json_extract(j.value,'$.id')
        LEFT JOIN source_versions sv ON sv.id=ei.source_version_id
        LEFT JOIN deal_materials dm ON dm.id=sv.deal_material_id
        WHERE sm.screening_run_id=? AND sm.status='completed' AND json_extract(j.value,'$.quotedText') IS NOT NULL
          AND (ei.id IS NULL OR ei.disabled_at IS NOT NULL OR ei.quoted_text<>json_extract(j.value,'$.quotedText')
            OR dm.deleted_at IS NOT NULL OR dm.current_version<>sv.version OR dm.deal_id<>?
            OR dm.ai_processing_allowed=0 OR dm.storage_allowed=0 OR dm.processing_status<>'ready') LIMIT 1`).get(run.id,deal.id);
      const staleCitations = run ? (query("SELECT COUNT(DISTINCT j.value) n FROM dimension_scores ds JOIN json_each(ds.evidence_ids) j LEFT JOIN evidence_items ei ON ei.id=j.value LEFT JOIN source_versions sv ON sv.id=ei.source_version_id LEFT JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE ds.screening_run_id=? AND (ei.id IS NULL OR ei.disabled_at IS NOT NULL OR dm.deleted_at IS NOT NULL OR dm.current_version<>sv.version OR dm.ai_processing_allowed=0 OR dm.storage_allowed=0 OR dm.processing_status<>'ready' OR dm.deal_id<>?)").get(run.id, deal.id) as { n: number }).n : 0;
      if (changed || blocked || staleCitations) {
        const reason = changed || staleCitations ? "初筛引用失效或材料已更新，请重新核对" : "最新初筛未通过业务核验，请核对原文";
        return { ...deal, screeningScore:null, evidenceCoverage:null, fundFit:"unknown" as const,
          suggestedResult:"watch_requires_review" as const, mandateStale:false, latestRunId:null, model:null,
          unknownCount:0, incompleteModules:0, openConflicts:count("SELECT COUNT(*) n FROM claim_conflicts WHERE deal_id=? AND status='open'",deal.id),
          spikes:[],dealBreakers:[],isOutlierSpike:false,attention:[reason],redFlags:[],suggestionReason:reason };
      }
      const unknownCount = run ? count("SELECT COUNT(*) n FROM dimension_scores WHERE screening_run_id=? AND raw_score IS NULL", run.id) : 0;
      const incompleteModules = run ? count("SELECT COUNT(*) n FROM screening_module_runs WHERE screening_run_id=? AND status<>'completed'", run.id) : 0;
      const openConflicts = count("SELECT COUNT(*) n FROM claim_conflicts WHERE deal_id=? AND status='open'", deal.id);
      const result = run ? query("SELECT critical_risk_count n,computation_snapshot snapshot FROM screening_results WHERE screening_run_id=?").get(run.id) as { n: number; snapshot: string } | undefined : undefined;
      const redFlags = run ? [...new Set((query("SELECT output_json FROM screening_module_runs WHERE screening_run_id=? AND status='completed'").all(run.id) as Array<{ output_json: string | null }>).flatMap((item) => read<{ criticalRisks?: string[] }>(item.output_json, {}).criticalRisks ?? []).map((risk) => risk.trim())
        // Conflicts are counted live below; the offline run repeats one line per conflicting claim.
        .filter((risk) => risk && !risk.startsWith("Unresolved conflict:")))] : [];
      // Manual evaluations may record a count without module-generated labels.
      const risks = run?.model === "manual-rubric-engine" ? result?.n ?? 0 : redFlags.length;
      const snapshot = read<{ decisionRule?: string; scoredCoverage?: number; reviewContext?: ReviewContext }>(result?.snapshot, {});
      // The offline rules score which kind of evidence exists, not the company, so they never yield a proceed/reject call.
      const offline = /^local-evidence-constrained-v1(?:\s*·\s*回测导入)?$/.test(run?.model?.trim() ?? "") && deal.suggestedResult !== null && deal.fundFit !== "fail";
      const mandateStale = !!run && (run.rubric_status === "superseded" ||
        Boolean(query("SELECT 1 FROM audit_events WHERE deal_id=? AND action='deal.check_size_updated' AND occurred_at>? LIMIT 1")
          .get(deal.id, run.created_at)));
      const latest = query("SELECT status FROM screening_runs WHERE deal_id=? AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1").get(deal.id) as { status: string } | undefined;
      // Power-Law Spike & Deal-Breaker detection: surface extreme 4/4 outliers so weighted averages never bury spiky unicorns.
      const runScores = run
        ? (query("SELECT criterion_key,dimension_key,raw_score,criterion_snapshot,json_array_length(evidence_ids) citations FROM dimension_scores WHERE screening_run_id=?").all(run.id) as Array<{ criterion_key: string; dimension_key: string; raw_score: number | null; criterion_snapshot: string; citations: number }>)
        : [];
      // Legacy results keep their historical decision. Do not promote one in
      // the current queue if its supporting scores were sparse or disputed.
      const scoredCoverage = !run || offline ? null : snapshot.scoredCoverage ?? Math.round(runScores.reduce((sum, row) =>
        sum + (row.raw_score !== null && row.citations ? read<{weightBps?:number}>(row.criterion_snapshot,{}).weightBps ?? 0 : 0), 0)) / 100;
      const review = snapshot.reviewContext;
      const hold = !offline && deal.fundFit !== "fail" && run && (
        openConflicts ? `${openConflicts} 项证据冲突尚未解决，请先核对原文` :
        incompleteModules ? `${incompleteModules} 个模块未完成，请补跑后复核` :
        review?.disputed ? "初筛中出现相互矛盾的证据，请核对后重新评分" :
        review?.openConflicts ? "评分时存在证据冲突，请按核实后的材料重新评分" : null
      );
      const thin = scoredCoverage != null && deal.fundFit !== "fail" &&
        (scoredCoverage < MIN_COVERAGE_FOR_REJECT || (scoredCoverage < MIN_COVERAGE_FOR_PROCEED && (deal.screeningScore ?? 0) >= MIN_SCORE_FOR_PROCEED));
      const suggestedResult = mandateStale ? "watch_requires_review" as const : offline ? "watch" as const :
        hold ? "watch_requires_review" as const : thin ? ((scoredCoverage ?? 0) < MIN_COVERAGE_FOR_REJECT ? "watch" as const : "watch_requires_review" as const) :
        deal.suggestedResult;
      const suggestionReason = mandateStale ? "基金规则或拟投金额已更新，需重新核对" :
        offline ? "离线规则只核对材料。投资结论需接入模型重跑或由人工评估。" :
        hold || (thin ? `有证据支持的评分仅覆盖 ${scoredCoverage}% 的权重，请补充材料后重评` :
          explainSuggestion({ suggestedResult, fundFit: deal.fundFit, screeningScore: deal.screeningScore,
            scoredCoverage, criticalRiskCount: risks, decisionRule: snapshot.decisionRule ?? "v1" }));
      // Preserve the historical calculation for replay. A single cited score
      // must not put a company at the top or bottom of the live ranking.
      const withhold = mandateStale || !!hold || thin;
      const currentRatings = !withhold && !offline ? runScores.filter(s=>s.citations > 0) : [];
      const spikes = currentRatings
        .filter((s) => s.raw_score === 4)
        .map((s) => ({ criterionKey: s.criterion_key, dimensionKey: s.dimension_key, label: read<{ label?: string }>(s.criterion_snapshot, {}).label ?? s.criterion_key }));
      const dealBreakers = currentRatings
        .filter((s) => s.raw_score === 0)
        .map((s) => ({ criterionKey: s.criterion_key, dimensionKey: s.dimension_key, label: read<{ label?: string }>(s.criterion_snapshot, {}).label ?? s.criterion_key }));
      const isOutlierSpike = !mandateStale && !hold && !thin && !risks && deal.fundFit !== "fail" && spikes.length >= 2 && dealBreakers.length === 0;
      const attention = [!run ? "尚未完成筛选" : null, unknownCount ? `${unknownCount} 项评分 Unknown` : null, incompleteModules ? `${incompleteModules} 个模块未完成` : null, openConflicts ? `${openConflicts} 项当前证据冲突` : null, deal.evidenceCoverage != null && deal.evidenceCoverage < 65 ? "证据覆盖不足 65%" : null, mandateStale ? "基金匹配待更新" : deal.fundFit === "fail" ? "Fund Fit 不匹配" : null, latest && latest.status !== "completed" ? `最近运行：${latest.status}` : null].filter((item): item is string => item !== null);
      if (risks) attention.push(`${risks} 项已记录关键风险`);
      return { ...deal, ...(mandateStale ? { fundFit: "unknown" as const } : {}), ...(withhold ? {screeningScore:null} : {}), suggestedResult, scoredCoverage, mandateStale, latestRunId: run?.id ?? null, model: run?.model ?? null, unknownCount, incompleteModules, openConflicts, spikes, dealBreakers, isOutlierSpike, attention, redFlags, suggestionReason };
    });
  }

  /** Dated facts can appear in the brief without becoming annual model inputs.
   * Do not collapse a quarter, year-to-date total or parent attribution into another scope. */
  private supportedFacts(dealId: string) {
    type Fact = { metric: string; period: string; amount: number; unit: string; evidenceId: string };
    const rows = this.sqlite.prepare(`
      SELECT c.metric_key metric, c.period_label period, c.normalized_value_numeric amount,
        c.normalized_unit unit, ei.id evidenceId, ei.quoted_text quote, sv.id source
      FROM claims c JOIN claim_evidence_links l ON c.id=l.claim_id JOIN evidence_items ei ON l.evidence_item_id=ei.id
        JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON sv.deal_material_id=dm.id
      WHERE c.deal_id=? AND dm.deal_id=c.deal_id AND dm.deleted_at IS NULL AND c.deleted_at IS NULL
        AND c.disabled_at IS NULL AND l.deleted_at IS NULL AND ei.disabled_at IS NULL AND dm.current_version=sv.version AND l.relationship='supports'
        AND c.claim_type NOT IN ('inference','analyst_note') AND c.normalized_value_numeric IS NOT NULL
        AND c.metric_key IN ('revenue','net_income','net_income_parent','net_income_adjusted','gross_margin',
                             'customer_count','net_revenue_retention','churn')
      ORDER BY ei.block_index, c.id`).all(dealId) as (Fact & { quote: string; source: string })[];
    // Quote only unambiguous observations. Don't reparse a paragraph after
    // extraction rejected a ranking, a bound or an individual product segment.
    const operatingFacts: Fact[] = [];
    for (const key of ["gross_margin","customer_count","net_revenue_retention","churn","revenue"]) {
      const hits = rows.filter(r=>r.metric === key);
      const hit = hits[0];
      if (!hit || hits.some(r=>r.unit!==hit.unit || r.amount!==hit.amount || r.period!==hit.period)) continue;
      if (key === "customer_count" ? hit.unit!=="count" || !Number.isInteger(hit.amount) || hit.amount<0
        : key === "revenue" ? !/^(CNY|USD|EUR|GBP|SGD)$/.test(hit.unit) : hit.unit!=="percent") continue;
      const {metric,period,amount,unit,evidenceId} = hit;
      operatingFacts.push({metric,period,amount,unit,evidenceId});
    }
    const buckets = new Map<string, typeof rows>();
    const printedSpans=new Set(rows.map(r=>r.period));
    for (const r of rows) {
      if (!/^(?:FY)?20\d\d(?:-Q[1-4]|-YTD(?:03|06|09)|-(?:0[1-9]|1[0-2])-(?:3|6|9|12)M|-FY)?$/.test(r.period)) continue;
      if (r.metric === "gross_margin" ? r.unit !== "percent" : !/^(CNY|USD|EUR|GBP|SGD)$/.test(r.unit)) continue;
      // A fiscal quarter needs its own reporting calendar. Never relabel
      // it as a calendar quarter in this date-based summary.
      if(/^FY20\d\d-/.test(r.period))continue;
      const span=calendarSpan(r.period);
      if(printedSpans.has(span))r.period=span;
      r.period = r.period.replace(/^FY(?=20\d\d$)|-FY$/g, "");
      const key = r.metric + "|" + r.period;
      const bucket = buckets.get(key) ?? [];
      bucket.push(r);
      buckets.set(key, bucket);
    }
    const year = Math.max(0,...[...buckets.keys()].filter(k=>k.startsWith("revenue|")).map(k=>Number(k.slice(8,12))));
    const facts: Fact[] = [];
    for (const bucket of buckets.values()) {
      const ranked = bucket.map(r => ({ r, step: reportedStep(r.quote,r.amount) })).sort((a,b)=>a.step-b.step);
      const first = ranked[0]!;
      const { metric,period,amount,unit,evidenceId,source } = first.r;
      if (Number(period.slice(0,4)) !== year) continue;
      if (ranked.some(({r, step}) => r.unit !== unit || (r.amount !== amount &&
        (r.source !== source || step === first.step || Math.abs(r.amount-amount)>step/2)))) continue;
      facts.push({ metric, period, amount, unit, evidenceId });
    }
    // Order partial disclosures by end month first, then prefer the longer
    // span at that same date. A prior YTD total must not mask a newer quarter.
    const endMonth = (p: string) => p.includes("YTD") ? Number(p.slice(-2))
      : p.includes("-Q") ? Number(p.slice(-1))*3 : Number(p.slice(5,7));
    const rank = (p: string) => p.length === 4 ? 200 : endMonth(p)*10 +
      (/-12M$/.test(p) ? 2 : p.includes("YTD") || /-[69]M$/.test(p) ? 1 : 0);
    // Choose the period before suppressing disputed figures. A disagreement
    // about revenue must not displace this year's profit or gross margin.
    const periods = [...buckets.keys()].filter(k=>k.startsWith("revenue|"+year)).map(k=>k.slice(8)).sort((a,b)=>rank(b)-rank(a));
    const active = periods[0];
    if (!active) return { filingFacts: [], operatingFacts };
    const keys = ["revenue","net_income_parent","net_income","net_income_adjusted","gross_margin"];
    const main = facts.filter(f=>f.period===active).sort((a,b)=>keys.indexOf(a.metric)-keys.indexOf(b.metric));
    // Include the separately reported quarter with partial totals; do not add it to the cumulative figure.
    const q = periods.find(p => /-Q[1-4]$|-3M$/.test(p) && endMonth(p) === endMonth(active));
    const quarter = active.length > 4 && q && q !== active ? facts.filter(f=>f.period===q && f.metric==="revenue") : [];
    return { filingFacts: [...main, ...quarter], operatingFacts };
  }

  /** Only display dated, supported MRR observations in one currency. A conflict or
   * currency switch requires review and must not be plotted as a change in sales. */
  private mrrHistory(dealId: string) {
    type Point = { period: string; amount: number; currency: string; evidenceId: string };
    const rows = this.sqlite.prepare(`SELECT c.period_label period,c.normalized_value_numeric amount,c.normalized_unit unit,ei.id evidenceId
      FROM claims c JOIN claim_evidence_links l ON c.id=l.claim_id JOIN evidence_items ei ON l.evidence_item_id=ei.id
      JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON sv.deal_material_id=dm.id
      WHERE c.deal_id=? AND dm.deal_id=c.deal_id AND dm.deleted_at IS NULL AND c.deleted_at IS NULL
        AND c.disabled_at IS NULL AND l.deleted_at IS NULL AND ei.disabled_at IS NULL AND dm.current_version=sv.version AND l.relationship='supports'
        AND c.metric_key='mrr' AND c.claim_type<>'inference' AND c.normalized_value_numeric IS NOT NULL
      ORDER BY c.period_label DESC, c.created_at DESC, c.id`).all(dealId) as Array<{ period: string; amount: number; unit: string; evidenceId: string }>;
    const monthly = new Map<string, Point>();
    let currency = "";
    for (const row of rows) {
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(row.period)) continue;
      const code = /^(CNY|USD|EUR|GBP|SGD)\/month$/.exec(row.unit)?.[1];
      if (!code || (currency && currency !== code) || row.amount < 0 || !Number.isFinite(row.amount)) return [];
      currency = code;
      const current = monthly.get(row.period);
      if (current && current.amount !== row.amount) return [];
      if (!current) monthly.set(row.period, { period: row.period, amount: row.amount, currency, evidenceId: row.evidenceId });
    }
    const points: Point[] = [];
    for (const p of monthly.values()) {
      const prev = points.at(-1);
      const month = (s: string) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5));
      if (prev && month(prev.period) - month(p.period) !== 1) break;
      points.push(p);
      if (points.length === 6) break;
    }
    return points.length >= 2 ? points.reverse() : [];
  }

  analysisEvidence(dealId: string) {
    const deal = this.sqlite.prepare("SELECT d.id FROM deals d JOIN companies c ON c.id=d.company_id WHERE d.id=? AND d.deleted_at IS NULL AND c.deleted_at IS NULL").get(dealId);
    if (!deal) throw new VcImportError("vc_deal_not_found", 404);
    return { evidence: this.evidence.listDealEvidence(dealId, false), conflicts: this.claims.listConflicts(dealId) };
  }

  company(dealId: string) {
    const deal = this.dashboard(dealId)[0];
    if (!deal) throw new VcImportError("vc_deal_not_found", 404);
    const company = this.sqlite.prepare("SELECT website,description FROM companies WHERE id=? AND deleted_at IS NULL").get(deal.companyId) as { website: string | null; description: string | null };
    const intelligence = { conflicts: this.claims.listConflicts(dealId), missing: this.claims.listMissing(dealId) };
    // Include disabled citations for honest historical display, but never resolve an ID from another Deal.
    const evidence = this.evidence.listDealEvidence(dealId, true);
    const allowedIds = new Set(evidence.map((item) => item.id));
    // Commercial strength and verification are separate: a 4 resting only on founder-supplied material is shown as unverified.
    const verifiedIds = new Set(evidence.filter((item) => !item.disabledAt && (item.evidenceType === "verified_fact" || (item.evidenceType === "external_evidence" && !item.publicLead))).map((item) => item.id));
    const runs = (this.sqlite.prepare("SELECT sr.*,rv.version,rv.stage rubric_stage,rv.name rubric_name,res.screening_score,res.evidence_coverage,res.fund_fit,res.suggested_result,res.summary FROM screening_runs sr JOIN rubric_versions rv ON rv.id=sr.rubric_version_id LEFT JOIN screening_results res ON res.screening_run_id=sr.id WHERE sr.deal_id=? AND sr.deleted_at IS NULL ORDER BY sr.created_at DESC,sr.id DESC").all(dealId) as Row[]).map((row) => {
      const modules = this.sqlite.prepare("SELECT id,dimension_key,status,error_message,output_json FROM screening_module_runs WHERE screening_run_id=? ORDER BY dimension_key").all(row.id) as Row[];
      const criteria = (this.sqlite.prepare("SELECT * FROM dimension_scores WHERE screening_run_id=? ORDER BY dimension_key,criterion_key").all(row.id) as Row[]).map((score) => {
        const snapshot = read<{ label?: string; weightBps?: number; requiredEvidence?: string[] }>(score.criterion_snapshot, {});
        const module = modules.find((item) => item.id === score.module_run_id);
        const output = read<{ criteria?: Array<{ criterionKey: string; conflictingEvidenceIds?: string[]; missingInformation?: string[]; inference?: boolean }> }>(module?.output_json, {});
        const detail = output.criteria?.find((item) => item.criterionKey === score.criterion_key);
        const cited = [...new Set([...read<string[]>(score.evidence_ids, []), ...(detail?.conflictingEvidenceIds ?? [])])];
        return { criterionKey: String(score.criterion_key), dimensionKey: String(score.dimension_key), label: snapshot.label ?? String(score.criterion_key), weightBps: snapshot.weightBps ?? null, rawScore: numberOrNull(score.raw_score), confidence: numberOrNull(score.confidence), rationale: String(score.rationale), evidenceIds: cited.filter((id) => allowedIds.has(id)), verified: read<string[]>(score.evidence_ids, []).some((id) => verifiedIds.has(id)), unavailableEvidenceCount: cited.filter((id) => !allowedIds.has(id)).length, conflictingEvidenceIds: (detail?.conflictingEvidenceIds ?? []).filter((id) => allowedIds.has(id)), missingInformation: detail?.missingInformation?.length ? detail.missingInformation : score.raw_score == null ? snapshot.requiredEvidence ?? ["缺少可评分材料"] : [], inference: detail?.inference ?? false };
      });
      return { id: String(row.id), status: String(row.status), model: textOrNull(row.model), rubricVersionId: String(row.rubric_version_id), rubricVersion: Number(row.version), rubricStage: String(row.rubric_stage), rubricName: String(row.rubric_name), rubricContentHash: textOrNull(row.rubric_content_hash), createdAt: new Date(Number(row.created_at)).toISOString(), completedAt: row.completed_at == null ? null : new Date(Number(row.completed_at)).toISOString(), score: numberOrNull(row.screening_score), coverage: numberOrNull(row.evidence_coverage), fundFit: textOrNull(row.fund_fit), suggestedResult: textOrNull(row.suggested_result), summary: textOrNull(row.summary), criteria, modules: modules.map((item) => ({ dimensionKey: String(item.dimension_key), status: String(item.status), error: textOrNull(item.error_message), risks: read<{ criticalRisks?: string[] }>(item.output_json, {}).criticalRisks ?? [] })) };
    });
    const importReviews=(this.sqlite.prepare("SELECT dm.title,sv.id, json_extract(sv.metadata,'$.importReview') review FROM source_versions sv JOIN deal_materials dm ON dm.id=sv.deal_material_id AND dm.current_version=sv.version WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND json_valid(sv.metadata) AND json_extract(sv.metadata,'$.importReview') IS NOT NULL ORDER BY dm.created_at").all(dealId) as {title:string;id:string;review:string}[]).map(x=>({title:x.title,id:x.id,review:JSON.parse(x.review)}))
    const termsEvidence=evidence.filter(item=>{
      const doc=importReviews.find(row=>row.id===item.sourceVersionId)
      const quote=item.quotedText.normalize("NFKC").replace(/\s+/g," ").trim()
      return !doc?.review.facts.some((f:{metric:string;basis:string;quote:string})=>["valuation","funding_raised"].includes(f.metric)&&["third_party","forecast","historical","unclear"].includes(f.basis)&&(quote.includes(f.quote)||f.quote.includes(quote)))
    })
    return { deal, company, runs, evidence, importReviews, originalTransaction: originalTransaction(termsEvidence, deal), ...this.supportedFacts(dealId), mrrHistory: this.mrrHistory(dealId), conflicts: intelligence.conflicts.filter((item) => item.status === "open"), missing: intelligence.missing.filter((item) => item.status === "unknown"), timeline: this.repository.timeline(dealId) };
  }

  updateNextAction(dealId: string, input: { nextAction: string; actor: string; reason: string }) {
    if (!input.actor.trim() || !input.reason.trim() || input.nextAction.length > 2000) throw new VcImportError("vc_next_action_invalid", 422);
    const row = this.sqlite.prepare("SELECT fund_id,next_action FROM deals WHERE id=? AND deleted_at IS NULL").get(dealId) as { fund_id: string; next_action: string | null } | undefined;
    if (!row) throw new VcImportError("vc_deal_not_found", 404);
    const nextAction = input.nextAction.trim() || null; const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE deals SET next_action=?,updated_at=? WHERE id=?").run(nextAction, now, dealId);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), row.fund_id, dealId, input.actor, "deal.next_action_updated", "deal", dealId, JSON.stringify({ nextAction: row.next_action }), JSON.stringify({ nextAction }), input.reason.trim(), now, now, now);
    })();
    return { dealId, nextAction };
  }

  // Changes only future Fund Fit evaluations; completed runs keep the gate result they were scored with.
  updateCheckSize(dealId: string, input: { requestedCheckSize: number | null; actor: string; reason: string }) {
    if (!input.actor.trim() || !input.reason.trim() || (input.requestedCheckSize !== null && (!Number.isFinite(input.requestedCheckSize) || input.requestedCheckSize < 0))) throw new VcImportError("vc_check_size_invalid", 422);
    const row = this.sqlite.prepare("SELECT fund_id,requested_check_size FROM deals WHERE id=? AND deleted_at IS NULL").get(dealId) as { fund_id: string; requested_check_size: number | null } | undefined;
    if (!row) throw new VcImportError("vc_deal_not_found", 404);
    const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE deals SET requested_check_size=?,updated_at=? WHERE id=?").run(input.requestedCheckSize, now, dealId);
      this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), row.fund_id, dealId, input.actor, "deal.check_size_updated", "deal", dealId, JSON.stringify({ requestedCheckSize: row.requested_check_size }), JSON.stringify({ requestedCheckSize: input.requestedCheckSize }), input.reason.trim(), now, now, now);
    })();
    return { dealId, requestedCheckSize: input.requestedCheckSize };
  }
}
