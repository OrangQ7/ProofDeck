import type { DashboardDeal, MemoryItem } from "./api";
import type { Locale } from "./i18n";
import { outsideEarlyTemplate } from "./stage-scope";

const VERDICT_MAP: Record<string, { zh: string; en: string }> = {
  proceed: { zh: "建议推进", en: "Proceed" },
  watch_requires_review: { zh: "复核后决定", en: "Review required" },
  watch: { zh: "观察补料", en: "Watch" },
  reject: { zh: "建议放弃", en: "Pass" },
};

/** Only summarize automated runs. A human decision can itself quote an earlier score. */
export function memoryDisplay(
  item: Pick<MemoryItem, "memoryType" | "content">,
  deal: Pick<DashboardDeal, "stage" | "sector" | "roundName" | "suggestedResult"> | undefined,
  locale: Locale,
): { summary: string; audit: string | null } {
  const raw = item.content;
  if (item.memoryType !== "deal_history") return { summary: raw, audit: null };
  const zh = locale === "zh";
  if (!deal || deal.suggestedResult === "check_only" || outsideEarlyTemplate(deal)) {
    return {
      summary: !deal
        ? (zh ? "历史初筛记录，当前项目信息不可用。" : "Archived screening. Current deal information unavailable.")
        : (zh ? "当前仅核对材料。旧评分保留在审计详情中。" : "Evidence checks only. Prior scores remain in the audit details."),
      audit: raw,
    };
  }
  const hasInternal = /Run\s+[a-f0-9-]{8,}|watch_requires_review|Score\s+\d+|Coverage\s+\d+%/i.test(raw);
  if (!hasInternal) return { summary: raw, audit: null };
  const score = raw.match(/Score\s+(\d+(?:\.\d+)?)/i)?.[1];
  const cov = raw.match(/Coverage\s+(\d+(?:\.\d+)?%)/i)?.[1];
  const verdictKey = raw.match(/\b(watch_requires_review|proceed|watch|reject)\b/i)?.[1]?.toLowerCase();
  const verdictText = verdictKey && VERDICT_MAP[verdictKey] ? VERDICT_MAP[verdictKey][locale] : null;
  const parts: string[] = [];
  if (verdictText) parts.push(verdictText);
  if (score) parts.push(zh ? `初筛评分 ${score}` : `Score ${score}`);
  if (cov) parts.push(zh ? `引用覆盖 ${cov}` : `Citation coverage ${cov}`);
  const summary = parts.length > 0
    ? parts.join(" · ")
    : raw.replace(/Run\s+[a-f0-9-]{8,}\s*[·:|-]?\s*/gi, "").trim();
  return { summary: zh ? `历史初筛 · ${summary}` : `Past screening · ${summary}`, audit: raw };
}
