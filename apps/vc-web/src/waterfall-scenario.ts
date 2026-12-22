import type { WaterfallInputDto, WaterfallResponseDto, WaterfallTermsStatus } from "./api";
import { baselineDilutionRounds } from "../../gateway/src/modules/vc-screening/waterfall-engine";

export function switchDilutionMode(
  draft: WaterfallInputDto, next: "baseline" | "local", saved: WaterfallResponseDto,
): WaterfallInputDto {
  const local = draft.dilutionMode === "local" ? draft.futureRounds : draft.localFutureRounds ?? draft.futureRounds;
  // The cumulative percentage is rounded for display. Reuse the exact schedule
  // from the server even when reopening a custom scenario or a split baseline.
  const baseline = saved.scenario.baselineRounds ?? (saved.input.dilutionMode === "baseline"
    ? saved.input.futureRounds : baselineDilutionRounds(saved.scenario.baselineDilutionPct / 100));
  return { ...draft, dilutionMode: next, futureRounds: next === "baseline" ? baseline : local, localFutureRounds: local };
}

export function waterfallTermsLabel(status: WaterfallTermsStatus | undefined, zh: boolean): string {
  if (status === "verified") return zh ? "有原文支持、已核验" : "Verified against source documents";
  if (status === "entered") return zh ? "条款已录入 · 待核验" : "Entered terms · verification pending";
  return zh ? "推演假设 · 未核验条款" : "Hypothetical scenario · unverified terms";
}

export function describeDilution(waterfall: WaterfallResponseDto, zh: boolean): string {
  const { scenario, output, input } = waterfall;
  const local = input.dilutionMode === "local";
  const postPool = input.esopTiming === "post_money" && input.esopPoolPct > 0;
  const diff = output.newInvestorFinalExitPct - scenario.baselineExitOwnershipPct;
  if (!local && !postPool && !diff && scenario.baselineDilutionPct === scenario.activeDilutionPct) {
    return zh
      ? `跟随估值基准 · 后续融资累计稀释 ${scenario.activeDilutionPct}% · 本基金退出股比 ${output.newInvestorFinalExitPct}%`
      : `Valuation baseline · Follow-on dilution ${scenario.activeDilutionPct}% · Fund exit stake ${output.newInvestorFinalExitPct}%`;
  }
  const mode = local ? (zh ? "自定义轮次" : "Custom rounds") : (zh ? "基准轮次" : "Baseline rounds");
  const poolPct = Number((input.esopPoolPct * 100).toFixed(6));
  const pool = postPool ? (zh ? `，另计投后期权池 ${poolPct}%` : ` plus a ${poolPct}% post-money option pool`) : "";
  const delta = Math.abs(diff) < 0.01 ? Number(diff.toPrecision(3)) : diff.toFixed(2);
  const diffNote = diff ? (zh ? `（较基准 ${diff > 0 ? "+" : ""}${delta} 个百分点）` : ` (${diff > 0 ? "+" : ""}${delta} pp vs baseline)`) : "";
  return zh
    ? `估值基准累计稀释 ${scenario.baselineDilutionPct}%，退出股比 ${scenario.baselineExitOwnershipPct}% · ${mode}累计稀释 ${scenario.activeDilutionPct}%${pool}，本基金退出股比 ${output.newInvestorFinalExitPct}%${diffNote}`
    : `Valuation baseline · ${scenario.baselineDilutionPct}% dilution, ${scenario.baselineExitOwnershipPct}% exit stake. ${mode} · ${scenario.activeDilutionPct}% dilution${pool}, ${output.newInvestorFinalExitPct}% fund exit stake${diffNote}`;
}
