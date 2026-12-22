/** Dependency-free: both claim and evidence services need this policy at module initialization. */
export const PUBLIC_LEAD_SOURCE_KIND = "web";
/** A search hit stays a lead until an analyst explicitly verifies it. */
export function isPublicLead(sourceKind: unknown, evidenceType: unknown): boolean {
  return sourceKind === PUBLIC_LEAD_SOURCE_KIND && evidenceType !== "verified_fact";
}
