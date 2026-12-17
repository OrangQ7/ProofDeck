import type { DocumentReview } from "./api";

interface ComparedReviewFigures {
  metric: string;
  period: string;
  basis: string;
  unit: string;
  amounts: number[];
}

/** Draft comparisons must not compare different currencies, units or unidentified time windows. */
export function comparableReviewDisagreements(reviews: readonly DocumentReview[]): ComparedReviewFigures[] {
  const groups = new Map<string, ComparedReviewFigures>();
  for (const review of reviews) for (const fact of review.facts) {
    if (fact.basis !== "reported" && fact.basis !== "ask") continue;
    const period = fact.period.normalize("NFKC").trim().replace(/\s+/g, " ");
    const unit = fact.unit?.normalize("NFKC").trim();
    if (!period || !unit || fact.amount == null || !Number.isFinite(fact.amount)) continue;
    const key = JSON.stringify([fact.metric, period.toLowerCase(), fact.basis, unit.toLowerCase()]);
    const group = groups.get(key) ?? { metric: fact.metric, period, basis: fact.basis, unit, amounts: [] };
    if (!group.amounts.includes(fact.amount)) group.amounts.push(fact.amount);
    groups.set(key, group);
  }
  return [...groups.values()].filter(group => group.amounts.length > 1);
}
