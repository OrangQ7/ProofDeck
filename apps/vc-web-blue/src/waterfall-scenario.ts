import type { WaterfallResponseDto, WaterfallTermsStatus } from "./api";

export function waterfallTermsLabel(status: WaterfallTermsStatus | undefined, zh: boolean): string {
  if (status === "verified") return zh ? "有原文支持、已核验" : "Verified against source documents";
  if (status === "entered") return zh ? "已录入真实条款 · 待核验" : "Entered actual terms · verification pending";
  return zh ? "推演假设 · 未核验条款" : "Hypothetical scenario · unverified terms";
}

export function describeDilution(waterfall: WaterfallResponseDto, zh: boolean): string {
  const { scenario, output, input } = waterfall;
  const mode = input.dilutionMode === "local" ? (zh ? "瀑布局部情景" : "Waterfall local scenario") : (zh ? "瀑布共享基准" : "Waterfall shared baseline");
  const diffNum = output.newInvestorFinalExitPct - scenario.baselineExitOwnershipPct;
  const diffNote = Math.abs(diffNum) >= 0.01
    ? (zh ? `（差 ${diffNum.toFixed(2)} 个百分点）` : ` (${diffNum.toFixed(2)} pp difference)`)
    : "";
  return zh
    ? `当前稀释口径：累计稀释 ${scenario.baselineDilutionPct}%，退出股比 ${scenario.baselineExitOwnershipPct}% · ${mode}：累计稀释 ${scenario.activeDilutionPct}%，退出股比 ${output.newInvestorFinalExitPct}%${diffNote}`
    : `Dilution baseline: ${scenario.baselineDilutionPct}% dilution, ${scenario.baselineExitOwnershipPct}% exit ownership · ${mode}: ${scenario.activeDilutionPct}% dilution, ${output.newInvestorFinalExitPct}% exit ownership${diffNote}`;
}
