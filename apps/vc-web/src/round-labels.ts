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
