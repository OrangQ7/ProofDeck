/**
 * ProofDeck IFTE0015 Decision Tree, Cognitive Bias & Portfolio Simulator Service
 *
 * Uses isolated SQLite tables (`vc_deal_decision_models`, `vc_fund_portfolio_sim`)
 * so it never collides with IFTE0010/0011/0012 schema migrations.
 */

import type Database from "better-sqlite3";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";
import {
  buildDefaultDecisionModel,
  buildDefaultPortfolioSimulatorInput,
  evaluateCognitiveBiases,
  evaluateDecisionTree,
  simulateVcPortfolio,
  portfolioInputIssue,
  type BiasGuardrailOutput,
  type DealContextSignals,
  type DealDecisionModelInput,
  type DecisionTreeOutput,
  type StageRiskMatrix,
  type PortfolioSimulatorInput,
  type PortfolioSimulatorOutput,
} from "./decision-portfolio-engine.js";

export interface DealDecisionPayload {
  dealId: string;
  input: DealDecisionModelInput;
  tree: DecisionTreeOutput;
  biases: BiasGuardrailOutput;
  signals: DealContextSignals;
  invalidSavedModel: boolean;
  persisted: boolean;
  previous?: { tree: DealDecisionModelInput["tree"]; pwMoi: number; initial: boolean };
  savedAt?: string;
  savedBy?: string;
}

export interface FundPortfolioSimPayload {
  currency: string;
  fundId: string;
  invalidSavedModel: boolean;
  input: PortfolioSimulatorInput;
  output: PortfolioSimulatorOutput;
  persisted: boolean;
}

function checkNumber(value: number, min: number, max: number, key: string): void {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error("invalid_decision_" + key);
}

// Writes may be partial edits, but each saved snapshot is a full model. Filling
// holes from today's priors would turn a damaged draft into a signed scenario.
function assertStoredTree(tree: DealDecisionModelInput["tree"], shape: DealDecisionModelInput["tree"]): void {
  const invalid = () => { throw new Error("invalid_saved_model"); };
  if (!tree?.stages || !tree.outcomeMultiples || tree.hurdlePwMoi == null ||
      tree.leaderShareOfMassMarket == null || tree.alsoRanShareOfChasmOnly == null) invalid();
  for (const stage of Object.keys(shape.stages) as Array<keyof typeof shape.stages>) {
    for (const dimension of Object.keys(shape.stages[stage]) as Array<keyof StageRiskMatrix>) {
      const node = tree.stages[stage]?.[dimension];
      if (node?.probability == null || node.uncertainty == null) invalid();
    }
  }
  for (const key of Object.keys(shape.outcomeMultiples) as Array<keyof typeof shape.outcomeMultiples>) {
    if (tree.outcomeMultiples[key] == null) invalid();
  }
}

export class VcDecisionPortfolioService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly workspace: VcCompanyWorkspaceService,
  ) {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS vc_deal_decision_models (
        deal_id TEXT PRIMARY KEY,
        decision_input_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vc_fund_portfolio_sim (
        profile_id TEXT PRIMARY KEY,
        sim_input_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private extractSignals(dealId: string, comp: ReturnType<VcCompanyWorkspaceService["company"]>): DealContextSignals {
    const activeEvidence = comp.evidence.filter((e) => !e.disabledAt);
    const publicLeadCount = activeEvidence.filter((e) => e.publicLead).length;
    const verifiedEvidenceCount = activeEvidence.filter(
      (e) => e.evidenceType === "verified_fact" || (e.evidenceType === "external_evidence" && !e.publicLead),
    ).length;

    const latestRun = comp.runs.find((r) => r.id === comp.deal.latestRunId && r.status === "completed");
    const dimScores: Partial<Record<string, number | null>> = {};
    const criteria = latestRun?.criteria ?? [];

    // Coverage-only screening assigns a neutral 2/4, not a probability estimate.
    const activeIds = new Set(activeEvidence.map((e) => e.id));
    const stale = criteria.some((c) => c.unavailableEvidenceCount > 0 || c.evidenceIds.some((id) => !activeIds.has(id)));
    const modelName = latestRun?.model?.trim() ?? "";
    const isFixture = /^seed-fixture(?:\s|$)/.test(modelName);
    const canSeed = Boolean(modelName && !modelName.startsWith("local-") && !isFixture && !stale);
    const scoresByDim = new Map<string, number[]>();
    for (const item of canSeed ? criteria : []) {
      if (item.rawScore != null && Number.isFinite(item.rawScore)) {
        const arr = scoresByDim.get(item.dimensionKey) ?? [];
        arr.push(item.rawScore);
        scoresByDim.set(item.dimensionKey, arr);
      }
    }
    for (const [k, arr] of scoresByDim.entries()) {
      dimScores[k] = arr.reduce((a, b) => a + b, 0) / arr.length;
    }

    // screening_results.evidence_coverage is already in percentage points.
    const coveragePct = stale || isFixture ? 0 : Math.max(0, Math.min(100, latestRun?.coverage ?? 0));
    const unresolvedRedFlags = comp.deal.redFlags.length;
    const conflictCount = comp.conflicts.length;

    // Manual and confirmed Copilot notes both use this audit action.
    const rows = this.sqlite.prepare(
      "SELECT after_value FROM audit_events WHERE deal_id=? AND action='deal.partner_note' ORDER BY occurred_at DESC,id DESC LIMIT 50",
    ).all(dealId) as Array<{ after_value: string }>;
    const notesText = rows.map(({ after_value }) => {
      try {
        const value = JSON.parse(after_value)?.text;
        return typeof value === "string" ? value : "";
      } catch { return ""; }
    }).join("\n");

    return {
      overallScore: canSeed ? latestRun?.score ?? null : null,
      coveragePct,
      unresolvedRedFlags,
      conflictCount,
      publicLeadCount,
      verifiedEvidenceCount,
      totalEvidenceCount: activeEvidence.length,
      notesText,
      dimScores,
    };
  }

  private mergeDecisionInput(
    defaults: DealDecisionModelInput,
    patch: Partial<DealDecisionModelInput> | null,
  ): DealDecisionModelInput {
    if (!patch) return defaults;
    const pTree = patch.tree;
    const stage = (base: StageRiskMatrix, changes?: Partial<StageRiskMatrix>): StageRiskMatrix => {
      const next = { ...base };
      for (const key of Object.keys(base) as Array<keyof StageRiskMatrix>) {
        next[key] = { ...base[key], ...changes?.[key] };
        const reason = next[key].rationale;
        if (reason !== undefined && (typeof reason !== "string" || reason.length > 500)) throw new Error("invalid_decision_rationale");
        checkNumber(next[key].probability, 0, 1, "probability");
        checkNumber(next[key].uncertainty, 0, 0.45, "uncertainty");
      }
      return next;
    };
    const merged: DealDecisionModelInput = {
      tree: {
        stages: {
          earlyStage: stage(defaults.tree.stages.earlyStage, pTree?.stages?.earlyStage),
          crossChasm: stage(defaults.tree.stages.crossChasm, pTree?.stages?.crossChasm),
          massMarket: stage(defaults.tree.stages.massMarket, pTree?.stages?.massMarket),
        },
        leaderShareOfMassMarket: pTree?.leaderShareOfMassMarket ?? defaults.tree.leaderShareOfMassMarket,
        alsoRanShareOfChasmOnly: pTree?.alsoRanShareOfChasmOnly ?? defaults.tree.alsoRanShareOfChasmOnly,
        outcomeMultiples: {
          ...defaults.tree.outcomeMultiples,
          ...(pTree?.outcomeMultiples ?? {}),
        },
        hurdlePwMoi: pTree?.hurdlePwMoi ?? defaults.tree.hurdlePwMoi,
      },
      zeusFrontPage: {
        ...defaults.zeusFrontPage,
        ...(patch.zeusFrontPage ?? {}),
        catalysts: Array.isArray(patch.zeusFrontPage?.catalysts)
          ? patch.zeusFrontPage.catalysts
          : defaults.zeusFrontPage.catalysts,
      },
      isFollowOn: typeof patch.isFollowOn === "boolean" ? patch.isFollowOn : defaults.isFollowOn,
      cleanSheetTestPassed:
        patch.cleanSheetTestPassed !== undefined ? patch.cleanSheetTestPassed : defaults.cleanSheetTestPassed,
      biasResolutions: {
        ...defaults.biasResolutions,
        ...(patch.biasResolutions ?? {}),
      },
    };
    const { tree, zeusFrontPage: page } = merged;
    checkNumber(tree.hurdlePwMoi, 0.5, Number.MAX_SAFE_INTEGER, "hurdlePwMoi");
    checkNumber(tree.leaderShareOfMassMarket, 0, 1, "leaderShareOfMassMarket");
    checkNumber(tree.alsoRanShareOfChasmOnly, 0, 1, "alsoRanShareOfChasmOnly");
    for (const [key, value] of Object.entries(tree.outcomeMultiples)) checkNumber(value, 0, Number.MAX_SAFE_INTEGER, key);
    for (const [key, value] of Object.entries(merged.biasResolutions)) {
      if (!value || !["open", "mitigated", "accepted"].includes(value.status) || typeof value.note !== "string") {
        throw new Error("invalid_review_" + key);
      }
      if (value.status !== "open" && !value.note.trim()) {
        merged.biasResolutions[key as keyof typeof merged.biasResolutions] = { status: "open", note: "" };
      }
    }
    if (![page.whatChanged, page.variantPerception, page.marketMissing, page.valueTrapDefense].every(v => typeof v === "string") ||
        page.catalysts.some(c => !c || typeof c.event !== "string" || !c.event.trim() || typeof c.horizon !== "string" || !c.horizon.trim()) ||
        typeof page.isCheapLooking !== "boolean" || (merged.cleanSheetTestPassed !== null && typeof merged.cleanSheetTestPassed !== "boolean")) {
      throw new Error("invalid_decision_review");
    }
    if (!merged.isFollowOn) merged.cleanSheetTestPassed = null;
    return merged;
  }

  getDealDecision(dealId: string, comp = this.workspace.company(dealId)): DealDecisionPayload {
    const signals = this.extractSignals(dealId, comp);
    const defaults = buildDefaultDecisionModel(signals);
    const saved = this.sqlite
      .prepare("SELECT decision_input_json,updated_at FROM vc_deal_decision_models WHERE deal_id=?")
      .get(dealId) as { decision_input_json: string; updated_at: number } | undefined;

    let input = defaults;
    let previous: DealDecisionPayload["previous"];
    let savedBy: string | undefined;
    let invalidSavedModel = false;
    if (saved) {
      try {
        const parsed = JSON.parse(saved.decision_input_json) as Partial<DealDecisionModelInput>;
        if (!parsed?.tree) throw new Error("invalid_saved_model");
        assertStoredTree(parsed.tree, defaults.tree);
        input = this.mergeDecisionInput(defaults, parsed);
        const meta = parsed as { previous?: DealDecisionPayload["previous"]; savedBy?: string };
        if (typeof meta.savedBy === "string") savedBy = meta.savedBy;
        if (meta.previous?.tree) {
          assertStoredTree(meta.previous.tree, defaults.tree);
          const { tree } = this.mergeDecisionInput(defaults, { tree: meta.previous.tree });
          previous = { tree, pwMoi: evaluateDecisionTree(tree).pwMoi, initial: meta.previous.initial === true };
        }
      } catch {
        input = defaults;
        invalidSavedModel = true;
      }
    }

    const tree = evaluateDecisionTree(input.tree);
    const biases = evaluateCognitiveBiases(input, tree, signals);

    return {
      dealId,
      input,
      tree,
      biases,
      signals,
      persisted: Boolean(saved) && !invalidSavedModel,
      ...(saved && !invalidSavedModel ? { savedAt: new Date(saved.updated_at).toISOString(), ...(savedBy ? { savedBy } : {}), ...(previous ? { previous } : {}) } : {}),
      invalidSavedModel,
    };
  }

  saveDealDecision(dealId: string, patch: Partial<DealDecisionModelInput>, actor?: string): DealDecisionPayload {
    const current = this.getDealDecision(dealId);
    if (Object.values(patch.biasResolutions ?? {}).some(r => r?.status !== "open" && !r?.note?.trim())) {
      throw new Error("decision_review_note_required");
    }
    const merged = this.mergeDecisionInput(current.input, patch);
    // Keep the preceding economic scenario, not another copy each time a note changes.
    const economics = (tree: DealDecisionModelInput["tree"]) =>
      JSON.stringify(tree, (key, value) => key === "rationale" ? undefined : value);
    const previous = economics(merged.tree) !== economics(current.input.tree)
      ? { tree: current.input.tree, initial: !current.persisted } : current.previous;
    this.sqlite
      .prepare(
        `INSERT INTO vc_deal_decision_models (deal_id, decision_input_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(deal_id) DO UPDATE SET decision_input_json=excluded.decision_input_json, updated_at=excluded.updated_at`,
      )
      .run(dealId, JSON.stringify({ ...merged, previous, savedBy: actor }), Date.now());
    return this.getDealDecision(dealId);
  }

  getPortfolioSimulator(): FundPortfolioSimPayload {
    const fund = this.sqlite.prepare(
      "SELECT id,fund_size,base_currency FROM funds WHERE deleted_at IS NULL ORDER BY created_at,id LIMIT 1",
    ).get() as { id: string; fund_size: number | null; base_currency: string } | undefined;
    const currency = fund?.base_currency || "USD";
    const fundId = fund?.id || "default";
    const defaults = buildDefaultPortfolioSimulatorInput(fund?.fund_size);
    // Legacy scenarios always used USD. Do not relabel them after a currency change.
    const saved = this.sqlite.prepare(
      "SELECT sim_input_json FROM vc_fund_portfolio_sim WHERE profile_id IN (?,?) ORDER BY profile_id=? DESC LIMIT 1",
    ).get(`${fundId}:${currency}`, currency === "USD" ? "default" : null, `${fundId}:${currency}`) as { sim_input_json: string } | undefined;

    let parsed: Partial<PortfolioSimulatorInput> | null = null;
    if (saved?.sim_input_json) {
      try {
        parsed = JSON.parse(saved.sim_input_json) as Partial<PortfolioSimulatorInput>;
      } catch {
        parsed = null;
      }
    }

    const candidate = { ...defaults, ...(parsed ?? {}) };
    const invalidSavedModel = Boolean(saved) && (!parsed || portfolioInputIssue(parsed as PortfolioSimulatorInput) !== null);
    const input = invalidSavedModel ? defaults : candidate;
    return {
      currency,
      fundId,
      invalidSavedModel,
      input,
      output: simulateVcPortfolio(input),
      persisted: Boolean(parsed) && !invalidSavedModel,
    };
  }

  savePortfolioSimulator(patch: Partial<PortfolioSimulatorInput>): FundPortfolioSimPayload {
    const current = this.getPortfolioSimulator();
    const merged: PortfolioSimulatorInput = { ...current.input, ...patch };
    const issue = portfolioInputIssue(merged);
    if (issue) throw new Error("invalid_portfolio_" + issue);
    if (!simulateVcPortfolio(merged).currentScenario.feasible) throw new Error("invalid_portfolio_ownership");
    this.sqlite
      .prepare(
        `INSERT INTO vc_fund_portfolio_sim (profile_id, sim_input_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(profile_id) DO UPDATE SET sim_input_json=excluded.sim_input_json, updated_at=excluded.updated_at`,
      )
      .run(`${current.fundId}:${current.currency}`, JSON.stringify(merged), Date.now());
    return this.getPortfolioSimulator();
  }
}
