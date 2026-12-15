/**
 * ProofDeck IFTE0012 Financial Forensics Service
 *
 * Manages per-deal persisted Financial Forensics models in an isolated SQLite table
 * (`vc_deal_forensics_models`) and auto-hydrates initial detections from primary deal
 * evidence (never public leads) and live VCM valuation assumptions.
 */

import type { ArrBasis } from "./transaction-terms.js";
import type Database from "better-sqlite3";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";
import type { VcDealAnalyticsService } from "./deal-diagnostics-service.js";
import {
  buildDefaultForensicsInput,
  evaluateFinancialForensics,
  MOAT_CATALOG,
  type FinancialForensicsInput,
  type FinancialForensicsOutput,
} from "./financial-forensics-engine.js";

function checkForensics(input: FinancialForensicsInput) {
  const invalid = (name: string): never => { throw new Error("请核对财务穿透参数 " + name); };
  const number = (value: unknown, field: string, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)) invalid(field);
  };
  const allowed = (value: string | null, field: string, options: string[]) => {
    if (value !== null && !options.includes(value)) invalid(field);
  };
  if (typeof input.currency !== "string" || !/^[A-Z]{3}$/.test(input.currency)) invalid("currency");
  const b = input.evBridge;
  if (!["option_deducted_undiluted", "conversion_diluted"].includes(b.shareCountMethod)) invalid("shareCountMethod");
  for (const [key, value] of Object.entries(b)) {
    if (key === "shareCountMethod") continue;
    number(value, key);
    if (key.endsWith("SharesM") && value != null && value < 1e-6) invalid(key);
  }
  if (b.undilutedSharesM != null && b.dilutedSharesM != null && b.dilutedSharesM < b.undilutedSharesM) {
    throw new Error("完全稀释股数不能小于未稀释股数。股数单位为百万股。");
  }
  for (const [k, value] of Object.entries(input.workingCapital)) number(value, k, k === "netOperatingAssets" ? -Number.MAX_SAFE_INTEGER : 0);
  const c = input.commercial;
  allowed(c.businessModel, "businessModel", ["saas", "marketplace", "fintech_payments", "hybrid_1p_3p", "hardware_other"]);
  allowed(c.growthTactic, "growthTactic", ["create_new_market", "expand_usage_or_new_customers", "share_gain_fast_market", "bolt_on_ma", "price_war_or_incremental_share", "large_ma", "pure_price_hike"]);
  number(c.gmv, "gmv");
  number(c.netRevenue, "netRevenue");
  number(c.threePRevenueShare, "threePRevenueShare", 0, 1);
  for (const k of ["volumeGrowthPct", "priceMixGrowthPct", "reportedGrowthPct"] as const) number(c[k], k, -100);
  for (const k of ["maImpactPct", "fxImpactPct", "accountingImpactPct"] as const) {
    if (c[k] == null) invalid(k);
    number(c[k], k, -Number.MAX_SAFE_INTEGER);
  }
  const sources = input.moat.selectedSources;
  const known = new Set(MOAT_CATALOG.map(row => row.key));
  if (!Array.isArray(sources) || new Set(sources).size !== sources.length || sources.some(k => !known.has(k))) invalid("selectedSources");
  const m = input.maExit;
  allowed(m.archetype, "archetype", ["improve_target_ops", "consolidate_excess_capacity", "accelerate_market_access", "acquire_tech_or_skills", "industry_scalability", "pick_winners_early", "rollup_fragmented", "influence_pricing", "transformational_merger", "buy_cheap"]);
  number(m.claimedCostSynergyPct, "claimedCostSynergyPct");
  number(m.claimedRevenueSynergyPct, "claimedRevenueSynergyPct");
  number(m.assumedPremiumPct, "assumedPremiumPct", -100);
  number(input.longTermGrowthPct, "longTermGrowthPct", -100);
  number(input.assumedRoicPct, "assumedRoicPct", -Number.MAX_SAFE_INTEGER);
  const { claimsNetworkEffect, claimsNationalScale, fulfillmentIsLocal, hasTwoSidedValueProof } = input.moat;
  if ([claimsNetworkEffect, claimsNationalScale, fulfillmentIsLocal, hasTwoSidedValueProof, input.heavyIntangibleExpensing, m.startupReliesOnRollup]
    .some(value => typeof value !== "boolean")) invalid("boolean");
}

export class VcFinancialForensicsService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly workspace: VcCompanyWorkspaceService,
    private readonly analytics: VcDealAnalyticsService,
  ) {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS vc_deal_forensics_models (
        deal_id TEXT PRIMARY KEY,
        forensics_input_json TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private hydrateFromEvidence(dealId: string, base: FinancialForensicsInput): FinancialForensicsInput {
    const comp = this.workspace.company(dealId);
    const primaryText = comp.evidence
      .filter((e) => !e.disabledAt && !e.publicLead)
      .map((e) => e.quotedText)
      .join("\n");

    const next: FinancialForensicsInput = {
      ...base,
      commercial: { ...base.commercial },
      moat: { ...base.moat, selectedSources: [...base.moat.selectedSources] },
      evBridge: { ...base.evBridge },
      workingCapital: { ...base.workingCapital },
      maExit: { ...base.maExit },
    };

    if (/(?:network\s+effect|网络效应|双边网络)/i.test(primaryText)) {
      next.moat.claimsNetworkEffect = true;
      // A phrase in a deck can identify a claim, but cannot verify causality.
      // Only a reviewer may confirm two-sided value creation.
    }
    if (/(?:gmv|gross\s+merchandise|交易总额|流水规模)/i.test(primaryText)) {
      next.commercial.businessModel = /(?:1p|自营|库存)/i.test(primaryText) ? "hybrid_1p_3p" : "marketplace";
    }
    if (/(?:roll-?up|并购整合|横向并购)/i.test(primaryText)) {
      next.maExit.startupReliesOnRollup = true;
      next.maExit.archetype = "rollup_fragmented";
    }

    return next;
  }

  getForensics(dealId: string): {
    input: FinancialForensicsInput;
    output: FinancialForensicsOutput;
    persisted: boolean;
    /** The VC sensitivity trial may have a different currency than an older saved bridge. */
    valuationCurrency: string;
    currentArr: number | null;
    arrBasis?: ArrBasis;
  } {
    const comp = this.workspace.company(dealId);
    const val = this.analytics.getValuation(dealId);

    const defaults = this.hydrateFromEvidence(
      dealId,
      buildDefaultForensicsInput({
        currency: val.input.currency,
        sector: comp.deal.sector,
      }),
    );

    const saved = this.sqlite
      .prepare("SELECT forensics_input_json FROM vc_deal_forensics_models WHERE deal_id=?")
      .get(dealId) as { forensics_input_json: string | null } | undefined;

    let input: FinancialForensicsInput = defaults;
    let persisted = false;
    if (saved?.forensics_input_json) {
      try {
        const parsed = JSON.parse(saved.forensics_input_json) as Partial<FinancialForensicsInput>;
        input = {
          ...defaults,
          ...parsed,
          legacyReviewRequired: parsed.legacyReviewRequired !== false,
          commercial: { ...defaults.commercial, ...(parsed.commercial ?? {}) },
          moat: { ...defaults.moat, ...(parsed.moat ?? {}) },
          evBridge: { ...defaults.evBridge, ...(parsed.evBridge ?? {}) },
          workingCapital: { ...defaults.workingCapital, ...(parsed.workingCapital ?? {}) },
          maExit: { ...defaults.maExit, ...(parsed.maExit ?? {}) },
        };
        checkForensics(input);
        persisted = true;
      } catch {
        throw new Error("已保存的财务穿透数据无法解析，请核对原始记录。");
      }
    }

    return {
      input,
      output: evaluateFinancialForensics(input, val.input),
      persisted,
      valuationCurrency: val.input.currency,
      currentArr: val.input.currentArr,
      ...(val.input.arrBasis ? { arrBasis: val.input.arrBasis } : {}),
    };
  }

  saveForensics(dealId: string, patch: Partial<FinancialForensicsInput>) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("请输入有效的财务穿透参数。");
    const previous = this.getForensics(dealId);
    const current = previous.input;
    if (patch.currency !== undefined && patch.currency !== current.currency) throw new Error("币种已变更，请先重新加载，不能直接更改已录入金额的币种。");
    for (const key of ["commercial", "moat", "evBridge", "workingCapital", "maExit"] as const) {
      const value = patch[key];
      if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) throw new Error("请核对财务穿透参数 " + key);
    }
    const merged: FinancialForensicsInput = {
      ...current,
      ...patch,
      legacyReviewRequired: current.legacyReviewRequired === true && patch.legacyReviewRequired !== false,
      commercial: { ...current.commercial, ...(patch.commercial ?? {}) },
      moat: { ...current.moat, ...(patch.moat ?? {}) },
      evBridge: { ...current.evBridge, ...(patch.evBridge ?? {}) },
      workingCapital: { ...current.workingCapital, ...(patch.workingCapital ?? {}) },
      maExit: { ...current.maExit, ...(patch.maExit ?? {}) },
    };

    // Validate and evaluate before the write so a broken patch cannot poison future reads.
    checkForensics(merged);
    const output = evaluateFinancialForensics(merged, this.analytics.getValuation(dealId).input);
    const now = Date.now();
    this.sqlite
      .prepare(
        `INSERT INTO vc_deal_forensics_models (deal_id, forensics_input_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(deal_id) DO UPDATE SET forensics_input_json = excluded.forensics_input_json, updated_at = excluded.updated_at`,
      )
      .run(dealId, JSON.stringify(merged), now);

    return {
      ...previous,
      input: merged,
      output,
      persisted: true,
    };
  }
}
