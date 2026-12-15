import type { DashboardDeal } from "./api";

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

/** Relabel an early-stage red-line verdict as "extract and check only" for deals outside the templates. */
export function scopeDeal<T extends DashboardDeal>(deal: T): T {
  if (!outsideEarlyTemplate(deal)) return deal;
  return {
    ...deal,
    fundFit: deal.fundFit === "fail" ? "out_of_scope" : deal.fundFit,
    suggestedResult: deal.suggestedResult === "reject" || !deal.suggestedResult ? "check_only" : deal.suggestedResult,
    // The stored reason ("不符合基金硬性条件") is the early-stage red line talking; say what the page does instead.
    suggestionReason: deal.fundFit === "fail" || deal.suggestedResult === "reject" || !deal.suggestedResult
      ? hasTemplate(deal.stage)
        ? "硬件或 B 轮以后的项目：只做数字抽取与核对，不套早期 SaaS 评分红线"
        : `「${deal.stage || STAGE_UNCONFIRMED}」没有早期评分模板：只做数字抽取、原文核对和补件`
      : deal.suggestionReason,
  };
}
