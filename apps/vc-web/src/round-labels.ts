import type { DashboardDeal } from "./api";
import { stageLabel } from "./text";

/** Disambiguate repeated issuers across overview charts and import destinations. */
export function roundLabels(deals: DashboardDeal[], zh: boolean) {
  const issuers = new Map<string, number>();
  const rounds = new Map<string, number>();
  const result = new Map<string, string>();
  const label = (d: DashboardDeal) => stageLabel(d.roundName || d.stage, zh);
  const key = (d: DashboardDeal) => JSON.stringify([d.companyId, label(d)]);
  for (const d of deals) {
    issuers.set(d.companyId, (issuers.get(d.companyId) ?? 0) + 1);
    rounds.set(key(d), (rounds.get(key(d)) ?? 0) + 1);
  }
  for (const d of deals) {
    if (issuers.get(d.companyId) === 1) continue;
    const suffix = rounds.get(key(d)) === 1 ? "" : " · #" + d.id.slice(0, 6);
    result.set(d.id, label(d) + suffix);
  }
  return result;
}

/** Only canonicalize whole common round labels. Extensions are distinct financings. */
export function canonicalFilingRound(value: string | null | undefined): string {
  const label = value?.normalize("NFKC").trim().replace(/\s+/g, " ") ?? "";
  const compact = label.toLowerCase().replace(/\s+/g, "").replace(/(?:round|轮)$/, "");
  if (/^pre[-‐‑‒–—]?seed$/.test(compact)) return "Pre-seed";
  if (compact === "seed" || compact === "种子") return "Seed";
  const series = /^(?:series)?([a-l])$/.exec(compact);
  return series ? "Series " + series[1]!.toUpperCase() : label;
}

export function canFileReviewedRound(deal: Pick<DashboardDeal, "roundName" | "stage">, reviewedRound: string | null | undefined): boolean {
  const target = canonicalFilingRound(reviewedRound).toLowerCase();
  return !target || canonicalFilingRound(deal.roundName?.trim() || deal.stage).toLowerCase() === target;
}
