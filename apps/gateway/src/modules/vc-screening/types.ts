export interface VcDealSummary {
  id: string;
  companyId: string;
  companyName: string;
  sector: string | null;
  geography: string | null;
  stage: string;
  roundName: string;
  requestedCheckSize: number | null;
  status: string;
  owner: string | null;
  nextAction: string | null;
  screeningScore: number | null;
  evidenceCoverage: number | null;
  fundFit: "pass" | "fail" | "unknown" | null;
  suggestedResult: "reject" | "watch" | "watch_requires_review" | "proceed" | null;
  evidenceCount: number;
  updatedAt: string;
}

export interface VcEvidenceItem {
  id: string;
  materialId: string;
  materialTitle: string;
  sourceVersionId: string;
  sourceVersion: number;
  locationType: "page" | "paragraph" | "timestamp" | "cell" | "url-fragment";
  locationValue: string;
  quotedText: string;
  evidenceType: "founder_claim" | "verified_fact" | "external_evidence" | "analyst_note";
  contentHash: string;
  blockIndex: number | null;
  locatorMetadata: Record<string, unknown>;
  disabledAt: string | null;
  disabledReason: string | null;
  supersedesId: string | null;
  createdBy: string;
  storageFileId: string | null;
  mimeType: string | null;
  parsedContentHash: string | null;
  rightsClass: "user_provided" | "public" | "licensed";
  aiProcessingAllowed: boolean;
  storageAllowed: boolean;
  /** Collected by External DD web search: may concern another company and is never verification. */
  publicLead: boolean;
}

export interface VcClaimItem {
  id: string; dealId: string; claimText: string;
  claimType: "founder_claim" | "verified_fact" | "inference" | "analyst_note";
  verificationState: "confirmed" | "plausible" | "unsupported" | "conflict" | "unknown";
  confidence: number | null; entityKey: string | null; dimensionKey: string | null; criterionKey: string | null;
  metricKey: string | null; valueType: string | null; normalizedValueNumeric: number | null;
  normalizedValueText: string | null; normalizedUnit: string | null; periodLabel: string | null;
  extractionMethod: string; sourceFingerprint: string | null; createdBy: string;
  evidence: Array<{ id: string; relationship: "supports" | "refutes" | "context"; quotedText: string; materialTitle: string; sourceVersion: number; locationType: VcEvidenceItem["locationType"]; locationValue: string }>;
}

export interface VcClaimConflict {
  id: string; dealId: string; entityKey: string; metricKey: string; periodLabel: string;
  normalizedUnit: string | null; status: "open" | "resolved" | "dismissed";
  conflictKind: "value_mismatch" | "unit_mismatch"; summary: string; members: VcClaimItem[];
  /** Set when an analyst closed the conflict by hand; system dismissals leave it null. */
  resolvedBy?: string | null; resolutionNote?: string | null; resolvedAt?: string | null;
}

export interface VcMissingInformation {
  id: string; dealId: string; rubricVersionId: string; dimensionKey: string; criterionKey: string;
  criterionLabel: string; status: "unknown" | "resolved"; reason: string; resolutionClaimId: string | null;
}

export interface VcRubricCriterion {
  id: string; dimensionKey: string; criterionKey: string; label: string; weightBps: number; ordinal: number;
  scoringGuide: string; requiredEvidence: string[]; scoreDefinitions: Record<string, string>; criticalRedFlags: string[];
}

export interface VcRubricHardGate {
  id: string; gateKey: string; label: string; field: string; operator: "in" | "not_in" | "between"; expectedValue: unknown; ordinal: number;
}

export interface VcRubricVersion {
  id: string; fundId: string; stage: string; version: number; status: "draft" | "published" | "superseded"; name: string;
  changeNote: string | null; contentHash: string | null; supersedesId: string | null; publishedAt: string | null;
  totalWeightBps: number; criteria: VcRubricCriterion[]; hardGates: VcRubricHardGate[];
}

export interface VcFundSettings {
  fund: { id: string; name: string; thesis: string; baseCurrency: string; targetStages: string[]; targetSectors: string[]; targetGeographies: string[]; checkSizeMin: number | null; checkSizeMax: number | null; defaultCheckSize: number | null; fundSize: number | null; hardExclusions: string[] };
  rubrics: VcRubricVersion[];
}

export interface VcFundFitResult { status: "pass" | "fail" | "unknown"; rubricVersionId: string; rubricContentHash: string; gates: Array<{ gateKey: string; label: string; status: "pass" | "fail" | "unknown"; actualValue: unknown; expectedValue: unknown }> }

export interface VcTimelineEvent {
  id: string;
  type: "status" | "material" | "screening" | "decision" | "audit";
  occurredAt: string;
  title: string;
  detail: string | null;
  entityId: string;
}

export interface VcWorkspaceSnapshot {
  seeded: boolean;
  fund: { id: string; name: string; thesis: string; baseCurrency: string } | null;
  rubric: { id: string; stage: string; version: number; name: string; dimensions: Array<{ key: string; label: string; weightBps: number }> } | null;
  memories: Array<{ id: string; memoryType: string; content: string; status: string }>;
  deals: VcDealSummary[];
}
