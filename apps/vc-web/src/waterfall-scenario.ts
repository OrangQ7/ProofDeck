import type { WaterfallResponseDto, WaterfallTermsStatus } from "./api";

export function waterfallTermsLabel(status: WaterfallTermsStatus | undefined, zh: boolean): string {
  if (status === "verified") return zh ? "有原文支持、已核验" : "Verified against source documents";
  if (status === "entered") return zh ? "条款已录入 · 待核验" : "Entered terms · verification pending";
  return zh ? "推演假设 · 未核验条款" : "Hypothetical scenario · unverified terms";
}

export function describeDilution(waterfall: WaterfallResponseDto, zh: boolean): string {
  const { scenario, output, input } = waterfall;
  const local = input.dilutionMode === "local";
  const postPool = input.esopTiming === "post_money" && input.esopPoolPct > 0;
  const diff = Math.round((output.newInvestorFinalExitPct - scenario.baselineExitOwnershipPct) * 100) / 100;
  if (!local && !postPool && !diff && scenario.baselineDilutionPct === scenario.activeDilutionPct) {
    return zh
      ? `跟随估值基准 · 后续融资累计稀释 ${scenario.activeDilutionPct}% · 本基金退出股比 ${output.newInvestorFinalExitPct}%`
      : `Valuation baseline · Follow-on dilution ${scenario.activeDilutionPct}% · Fund exit stake ${output.newInvestorFinalExitPct}%`;
  }
  const mode = local ? (zh ? "自定义轮次" : "Custom rounds") : (zh ? "基准轮次" : "Baseline rounds");
  const pool = postPool ? (zh ? "，叠加投后期权池" : " plus post-money pool") : "";
  const diffNote = diff ? (zh ? `（差 ${diff.toFixed(2)} 个百分点）` : ` (${diff.toFixed(2)} pp difference)`) : "";
  return zh
    ? `估值基准的退出股比 ${scenario.baselineExitOwnershipPct}% · ${mode}累计稀释 ${scenario.activeDilutionPct}%${pool}，本基金退出股比 ${output.newInvestorFinalExitPct}%${diffNote}`
    : `Valuation baseline exit stake ${scenario.baselineExitOwnershipPct}% · ${mode} dilute by ${scenario.activeDilutionPct}%${pool}. Fund exit stake ${output.newInvestorFinalExitPct}%${diffNote}`;
}
