import type { DashboardDeal } from "./api";

import { hasTemplate, outsideEarlyTemplate, STAGE_UNCONFIRMED } from "../../shared/screening-scope";
export * from "../../shared/screening-scope";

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
