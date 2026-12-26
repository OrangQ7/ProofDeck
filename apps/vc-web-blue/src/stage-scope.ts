import { investmentView } from "./pipeline";
import type { CompanyWorkspace, DashboardDeal } from "./api";

/**
 * The fund's scoring templates (Pre-seed / Seed / Series A, B2B software) were written for early-stage software.
 * Hardware companies and Series B-and-later rounds can still be uploaded, extracted and cross-checked,
 * but the early-stage red lines must not be shown as a verdict on them.
 */
/** Stages the fund has scoring templates for. Anything else (Series C, "阶段未确认", "B 轮及以后") is extract-and-check only. */
export const TEMPLATE_STAGES = ["Pre-seed", "Seed", "Series A"] as const;
export const STAGE_UNCONFIRMED = "阶段未确认";
export const STAGE_LATER = "B 轮及以后";
export function hasTemplate(stage: string | null | undefined): boolean {
  return TEMPLATE_STAGES.some((item) => item.toLowerCase() === String(stage ?? "").trim().toLowerCase());
}

export function outsideEarlyTemplate(deal: Pick<DashboardDeal, "stage" | "sector"> & { roundName?: string | null }): boolean {
  if (!hasTemplate(deal.stage)) return true;
  const round = `${deal.roundName ?? ""} ${deal.stage ?? ""}`;
  const laterStage = /series\s*[b-h]\b|(?<![a-z])[b-h]\s*\+?\s*轮|pre-?ipo|\bipo\b|growth|上市|战略融资/i.test(round);
  const hardware = /硬件|机器人|芯片|半导体|设备|制造|智驾|无人机|储能|智能影像|影像|相机|robot|hardware|chip|semiconductor|device|drone|manufactur|camera|imaging/i.test(deal.sector ?? "");
  return laterStage || hardware;
}

/** A past template score must not rank a check-only project or enter sector averages. */
export function scopeDeal<T extends DashboardDeal>(deal: T): T {
  if (deal.suggestedResult !== "check_only" && !outsideEarlyTemplate(deal)) return investmentView(deal);
  return {
    ...deal,
    fundFit: "out_of_scope",
    suggestedResult: "check_only",
    screeningScore: null,
    evidenceCoverage: null,
    spikes: [],
    suggestionReason: null,
  };
}

export function scopeWorkspace(workspace: CompanyWorkspace): CompanyWorkspace {
  const deal = scopeDeal(workspace.deal);
  if (deal===workspace.deal) return workspace;
  return deal.suggestedResult === "check_only" ? { ...workspace, deal, runs: [] } : { ...workspace, deal };
}
