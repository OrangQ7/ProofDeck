import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { VcInstitutionalMemoryService } from "./institutional-memory-service.js";
import { VcImportError } from "./import-service.js";
import type { VcFundFitResult, VcFundSettings, VcRubricCriterion, VcRubricHardGate, VcRubricVersion } from "./types.js";

type Stage = "Pre-seed" | "Seed" | "Series A";
type CriterionInput = Omit<VcRubricCriterion, "id">;
type GateInput = Omit<VcRubricHardGate, "id">;
interface ScoreInput { criterionKey: string; rawScore: number | null; confidence?: number | null; rationale: string; evidenceIds: string[]; }
interface AgentScoreInput extends ScoreInput { moduleRunId: string; }

const STAGES: Stage[] = ["Pre-seed", "Seed", "Series A"];
const SCORE_DEFINITIONS: Record<string, string> = { "0": "Explicit negative evidence", "1": "Weak", "2": "Mixed or ordinary", "3": "Strong", "4": "Exceptional", "null": "Unknown; insufficient information" };
const CRITERIA = [
  ["team", "founder_market_fit", "Founder–market fit", ["founder_background", "industry_experience"]], ["team", "execution_capacity", "Execution capacity", ["team_composition", "execution_history"]],
  ["problem", "pain_severity", "Problem severity", ["customer_problem", "workflow_cost"]], ["problem", "urgency", "Customer urgency", ["buying_trigger", "customer_interview"]],
  ["market", "market_size", "Addressable market", ["market_size", "market_methodology"]], ["market", "market_timing", "Market timing", ["market_growth", "regulatory_or_technology_driver"]],
  ["product", "product_quality", "Product quality", ["product_demo", "deployment_evidence"]], ["product", "differentiation", "Product differentiation", ["product_comparison", "technical_evidence"]],
  ["traction", "growth", "Growth", ["arr_or_revenue", "growth_period"]], ["traction", "retention", "Retention and usage", ["cohort_retention", "customer_usage"]],
  ["business_gtm", "business_model", "Business model", ["pricing", "gross_margin"]], ["business_gtm", "go_to_market", "Go-to-market repeatability", ["sales_pipeline", "channel_mix"]],
  ["competition_moat", "competitive_position", "Competitive position", ["competitor_map", "win_loss"]], ["competition_moat", "defensibility", "Defensibility", ["moat_evidence", "switching_cost"]],
  ["financing_deal", "capital_efficiency", "Capital efficiency", ["burn", "runway"]], ["financing_deal", "deal_attractiveness", "Deal attractiveness", ["round_terms", "use_of_funds"]],
] as const;
const WEIGHTS: Record<Stage, Record<string, number>> = {
  "Pre-seed": { team: 3000, problem: 1500, market: 1500, product: 1500, traction: 500, business_gtm: 700, competition_moat: 800, financing_deal: 500 },
  Seed: { team: 2000, problem: 1000, market: 1500, product: 1000, traction: 2000, business_gtm: 1000, competition_moat: 1000, financing_deal: 500 },
  "Series A": { team: 1200, problem: 500, market: 1500, product: 1000, traction: 3000, business_gtm: 1400, competition_moat: 900, financing_deal: 500 },
};

function json(value: unknown): string { return JSON.stringify(value); }
function parseJson<T>(value: unknown, fallback: T): T { try { return typeof value === "string" ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
function iso(value: unknown): string | null { return value === null || value === undefined ? null : new Date(Number(value)).toISOString(); }
function canonical(value: unknown): string { if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`; return JSON.stringify(value); }
function digest(value: unknown): string { return createHash("sha256").update(canonical(value), "utf8").digest("hex"); }
function round(value: number): number { return Math.round(value * 100) / 100; }

function templateCriteria(stage: Stage): CriterionInput[] {
  const dimensionIndexes = new Map<string, number>();
  return CRITERIA.map(([dimensionKey, suffix, label, requiredEvidence], ordinal) => {
    const index = dimensionIndexes.get(dimensionKey) ?? 0; dimensionIndexes.set(dimensionKey, index + 1); const total = WEIGHTS[stage][dimensionKey]!; const weightBps = index === 0 ? Math.floor(total / 2) : total - Math.floor(total / 2);
    return { dimensionKey, criterionKey: `${dimensionKey}.${suffix}`, label, weightBps, ordinal, scoringGuide: "Use only cited Evidence. Score 0–4; return null when information is insufficient.", requiredEvidence: [...requiredEvidence], scoreDefinitions: { ...SCORE_DEFINITIONS }, criticalRedFlags: dimensionKey === "traction" ? ["fabricated_metrics", "unresolved_material_conflict"] : [] };
  });
}
function templateGates(stage: Stage, fund: FundRow): GateInput[] { return [
  { gateKey: "stage", label: `Stage must be ${stage}`, field: "stage", operator: "in", expectedValue: [stage], ordinal: 0 },
  { gateKey: "sector_target", label: "Sector must match mandate", field: "sector", operator: "in", expectedValue: parseJson<string[]>(fund.target_sectors, []), ordinal: 1 },
  { gateKey: "sector_exclusion", label: "Sector must not be excluded", field: "sector", operator: "not_in", expectedValue: parseJson<string[]>(fund.hard_exclusions, []), ordinal: 2 },
  { gateKey: "geography", label: "Geography must match mandate", field: "geography", operator: "in", expectedValue: parseJson<string[]>(fund.target_geographies, []), ordinal: 3 },
  { gateKey: "fund_stage", label: "Stage must match the fund mandate", field: "stage", operator: "in", expectedValue: parseJson<string[]>(fund.target_stages, []), ordinal: 5 },
  { gateKey: "check_size", label: "Requested check must be in range", field: "requested_check_size", operator: "between", expectedValue: [fund.check_size_min, fund.check_size_max], ordinal: 4 },
]; }
interface FundRow { id: string; name: string; thesis: string; base_currency: string; target_stages: string; target_sectors: string; target_geographies: string; check_size_min: number | null; check_size_max: number | null; default_check_size: number | null; fund_size: number | null; hard_exclusions: string; }

export class VcRubricService {
  constructor(private readonly sqlite: Database.Database) {}

  ensureTemplates(actor = "system"): { created: number } {
    const fund = this.fund(false); if (!fund) return { created: 0 }; const now = Date.now();
    const initialized = this.sqlite.prepare("SELECT 1 FROM rubric_versions WHERE fund_id=? LIMIT 1").get(fund.id)
      || this.sqlite.prepare("SELECT 1 FROM audit_events WHERE fund_id=? AND action='fund.settings_updated' LIMIT 1").get(fund.id);
    if (!initialized && !parseJson<string[]>(fund.target_stages, []).length) this.sqlite.prepare("UPDATE funds SET target_stages=?,target_sectors=?,target_geographies=?,check_size_min=?,check_size_max=?,hard_exclusions=?,updated_at=? WHERE id=?").run(json(STAGES), json(["B2B AI", "Enterprise AI", "AI infrastructure"]), json(["China", "Singapore", "Southeast Asia"]), 1_000_000, 4_000_000, json(["Pure hardware", "Consumer social", "Gambling"]), now, fund.id);
    const refreshed = this.fund()!; let created = 0;
    for (const stage of STAGES) { const current = this.sqlite.prepare("SELECT rv.id,(SELECT COUNT(*) FROM rubric_dimensions rd WHERE rd.rubric_version_id=rv.id AND rd.deleted_at IS NULL) count FROM rubric_versions rv WHERE rv.fund_id=? AND lower(rv.stage)=lower(?) AND rv.status='published' AND rv.deleted_at IS NULL ORDER BY rv.version DESC LIMIT 1").get(fund.id, stage) as { id: string; count: number } | undefined; if (!current || current.count < CRITERIA.length) { this.createTemplate(refreshed, stage, actor, current?.id ?? null); created += 1; } }
    // Old templates only checked whether the entered stage matched the
    // template itself. Upgrade incompatible mandates without rewriting history.
    if (initialized) this.refreshFundGates(refreshed, refreshed, actor, true);
    return { created };
  }

  settings(): VcFundSettings { const fund = this.fund()!; const rows = this.sqlite.prepare("SELECT id FROM rubric_versions WHERE fund_id=? AND deleted_at IS NULL ORDER BY CASE stage WHEN 'Pre-seed' THEN 1 WHEN 'Seed' THEN 2 WHEN 'Series A' THEN 3 ELSE 4 END,version DESC").all(fund.id) as Array<{ id: string }>; return { fund: { id: fund.id, name: fund.name, thesis: fund.thesis, baseCurrency: fund.base_currency, targetStages: parseJson(fund.target_stages, []), targetSectors: parseJson(fund.target_sectors, []), targetGeographies: parseJson(fund.target_geographies, []), checkSizeMin: fund.check_size_min, checkSizeMax: fund.check_size_max, defaultCheckSize: fund.default_check_size, fundSize: fund.fund_size, hardExclusions: parseJson(fund.hard_exclusions, []) }, rubrics: rows.map((row) => this.rubric(row.id)) }; }

  updateFund(input: { thesis: string; targetStages: string[]; targetSectors: string[]; targetGeographies: string[]; checkSizeMin: number | null; checkSizeMax: number | null; defaultCheckSize?: number | null; fundSize?: number | null; hardExclusions: string[]; actor: string }): VcFundSettings {
    const fund = this.fund()!; if (!input.thesis.trim()) throw new VcImportError("vc_fund_thesis_required"); if (input.checkSizeMin !== null && input.checkSizeMax !== null && input.checkSizeMin > input.checkSizeMax) throw new VcImportError("vc_check_size_range_invalid"); if (input.defaultCheckSize != null && (!Number.isFinite(input.defaultCheckSize) || input.defaultCheckSize < 0)) throw new VcImportError("vc_check_size_invalid"); if (input.fundSize != null && (!Number.isFinite(input.fundSize) || input.fundSize <= 0)) throw new VcImportError("vc_fund_size_invalid"); const now = Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE funds SET thesis=?,target_stages=?,target_sectors=?,target_geographies=?,check_size_min=?,check_size_max=?,default_check_size=?,fund_size=?,hard_exclusions=?,updated_at=? WHERE id=?")
        .run(input.thesis.trim(), json(input.targetStages), json(input.targetSectors), json(input.targetGeographies),
          input.checkSizeMin, input.checkSizeMax, input.defaultCheckSize === undefined ? fund.default_check_size : input.defaultCheckSize,
          input.fundSize === undefined ? fund.fund_size : input.fundSize, json(input.hardExclusions), now, fund.id);
      this.audit(fund.id, null, input.actor, "fund.settings_updated", "fund", fund.id, input, now);
      this.refreshFundGates(fund, this.fund()!, input.actor);
    })();
    return this.settings();
  }

  /** A fund settings save updates inherited gates by publishing a new version, not mutating the old decision. */
  private refreshFundGates(previous: FundRow, next: FundRow, actor: string, upgradeOnly = false): void {
    const inheritedNote = "Fund settings updated the inherited gates";
    const published = this.sqlite.prepare("SELECT id,stage,change_note FROM rubric_versions WHERE fund_id=? AND status='published' AND deleted_at IS NULL")
      .all(next.id) as Array<{ id: string; stage: Stage; change_note: string }>;
    for (const row of published) {
      if (upgradeOnly && this.sqlite.prepare("SELECT 1 FROM rubric_hard_gates WHERE rubric_version_id=? AND gate_key='fund_stage'").get(row.id)) continue;
      const current = this.rubric(row.id);
      const before = new Map(templateGates(row.stage, previous).map(gate => [gate.gateKey, gate]));
      const after = new Map(templateGates(row.stage, next).map(gate => [gate.gateKey, gate]));
      // Older stock rubrics may have missed settings saves. Custom rubrics only
      // inherit matching old settings; overrides and unrelated criteria are retained.
      const stock = row.change_note === "Step 7 complete stage template" || row.change_note === inheritedNote;
      let changed = false;
      const gates = current.hardGates.map(({ id: _id, ...gate }) => {
        const prior = before.get(gate.gateKey), updated = after.get(gate.gateKey);
        if (upgradeOnly || gate.gateKey === "stage" || !prior || !updated || gate.field !== prior.field || gate.operator !== prior.operator
          || !(stock || json(gate.expectedValue) === json(prior.expectedValue))
          || json(gate.expectedValue) === json(updated.expectedValue)) return gate;
        changed = true;
        return { ...gate, expectedValue: updated.expectedValue };
      });
      const stageGate = after.get("fund_stage")!;
      if (!gates.some(g=>g.gateKey==="fund_stage") &&
          (!upgradeOnly || !(stageGate.expectedValue as string[]).some(stage=>normalize(stage)===normalize(row.stage)))) {
        gates.push({...stageGate, ordinal:Math.max(...gates.map(g=>g.ordinal))+1});
        changed = true;
      }
      if (!changed) continue;
      const version = Number((this.sqlite.prepare("SELECT COALESCE(MAX(version),0)+1 next FROM rubric_versions WHERE fund_id=? AND stage=?")
        .get(next.id, current.stage) as { next: number }).next);
      const draft = this.insertVersion({ fundId: next.id, stage: row.stage, version, status: "draft", name: `${current.stage} screening v${version}`,
        changeNote: stock ? inheritedNote : "Fund settings updated inherited gates; custom gates preserved",
        actor, supersedesId: current.id, criteria: current.criteria.map(({ id: _id, ...item }) => item), gates });
      this.publish(draft.id, actor);
    }
  }

  cloneDraft(input: { sourceRubricId: string; actor: string; changeNote: string }): VcRubricVersion {
    const source = this.rubric(input.sourceRubricId); if (!input.changeNote.trim()) throw new VcImportError("vc_rubric_change_note_required"); const existing = this.sqlite.prepare("SELECT id FROM rubric_versions WHERE fund_id=? AND stage=? AND status='draft' AND deleted_at IS NULL").get(source.fundId, source.stage) as { id: string } | undefined; if (existing) throw new VcImportError("vc_rubric_draft_exists", 409, { draftId: existing.id });
    const version = Number((this.sqlite.prepare("SELECT COALESCE(MAX(version),0)+1 next FROM rubric_versions WHERE fund_id=? AND stage=?").get(source.fundId, source.stage) as { next: number }).next); return this.insertVersion({ fundId: source.fundId, stage: source.stage as Stage, version, status: "draft", name: `${source.stage} screening v${version}`, changeNote: input.changeNote.trim(), actor: input.actor, supersedesId: source.id, criteria: source.criteria.map(({ id: _id, ...item }) => item), gates: source.hardGates.map(({ id: _id, ...item }) => item) });
  }

  updateDraft(input: { id: string; name: string; changeNote: string; criteria: CriterionInput[]; hardGates: GateInput[]; actor: string }): VcRubricVersion {
    const current = this.rubric(input.id); if (current.status !== "draft") throw new VcImportError("vc_rubric_published_immutable", 409); this.validateStructure(input.criteria, input.hardGates, false); const now = Date.now();
    this.sqlite.transaction(() => { this.sqlite.prepare("UPDATE rubric_versions SET name=?,change_note=?,updated_at=? WHERE id=?").run(input.name.trim() || current.name, input.changeNote.trim(), now, input.id); this.sqlite.prepare("DELETE FROM rubric_dimensions WHERE rubric_version_id=?").run(input.id); this.sqlite.prepare("DELETE FROM rubric_hard_gates WHERE rubric_version_id=?").run(input.id); this.insertChildren(input.id, input.criteria, input.hardGates, now); this.audit(current.fundId, null, input.actor, "rubric.draft_updated", "rubric_version", input.id, { totalWeightBps: input.criteria.reduce((sum, item) => sum + item.weightBps, 0) }, now); })(); return this.rubric(input.id);
  }

  publish(id: string, actor: string): VcRubricVersion {
    const rubric = this.rubric(id); if (rubric.status !== "draft") throw new VcImportError("vc_rubric_published_immutable", 409); this.validateStructure(rubric.criteria.map(({ id: _id, ...item }) => item), rubric.hardGates.map(({ id: _id, ...item }) => item), true); const contentHash = this.contentHash(rubric); const now = Date.now();
    this.sqlite.transaction(() => { this.sqlite.prepare("UPDATE rubric_versions SET status='superseded',updated_at=? WHERE fund_id=? AND stage=? AND status='published' AND id<>?").run(now, rubric.fundId, rubric.stage, id); this.sqlite.prepare("UPDATE rubric_versions SET status='published',content_hash=?,published_by=?,published_at=?,updated_at=? WHERE id=?").run(contentHash, actor, now, now, id); this.audit(rubric.fundId, null, actor, "rubric.published", "rubric_version", id, { version: rubric.version, stage: rubric.stage, contentHash }, now); })(); return this.rubric(id);
  }

  fundFit(dealId: string, rubricVersionId?: string, allowPinnedSuperseded = false): VcFundFitResult {
    const deal = this.sqlite.prepare("SELECT d.id,d.fund_id,d.stage,d.requested_check_size,c.sector,c.geography FROM deals d JOIN companies c ON c.id=d.company_id WHERE d.id=? AND d.deleted_at IS NULL").get(dealId) as Record<string, unknown> | undefined; if (!deal) throw new VcImportError("vc_deal_not_found", 404); const rubric = rubricVersionId ? this.rubric(rubricVersionId) : this.publishedForStage(String(deal.fund_id), String(deal.stage)); if (rubric.status !== "published" && !(allowPinnedSuperseded && rubric.status === "superseded")) throw new VcImportError("vc_rubric_not_published", 409); if (rubric.fundId !== deal.fund_id) throw new VcImportError("vc_rubric_wrong_fund", 422);
    const gates = rubric.hardGates.map((gate) => {
      const actualValue = deal[gate.field];
      let status: "pass" | "fail" | "unknown" = "unknown";
      if (actualValue !== null && actualValue !== undefined && actualValue !== "") {
        if (gate.operator === "in") {
          const expected = gate.expectedValue as unknown[];
          const normActual = gate.field === "geography" ? normalizeGeography(actualValue) : normalize(actualValue);
          status = expected.length
            ? (expected.map(gate.field === "geography" ? normalizeGeography : normalize).some((exp) => exp === normActual || (gate.field === "sector" && sectorLabelsOverlap(normActual, exp))) ? "pass" : "fail")
            : "unknown";
        } else if (gate.operator === "not_in") {
          const expected = gate.expectedValue as unknown[];
          const normActual = gate.field === "geography" ? normalizeGeography(actualValue) : normalize(actualValue);
          // Exclusions use the same sector matching as targets, so "Consumer social" also excludes "Consumer social app".
          status = expected.map(gate.field === "geography" ? normalizeGeography : normalize).some((exp) => exp === normActual || (gate.field === "sector" && sectorLabelsOverlap(normActual, exp))) ? "fail" : "pass";
        } else {
          const [min, max] = gate.expectedValue as Array<number | null>;
          const num = Number(actualValue);
          if (min == null || max == null) status = "unknown";
          else if (num >= min && num <= max) status = "pass";
          // Soft tolerance for negotiable check sizes (within 0.5x min .. 1.5x max) -> unknown (review) instead of auto-reject.
          else if (num >= min * 0.5 && num <= max * 1.5) status = "unknown";
          else status = "fail";
        }
      }
      return { gateKey: gate.gateKey, label: gate.label, status, actualValue: actualValue ?? null, expectedValue: gate.expectedValue };
    });
    const status = gates.some((gate) => gate.status === "fail") ? "fail" : gates.some((gate) => gate.status === "unknown") ? "unknown" : "pass"; return { status, rubricVersionId: rubric.id, rubricContentHash: rubric.contentHash!, gates };
  }

  createEvaluation(input: { dealId: string; rubricVersionId?: string; criterionScores: ScoreInput[]; criticalRiskCount?: number; actor: string }): { runId: string; rubricVersionId: string; screeningScore: number | null; evidenceCoverage: number; scoredCoverage: number; fundFit: VcFundFitResult["status"]; suggestedResult: string } {
    const fit = this.fundFit(input.dealId, input.rubricVersionId); const rubric = this.rubric(fit.rubricVersionId); const supplied = new Map<string, ScoreInput>(); for (const item of input.criterionScores) { if (supplied.has(item.criterionKey)) throw new VcImportError("vc_duplicate_criterion_score"); supplied.set(item.criterionKey, item); }
    const validKeys = new Set(rubric.criteria.map((item) => item.criterionKey)); if ([...supplied.keys()].some((key) => !validKeys.has(key))) throw new VcImportError("vc_unknown_criterion", 422); const allEvidence = [...new Set(input.criterionScores.flatMap((item) => item.evidenceIds))]; this.validateEvidence(input.dealId, allEvidence); const now = Date.now(); const runId = randomUUID(); const resultId = randomUUID();
    const scores = rubric.criteria.map((criterion) => { const item = supplied.get(criterion.criterionKey); const rawScore = item?.rawScore ?? null; if (rawScore !== null && (!Number.isInteger(rawScore) || rawScore < 0 || rawScore > 4)) throw new VcImportError("vc_score_out_of_range", 422); if (rawScore !== null && !(item?.evidenceIds.length)) throw new VcImportError("vc_score_evidence_required", 422, { criterionKey: criterion.criterionKey }); const confidence = item?.confidence ?? null; if (confidence !== null && (confidence < 0 || confidence > 1)) throw new VcImportError("vc_confidence_out_of_range", 422); return { criterion, rawScore, confidence, rationale: item?.rationale.trim() || "Unknown: insufficient information.", evidenceIds: item?.evidenceIds ?? [] }; });
    const computation = compute(scores.map((item) => ({ weightBps: item.criterion.weightBps, rawScore: item.rawScore, evidenceCount: item.evidenceIds.length })), fit.status, input.criticalRiskCount ?? 0, DECISION_RULE_VERSION, this.reviewContext(input.dealId)); const summary = fit.status === "fail" ? "Fund Fit failed; mandate mismatch determines Reject." : `Rubric ${rubric.stage} v${rubric.version}; score ${computation.screeningScore ?? "Unknown"}, supported scores cover ${computation.scoredCoverage}% of weight, citations cover ${computation.evidenceCoverage}%.`;
    this.sqlite.transaction(() => { this.sqlite.prepare("INSERT INTO screening_runs(id,deal_id,rubric_version_id,status,model,prompt_version,input_evidence_ids,rubric_content_hash,started_at,completed_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(runId, input.dealId, rubric.id, "completed", "manual-rubric-engine", "step7-v1", json(allEvidence), rubric.contentHash, now, now, now, now); const insert = this.sqlite.prepare("INSERT INTO dimension_scores(id,screening_run_id,dimension_key,criterion_key,raw_score,normalized_score,confidence,rationale,rubric_version_id,evidence_ids,criterion_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"); scores.forEach((item) => insert.run(randomUUID(), runId, item.criterion.dimensionKey, item.criterion.criterionKey, item.rawScore, item.rawScore === null ? null : item.rawScore / 4 * 100, item.confidence, item.rationale, rubric.id, json(item.evidenceIds), json(item.criterion), now, now)); this.sqlite.prepare("INSERT INTO screening_results(id,screening_run_id,fund_fit,screening_score,evidence_coverage,critical_risk_count,suggested_result,summary,computation_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(resultId, runId, fit.status, computation.screeningScore, computation.evidenceCoverage, input.criticalRiskCount ?? 0, computation.suggestedResult, summary, json({ ...computation, rubricContentHash: rubric.contentHash }), now, now); this.audit(rubric.fundId, input.dealId, input.actor, "screening.manual_evaluation_completed", "screening_run", runId, { rubricVersionId: rubric.id, ...computation }, now); new VcInstitutionalMemoryService(this.sqlite).generateForRun(runId); })(); return { runId, rubricVersionId: rubric.id, screeningScore: computation.screeningScore, evidenceCoverage: computation.evidenceCoverage, scoredCoverage: computation.scoredCoverage, fundFit: fit.status, suggestedResult: computation.suggestedResult };
  }

  resolvePublishedRubric(dealId: string, rubricVersionId?: string, allowPinnedSuperseded = false): VcRubricVersion {
    const fit = this.fundFit(dealId, rubricVersionId, allowPinnedSuperseded);
    return this.rubric(fit.rubricVersionId);
  }

  completeAgentEvaluation(input: { runId: string; dealId: string; rubricVersionId: string; criterionScores: AgentScoreInput[]; criticalRiskCount?: number; actor: string }): { runId: string; rubricVersionId: string; screeningScore: number | null; evidenceCoverage: number; scoredCoverage: number; fundFit: VcFundFitResult["status"]; suggestedResult: string } {
    const existing = this.sqlite.prepare("SELECT status FROM screening_runs WHERE id=? AND deal_id=? AND rubric_version_id=?").get(input.runId, input.dealId, input.rubricVersionId) as { status: string } | undefined;
    if (!existing) throw new VcImportError("vc_screening_run_not_found", 404);
    new VcInstitutionalMemoryService(this.sqlite).assertRunMutable(input.runId);
    const fit = this.fundFit(input.dealId, input.rubricVersionId, true); const rubric = this.rubric(input.rubricVersionId); const supplied = new Map(input.criterionScores.map((item) => [item.criterionKey, item]));
    const allEvidence = [...new Set(input.criterionScores.flatMap((item) => item.evidenceIds))]; this.validateEvidence(input.dealId, allEvidence);
    const scores = rubric.criteria.map((criterion) => { const item = supplied.get(criterion.criterionKey); const rawScore = item?.rawScore ?? null; if (rawScore !== null && (!Number.isInteger(rawScore) || rawScore < 0 || rawScore > 4)) throw new VcImportError("vc_score_out_of_range", 422); if (rawScore !== null && !item?.evidenceIds.length) throw new VcImportError("vc_score_evidence_required", 422); return { criterion, rawScore, confidence: item?.confidence ?? null, rationale: item?.rationale.trim() || "Unknown: module unavailable or evidence insufficient.", evidenceIds: item?.evidenceIds ?? [], moduleRunId: item?.moduleRunId ?? null }; });
    const criticalRiskCount = input.criticalRiskCount ?? 0; const computation = compute(scores.map((item) => ({ weightBps: item.criterion.weightBps, rawScore: item.rawScore, evidenceCount: item.evidenceIds.length })), fit.status, criticalRiskCount, DECISION_RULE_VERSION, this.reviewContext(input.dealId,input.runId)); const now = Date.now(); const resultId = randomUUID(); const failedModules = computation.reviewContext.failedModules; const summary = `${rubric.stage} v${rubric.version}; score ${computation.screeningScore ?? "Unknown"}, supported scores cover ${computation.scoredCoverage}% of weight, citations cover ${computation.evidenceCoverage}%, ${failedModules} module(s) incomplete.`;
    this.sqlite.transaction(() => { this.sqlite.prepare("DELETE FROM dimension_scores WHERE screening_run_id=?").run(input.runId); this.sqlite.prepare("DELETE FROM screening_results WHERE screening_run_id=?").run(input.runId); const insert = this.sqlite.prepare("INSERT INTO dimension_scores(id,screening_run_id,dimension_key,criterion_key,raw_score,normalized_score,confidence,rationale,rubric_version_id,evidence_ids,criterion_snapshot,module_run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)"); scores.forEach((item) => insert.run(randomUUID(), input.runId, item.criterion.dimensionKey, item.criterion.criterionKey, item.rawScore, item.rawScore === null ? null : item.rawScore / 4 * 100, item.confidence, item.rationale, rubric.id, json(item.evidenceIds), json(item.criterion), item.moduleRunId, now, now)); this.sqlite.prepare("INSERT INTO screening_results(id,screening_run_id,fund_fit,screening_score,evidence_coverage,critical_risk_count,suggested_result,summary,computation_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(resultId, input.runId, fit.status, computation.screeningScore, computation.evidenceCoverage, criticalRiskCount, computation.suggestedResult, summary, json({ ...computation, rubricContentHash: rubric.contentHash, failedModules }), now, now); this.sqlite.prepare("UPDATE screening_runs SET status='completed',input_evidence_ids=?,completed_at=?,updated_at=?,error_summary=? WHERE id=?").run(json(allEvidence), now, now, failedModules ? `${failedModules} module(s) incomplete` : null, input.runId); this.audit(rubric.fundId, input.dealId, input.actor, "screening.agent_evaluation_completed", "screening_run", input.runId, { rubricVersionId: rubric.id, failedModules, ...computation }, now); new VcInstitutionalMemoryService(this.sqlite).generateForRun(input.runId); })();
    return { runId: input.runId, rubricVersionId: rubric.id, screeningScore: computation.screeningScore, evidenceCoverage: computation.evidenceCoverage, scoredCoverage: computation.scoredCoverage, fundFit: fit.status, suggestedResult: computation.suggestedResult };
  }

  reproduce(runId: string): { runId: string; rubricVersionId: string; rubricContentHash: string; screeningScore: number | null; evidenceCoverage: number; scoredCoverage: number; suggestedResult: string; matchesStored: boolean } {
    const run = this.sqlite.prepare("SELECT sr.rubric_version_id,sr.rubric_content_hash,res.fund_fit,res.screening_score,res.evidence_coverage,res.critical_risk_count,res.suggested_result,res.computation_snapshot FROM screening_runs sr JOIN screening_results res ON res.screening_run_id=sr.id WHERE sr.id=?").get(runId) as Record<string, unknown> | undefined; if (!run) throw new VcImportError("vc_screening_run_not_found", 404); const rows = this.sqlite.prepare("SELECT raw_score,evidence_ids,criterion_snapshot FROM dimension_scores WHERE screening_run_id=? ORDER BY criterion_key").all(runId) as Array<{ raw_score: number | null; evidence_ids: string; criterion_snapshot: string }>; const computed = compute(rows.map((row) => ({ rawScore: row.raw_score, evidenceCount: parseJson<unknown[]>(row.evidence_ids, []).length, weightBps: Number(parseJson<{ weightBps?: number }>(row.criterion_snapshot, {}).weightBps ?? 0) })), run.fund_fit as VcFundFitResult["status"], Number(run.critical_risk_count), parseJson<{ decisionRule?: string }>(run.computation_snapshot, {}).decisionRule ?? "v1", parseJson<{ reviewContext?: ReviewContext }>(run.computation_snapshot, {}).reviewContext); const matchesStored = computed.screeningScore === (run.screening_score === null ? null : Number(run.screening_score)) && computed.evidenceCoverage === Number(run.evidence_coverage) && computed.suggestedResult === run.suggested_result; return { runId, rubricVersionId: String(run.rubric_version_id), rubricContentHash: String(run.rubric_content_hash), screeningScore: computed.screeningScore, evidenceCoverage: computed.evidenceCoverage, scoredCoverage: computed.scoredCoverage, suggestedResult: computed.suggestedResult, matchesStored };
  }

  private reviewContext(dealId: string, runId?: string): ReviewContext {
    const { n } = this.sqlite.prepare("SELECT COUNT(*) n FROM claim_conflicts WHERE deal_id=? AND status='open'").get(dealId) as { n:number };
    const modules = runId ? this.sqlite.prepare("SELECT status,output_json FROM screening_module_runs WHERE screening_run_id=?")
      .all(runId) as Array<{status:string;output_json:string|null}> : [];
    const disputed = modules.some(m => m.status==="completed" &&
      parseJson<{criteria?:Array<{conflictingEvidenceIds?:string[]}>}>(m.output_json,{}).criteria?.some(c=>c.conflictingEvidenceIds?.length));
    return { openConflicts:n, failedModules:modules.filter(m=>m.status!=="completed").length, disputed };
  }

  private createTemplate(fund: FundRow, stage: Stage, actor: string, supersedesId: string | null): VcRubricVersion { const version = Number((this.sqlite.prepare("SELECT COALESCE(MAX(version),0)+1 next FROM rubric_versions WHERE fund_id=? AND lower(stage)=lower(?)").get(fund.id, stage) as { next: number }).next); const draft = this.insertVersion({ fundId: fund.id, stage, version, status: "draft", name: `${stage} screening v${version}`, changeNote: "Step 7 complete stage template", actor, supersedesId, criteria: templateCriteria(stage), gates: templateGates(stage, fund) }); return this.publish(draft.id, actor); }
  private insertVersion(input: { fundId: string; stage: Stage; version: number; status: "draft"; name: string; changeNote: string; actor: string; supersedesId: string | null; criteria: CriterionInput[]; gates: GateInput[] }): VcRubricVersion { this.validateStructure(input.criteria, input.gates, false); const id = randomUUID(); const now = Date.now(); this.sqlite.transaction(() => { this.sqlite.prepare("INSERT INTO rubric_versions(id,fund_id,stage,version,status,name,change_note,created_by,supersedes_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(id, input.fundId, input.stage, input.version, input.status, input.name, input.changeNote, input.actor, input.supersedesId, now, now); this.insertChildren(id, input.criteria, input.gates, now); this.audit(input.fundId, null, input.actor, "rubric.draft_created", "rubric_version", id, { stage: input.stage, version: input.version, supersedesId: input.supersedesId }, now); })(); return this.rubric(id); }
  private insertChildren(id: string, criteria: CriterionInput[], gates: GateInput[], now: number): void { const insertCriterion = this.sqlite.prepare("INSERT INTO rubric_dimensions(id,rubric_version_id,dimension_key,criterion_key,label,weight_bps,ordinal,scoring_guide,required_evidence,score_definitions,critical_red_flags,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"); criteria.forEach((item) => insertCriterion.run(randomUUID(), id, item.dimensionKey, item.criterionKey, item.label, item.weightBps, item.ordinal, item.scoringGuide, json(item.requiredEvidence), json(item.scoreDefinitions), json(item.criticalRedFlags), now, now)); const insertGate = this.sqlite.prepare("INSERT INTO rubric_hard_gates(id,rubric_version_id,gate_key,label,field,operator,expected_value,ordinal,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)"); gates.forEach((gate) => insertGate.run(randomUUID(), id, gate.gateKey, gate.label, gate.field, gate.operator, json(gate.expectedValue), gate.ordinal, now, now)); }
  private validateStructure(criteria: CriterionInput[], gates: GateInput[], publishing: boolean): void { if (!criteria.length) throw new VcImportError("vc_rubric_criteria_required"); if (new Set(criteria.map((item) => item.criterionKey)).size !== criteria.length) throw new VcImportError("vc_rubric_duplicate_criterion"); if (criteria.some((item) => !Number.isInteger(item.weightBps) || item.weightBps < 0 || item.weightBps > 10_000)) throw new VcImportError("vc_rubric_weight_invalid"); const total = criteria.reduce((sum, item) => sum + item.weightBps, 0); if (publishing && total !== 10_000) throw new VcImportError("vc_rubric_weight_total_invalid", 422, { totalWeightBps: total }); if (publishing && criteria.some((item) => item.requiredEvidence.length === 0 || ["0", "1", "2", "3", "4", "null"].some((key) => !item.scoreDefinitions[key]))) throw new VcImportError("vc_rubric_definition_incomplete", 422); if (publishing && !gates.some((gate) => gate.field === "stage")) throw new VcImportError("vc_rubric_stage_gate_required", 422); }
  private contentHash(rubric: VcRubricVersion): string { return digest({ fundId: rubric.fundId, stage: rubric.stage, version: rubric.version, name: rubric.name, criteria: rubric.criteria.map(({ id: _id, ...item }) => item), hardGates: rubric.hardGates.map(({ id: _id, ...item }) => item) }); }
  /** Whether the deal's stage has a published scoring template. Stages without one (Series C, hardware rounds entered as "Later stage", "阶段未确认") are extract-and-check only. */
  hasTemplateForDeal(dealId: string): boolean { const deal = this.sqlite.prepare("SELECT fund_id,stage FROM deals WHERE id=? AND deleted_at IS NULL").get(dealId) as { fund_id: string; stage: string } | undefined; if (!deal) throw new VcImportError("vc_deal_not_found", 404); return Boolean(this.sqlite.prepare("SELECT 1 FROM rubric_versions WHERE fund_id=? AND lower(stage)=lower(?) AND status='published' AND deleted_at IS NULL LIMIT 1").get(deal.fund_id, deal.stage)); }
  private publishedForStage(fundId: string, stage: string): VcRubricVersion { const row = this.sqlite.prepare("SELECT id FROM rubric_versions WHERE fund_id=? AND lower(stage)=lower(?) AND status='published' AND deleted_at IS NULL ORDER BY version DESC LIMIT 1").get(fundId, stage) as { id: string } | undefined; if (!row) throw new VcImportError("vc_stage_outside_templates", 409, { stage, message: `「${stage}」没有对应的早期评分模板：这个项目只做数字抽取、原文核对和补件，不跑评分。` }); return this.rubric(row.id); }
  private rubric(id: string): VcRubricVersion { const row = this.sqlite.prepare("SELECT * FROM rubric_versions WHERE id=? AND deleted_at IS NULL").get(id) as Record<string, unknown> | undefined; if (!row) throw new VcImportError("vc_rubric_not_found", 404); const criteria = (this.sqlite.prepare("SELECT * FROM rubric_dimensions WHERE rubric_version_id=? AND deleted_at IS NULL ORDER BY ordinal,criterion_key").all(id) as Array<Record<string, unknown>>).map((item) => ({ id: String(item.id), dimensionKey: String(item.dimension_key), criterionKey: String(item.criterion_key), label: String(item.label), weightBps: Number(item.weight_bps), ordinal: Number(item.ordinal), scoringGuide: String(item.scoring_guide), requiredEvidence: parseJson(item.required_evidence, []), scoreDefinitions: parseJson(item.score_definitions, {}), criticalRedFlags: parseJson(item.critical_red_flags, []) })); const hardGates = (this.sqlite.prepare("SELECT * FROM rubric_hard_gates WHERE rubric_version_id=? ORDER BY ordinal,gate_key").all(id) as Array<Record<string, unknown>>).map((item) => ({ id: String(item.id), gateKey: String(item.gate_key), label: String(item.label), field: String(item.field), operator: item.operator as VcRubricHardGate["operator"], expectedValue: parseJson(item.expected_value, null), ordinal: Number(item.ordinal) })); return { id: String(row.id), fundId: String(row.fund_id), stage: String(row.stage), version: Number(row.version), status: row.status as VcRubricVersion["status"], name: String(row.name), changeNote: row.change_note === null ? null : String(row.change_note), contentHash: row.content_hash === null ? null : String(row.content_hash), supersedesId: row.supersedes_id === null ? null : String(row.supersedes_id), publishedAt: iso(row.published_at), totalWeightBps: criteria.reduce((sum, item) => sum + item.weightBps, 0), criteria, hardGates }; }
  private validateEvidence(dealId: string, ids: string[]): void { if (!ids.length) return; const placeholders = ids.map(() => "?").join(","); const row = this.sqlite.prepare(`SELECT COUNT(DISTINCT ei.id) count FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND dm.current_version=sv.version AND dm.storage_allowed=1 AND dm.ai_processing_allowed=1 AND dm.processing_status='ready' AND ei.disabled_at IS NULL AND ei.id IN (${placeholders})`).get(dealId, ...ids) as { count: number }; if (row.count !== ids.length) throw new VcImportError("vc_score_evidence_invalid", 422); }
  private fund(required = true): FundRow | undefined { const row = this.sqlite.prepare("SELECT * FROM funds WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1").get() as FundRow | undefined; if (!row && required) throw new VcImportError("vc_fund_not_found", 404); return row; }
  private audit(fundId: string, dealId: string | null, actor: string, action: string, entityType: string, entityId: string, value: unknown, now: number): void { this.sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), fundId, dealId, actor, action, entityType, entityId, json(value), now, now, now); }
}

function normalize(value: unknown): string { return String(value).trim().toLocaleLowerCase(); }

// Sector labels match on whole words, never on letters inside a word ("ai" must not match "retail").
// Latin words must all appear in the other label; Chinese runs of 2+ characters may contain each other ("人工智能" ⊂ "人工智能医疗").
export function sectorLabelsOverlap(left: string, right: string): boolean {
  const words = (label: string) => label.split(/[^\p{L}\p{N}]+/u).filter(Boolean).flatMap((part) => part.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) ?? []);
  const covers = (whole: string[], part: string[]) => part.length > 0 && part.every((word) => /\p{Script=Han}/u.test(word)
    ? word.length >= 2 && whole.some((candidate) => /\p{Script=Han}/u.test(candidate) && candidate.includes(word))
    : whole.includes(word));
  const a = words(left); const b = words(right);
  return covers(a, b) || covers(b, a);
}
// Suggestion rules are versioned and pinned in each result's computation_snapshot so a rule change never rewrites history.
// v1: original thresholds. v2: below MIN_COVERAGE_FOR_REJECT the evidence is too thin to call a deal weak, so it is Watch, not Reject.
// v3: early-stage screening Proceed threshold calibrated to 70 (aligned with quality/verification decoupling).
// v4 keeps citation coverage distinct from the weight of supported scores.
// Unresolved conflicts and failed modules are pinned to the original run.
export const DECISION_RULE_VERSION = "v4";
export { compute as computeScreeningResult };
export const MIN_COVERAGE_FOR_REJECT = 40;
export const MIN_COVERAGE_FOR_PROCEED = 65;
export const MIN_SCORE_FOR_PROCEED = 70;
export interface ReviewContext { openConflicts: number; failedModules: number; disputed: boolean }
type WeightedScore = { weightBps: number; rawScore: number | null; evidenceCount: number };
type Suggestion = "reject" | "watch" | "watch_requires_review" | "proceed";
function compute(
  scores: WeightedScore[], fundFit: VcFundFitResult["status"], criticalRiskCount: number,
  decisionRule: string = DECISION_RULE_VERSION,
  reviewContext: ReviewContext = {openConflicts:0, failedModules:0, disputed:false},
) {
  const v4 = decisionRule === "v4";
  const supported = scores.filter(s => s.rawScore !== null && s.evidenceCount > 0);
  const scored = v4 ? supported : scores.filter(s => s.rawScore !== null);
  const weight = (items: WeightedScore[]) => items.reduce((sum, s) => sum + s.weightBps, 0);
  const total = weight(scores), rated = weight(scored);
  const screeningScore = rated ? round(scored.reduce((sum, s) => sum + s.rawScore! / 4 * s.weightBps, 0) / rated * 100) : null;
  const evidenceCoverage = total ? round(weight(scores.filter(s => s.evidenceCount > 0)) / total * 100) : 0;
  const scoredCoverage = total ? round(weight(supported) / total * 100) : 0;
  const coverage = v4 ? scoredCoverage : evidenceCoverage;
  const threshold = decisionRule === "v1" || decisionRule === "v2" ? 75 : MIN_SCORE_FOR_PROCEED;
  let suggestedResult: Suggestion;
  if (fundFit === "fail") suggestedResult = "reject";
  else if (v4 && (reviewContext.openConflicts || reviewContext.failedModules || reviewContext.disputed)) suggestedResult = "watch_requires_review";
  else if (screeningScore === null || (decisionRule !== "v1" && coverage < MIN_COVERAGE_FOR_REJECT)) suggestedResult = "watch";
  else if (screeningScore < 55) suggestedResult = "reject";
  else if (screeningScore < threshold) suggestedResult = "watch";
  else if (fundFit === "pass" && coverage >= MIN_COVERAGE_FOR_PROCEED && criticalRiskCount === 0) suggestedResult = "proceed";
  else suggestedResult = "watch_requires_review";
  return { screeningScore, evidenceCoverage, scoredCoverage, suggestedResult, decisionRule, reviewContext };
}

export function explainSuggestion(input: { suggestedResult: string | null; fundFit: string | null; screeningScore: number | null; scoredCoverage: number | null; criticalRiskCount: number; decisionRule?: string | null }): string | null {
  const { suggestedResult, fundFit, criticalRiskCount: risks, screeningScore: score } = input;
  const coverage = input.scoredCoverage ?? 0;
  const proceedThreshold = input.decisionRule === "v1" || input.decisionRule === "v2" ? 75 : MIN_SCORE_FOR_PROCEED;
  if (!suggestedResult) return null;
  if (fundFit === "fail") return "不符合基金硬性条件";
  if (score === null) return "没有可评分的证据，需补充材料";
  if (suggestedResult === "watch" && input.decisionRule !== "v1" && coverage < MIN_COVERAGE_FOR_REJECT) return `有证据支持的评分仅覆盖 ${coverage}% 的权重，需补充材料`;
  if (suggestedResult === "reject") return `评分 ${score}，低于 55`;
  if (suggestedResult === "watch") return `评分 ${score}，处于观察区间（55–${proceedThreshold}）`;
  if (suggestedResult === "proceed") return `评分 ${score}，有证据支持的评分覆盖 ${coverage}% 的权重，符合初筛条件，暂未登记重大风险`;
  const blockers = [fundFit !== "pass" ? "基金匹配未确认" : null, coverage < MIN_COVERAGE_FOR_PROCEED ? `可评分权重 ${coverage}% 低于 ${MIN_COVERAGE_FOR_PROCEED}%` : null, risks ? `有 ${risks} 项红旗` : null].filter(Boolean);
  return `评分 ${score}${score >= proceedThreshold ? " 较高" : ""}，但${blockers.join("、") || "需人工复核"}`;
}


// Translate exact country or region labels only. A sales region is not a domicile.
export function normalizeGeography(value: unknown) {
  const names: Record<string,string> = { "中国":"china", "新加坡":"singapore", "东南亚":"southeast asia",
    "美国":"united states", "usa":"united states","us":"united states", "英国":"united kingdom",
    "uk":"united kingdom", "加拿大":"canada", "日本":"japan", "德国":"germany", "法国":"france" };
  const key = normalize(value);
  return Object.hasOwn(names,key) ? names[key]! : key;
}
