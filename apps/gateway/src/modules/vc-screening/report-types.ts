export interface ReviewedCriterion {
  criterionKey: string; dimensionKey: string; label: string; weightBps: number
  originalScore: number | null; score: number | null; rationale: string; evidenceIds: string[]
}
export interface ModuleReview {
  id: string; runId: string; dimensionKey: string; version: number; action: 'approve' | 'edit' | 'flag'
  reason: string; criteria: ReviewedCriterion[]; sourceResultId: string; reviewer: string; createdAt: string
}
export interface ModuleReviewInput {
  dimensionKey: string; action: 'approve' | 'edit' | 'flag'; reason: string; expectedReviewId: string | null
  criteria?: Array<{ criterionKey: string; score: number | null; rationale: string; evidenceIds: string[] }>
}
export interface ReportInput {
  requestId: string; reviewIds: string[]; finalDecision: 'reject' | 'watch' | 'watch_requires_review' | 'proceed'; decisionReason: string
  support: string; against: string; unknowns: string; conflicts: string; nextActions: string; evidenceIds: string[]
}
export interface ReportSnapshot {
  id: string; version: number; generatedAt: string; reviewer: string; companyName: string; dealId: string; stage: string
  runId: string; sourceResultId: string; model: string; rubricVersionId: string; rubricVersion: number; rubricContentHash: string
  originalScore: number | null; originalCoverage: number; reviewedScore: number | null; reviewedCoverage: number; fundFit: string
  aiSuggestion: string; finalDecision: string; decisionReason: string; decisionOverrideId: string
  support: string; against: string; unknowns: string; conflicts: string; nextActions: string
  modules: ModuleReview[]
  citations: Array<{ id: string; label: string; quote: string; sourceVersionId: string; version: number; materialTitle: string; locationType: string; locationValue: string; contentHash: string }>
  sourceWarnings: string[]
  openConflicts: Array<{ id: string; summary: string; evidenceIds: string[] }>
  missing: Array<{ dimensionKey: string; reason: string }>
}
export interface ReportDto { id: string; version: number; contentHash: string; snapshot: ReportSnapshot; warnings: string[] }
