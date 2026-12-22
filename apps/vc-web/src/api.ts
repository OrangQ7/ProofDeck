import { inDemo, demoApi } from "./case-mode";
import { getActor } from "./actor";

export const OPENAI_MODEL = "gpt-6.2-sol";
export const isSolModel = (id: unknown) => typeof id === "string" && /^gpt-6\.2-sol(?:-\d{4}-\d{2}-\d{2})?$/.test(id);

export interface DashboardDeal {
  id: string;
  companyId: string;
  companyName: string;
  stage: string;
  roundName: string;
  sector: string | null;
  geography: string | null;
  requestedCheckSize: number | null;
  owner: string | null;
  nextAction: string | null;
  fundFit: "pass" | "fail" | "unknown" | "out_of_scope" | null;
  mandateStale?: boolean;
  screeningScore: number | null;
  scoredCoverage?: number | null;
  evidenceCoverage: number | null;
  suggestedResult: "reject" | "watch" | "watch_requires_review" | "proceed" | "check_only" | null;
  latestRunId: string | null;
  model: string | null;
  unknownCount: number;
  incompleteModules: number;
  openConflicts: number;
  spikes?: Array<{ criterionKey: string; dimensionKey: string; label: string }>;
  dealBreakers?: Array<{ criterionKey: string; dimensionKey: string; label: string }>;
  isOutlierSpike?: boolean;
  attention: string[];
  redFlags: string[];
  suggestionReason: string | null;
  updatedAt?: string;
}

export interface PartnerNote {
  id: string;
  author: string;
  text: string;
  tag: string;
  createdAt: string;
}

export function convictionTier(score: number | null): { tier: string; cls: string } {
  if (score === null) return { tier: "—", cls: "pill-neutral" };
  if (score >= 78) return { tier: "A", cls: "pill-proceed" };
  if (score >= 68) return { tier: "B+", cls: "pill-proceed" };
  if (score >= 55) return { tier: "B", cls: "pill-watch" };
  if (score >= 35) return { tier: "C", cls: "pill-reject" };
  return { tier: "D", cls: "pill-reject" };
}

export interface ProfilePreview {
  reviewRevision?:string;
  name: string | null;
  stage: string | null;
  roundName: string | null;
  sector: string | null;
  geography: string | null;
  roundSize: { amount: number; currency: string } | null;
  website: string | null;
  description: string | null;
  duplicate: { id: string; name: string; dealCount: number } | null;
  defaultCheckSize: number | null;
}

export interface EvidenceItem {
  id: string;
  materialId: string;
  materialTitle: string;
  sourceVersionId: string;
  sourceVersion: number;
  locationType: string;
  locationValue: string;
  quotedText: string;
  evidenceType: "founder_claim" | "verified_fact" | "external_evidence" | "analyst_note";
  contentHash: string;
  disabledAt: string | null;
  disabledReason: string | null;
  aiProcessingAllowed: boolean;
  rightsClass: "user_provided" | "public" | "licensed";
  /** From External DD web search: may concern another company; never verification. */
  publicLead: boolean;
  mimeType?: string | null;
  storageAllowed?: boolean;
  storageFileId?: string | null;
  supersedesId?: string | null;
  blockIndex?: number | null;
  locatorMetadata?: Record<string, unknown>;
}

export interface OriginalPdfPage {
  pageNo: number;
  pageCount: number;
  png: string;
  lines: Array<{ text: string; top: number; height: number }>;
}

export interface ClaimConflict {
  id: string;
  metricKey: string;
  periodLabel: string;
  conflictKind: string;
  summary: string;
  status: string;
  members: Array<{
    id: string;
    claimText: string;
    normalizedValueNumeric: number | null;
    normalizedUnit: string | null;
    evidence: Array<{
      id: string;
      materialTitle: string;
      sourceVersion: number;
      locationType: string;
      locationValue: string;
      quotedText: string;
    }>;
  }>;
}

export interface WorkspaceCriterion {
  criterionKey: string;
  dimensionKey: string;
  label: string;
  weightBps: number | null;
  rawScore: number | null;
  confidence: number | null;
  rationale: string;
  evidenceIds: string[];
  /** At least one cited source is a verified fact or a public/licensed document; otherwise the score rests on founder-supplied material. */
  verified: boolean;
  unavailableEvidenceCount: number;
  conflictingEvidenceIds: string[];
  missingInformation: string[];
  inference: boolean;
}

export interface WorkspaceRun {
  id: string;
  status: string;
  model: string | null;
  rubricVersionId: string;
  rubricVersion: number;
  rubricStage: string;
  rubricName: string;
  createdAt: string;
  completedAt: string | null;
  score: number | null;
  coverage: number | null;
  fundFit: string | null;
  suggestedResult: string | null;
  summary: string | null;
  criteria: WorkspaceCriterion[];
  modules: Array<{ dimensionKey: string; status: string; error: string | null; risks: string[] }>;
}

export interface CompanyWorkspace {
  importReviews?:{title:string;id:string;review:DocumentReview}[];
  originalTransaction?: Partial<Record<"pre" | "round", {amount:number; currency:string; evidenceId:string}>>;
  filingFacts?: Array<{ metric: string; period: string; amount: number; unit: string; evidenceId: string }>;
  operatingFacts?: CompanyWorkspace["filingFacts"];
  mrrHistory?: Array<{ period: string; amount: number; currency: string; evidenceId: string }>;
  deal: DashboardDeal;
  company: { website: string | null; description: string | null };
  runs: WorkspaceRun[];
  evidence: EvidenceItem[];
  conflicts: ClaimConflict[];
  missing: Array<{ id: string; dimensionKey: string; criterionKey: string; criterionLabel: string; reason: string }>;
  timeline: Array<{ id: string; type: string; title: string; detail: string; occurredAt: string }>;
}

export interface MaterialItem {
  id: string;
  dealId: string;
  title: string;
  materialType: string;
  currentVersion: number;
  contentHash: string;
  byteSize: number | null;
  uploadedBy: string | null;
  processingStatus: "stored" | "processing" | "ready" | "failed";
  processingError: string | null;
  rightsClass: "user_provided" | "public" | "licensed";
  aiProcessingAllowed: boolean;
  storageAllowed: boolean;
  createdAt: string;
}

export function computeRankingScore(deal: Pick<DashboardDeal, "screeningScore" | "evidenceCoverage" | "scoredCoverage" | "fundFit">): number {
  if (deal.screeningScore === null) return deal.fundFit === "fail" ? -100 : -1;
  // Unknown criteria can have citations without supporting a score.
  const cov = Math.max(0, Math.min(100, deal.evidenceCoverage ?? 0, deal.scoredCoverage ?? 100)) / 100;
  const priorWeight = 0.4;
  const shrunk = (deal.screeningScore * cov + 50 * priorWeight) / (cov + priorWeight);
  const rounded = Math.round(shrunk * 10) / 10;
  return deal.fundFit === "fail" ? Math.round((rounded - 100) * 10) / 10 : rounded;
}

// ---- DD workflow (DRL, risk register, term asks, revenue quality, IC readiness) ----
export type DdLine = "commercial" | "financial" | "legal" | "hr" | "technology";
export type DrlStatus = "not_requested" | "requested" | "received" | "verified" | "discrepancy" | "not_applicable";
export type RiskLevel = 1 | 2 | 3;
export type RiskRating = "critical" | "significant" | "important_controllable" | "controlled" | "negligible";
export type RiskCategory = "commercial" | "financial" | "legal" | "hr" | "technology" | "esg";
export type MitigationType = "dd_action" | "deal_term" | "post_investment";
export type TermAskStatus = "proposed" | "in_term_sheet" | "agreed" | "dropped";
export type TermKey = "information_rights" | "pro_rata" | "protective_provisions" | "board_seat" | "drag_tag" | "redemption_registration" | "earn_out" | "condition_precedent" | "escrow_indemnity" | "founder_vesting" | "key_person" | "other";
export type RevenueType = "subscription" | "maintenance" | "perpetual_license" | "implementation" | "services" | "other";

export interface DrlItemDto {
  id: string; itemKey: string; line: DdLine; priority: "P0" | "P1";
  titleZh: string; titleEn: string; purposeZh: string; purposeEn: string; unblocks: string[];
  source: "template" | "gap" | "conflict" | "risk" | "manual"; status: DrlStatus;
  materialId: string | null; materialTitle: string | null; note: string | null; updatedAt: string; updatedBy: string | null;
}
export interface RiskReviewDto {
  action: "propose" | "exclude" | "reopen";
  evidenceIds?: string[];
  reviewer: string;
  reason: string;
  conflictId: string;
  reviewedAt: string;
}

export interface RiskDto {
  falsePositiveEligible: boolean;
  excludedFromGate: boolean;
  reviewHistory: RiskReviewDto[];
  id: string; sourceKey: string | null; category: RiskCategory; title: string; observation: string; evidenceIds: string[];
  likelihood: RiskLevel; impact: RiskLevel; exposureAmount: number | null; impactFromExposure: boolean;
  residualLikelihood: RiskLevel | null; residualImpact: RiskLevel | null; owner: string | null;
  mitigations: Array<{ id: string; type: MitigationType; description: string; drlItemId: string | null; termAskId: string | null; effective: boolean; reasonZh: string; reasonEn: string }>;
  inherentRating: RiskRating; residualRating: RiskRating; mitigated: boolean; residualIgnored: boolean; updatedAt: string;
}
export interface TermAskDto { id: string; termKey: TermKey; description: string; status: TermAskStatus; updatedAt: string }
export interface RevenueQualityInputDto {
  unit: "units" | "thousands" | "millions";
  currency?: "USD" | "GBP" | "EUR" | "CNY" | "SGD" | null;
  years: string[];
  revenueLines: Array<{ label: string; type: RevenueType; values: Record<string, number | null> }>;
  reportedArr: Record<string, number | null>;
  reportedEbitda: Record<string, number | null>;
  ebitdaAdjustments: Array<{ label: string; values: Record<string, number | null>; claimedOneOff: boolean }>;
  salesCapacity: { quotaCarryingReps: number | null; targetArr: number | null; targetYear: string | null; newArrPerRepBenchmark: number | null };
}
export interface RevenueQualityOutputDto {
  years: Array<{ year: string; totalRevenue: number | null; recurringRevenue: number | null; subscriptionRevenue: number | null; recurringPct: number | null; subscriptionPct: number | null; growthPct: number | null; ebitda: number | null; ebitdaMarginPct: number | null; addBacks: number; ebitdaExAddBacks: number | null; marginExAddBacksPct: number | null; ruleOf40: number | null; ruleOf40ExAddBacks: number | null }>;
  findings: Array<{ code: string; severity: "critical" | "warning" | "info"; titleZh: string; titleEn: string; detailZh: string; detailEn: string }>;
  salesCapacity: null | { newArrNeeded: number; years: number; perRepPerYear: number; repsNeeded: number | null };
}
export interface IcPlanDto {
  useOfFunds: string;
  milestones: Array<{ milestone: string; metric: string; targetDate: string }>;
  fundSupport: string[];
  exitOptions: Array<{ route: "strategic" | "financial" | "ipo" | "secondary"; name: string; rationale: string; verified: boolean }>;
}
export type JudgmentStatus = "unverified" | "in_progress" | "verified";
export type JudgmentIcImpact = "no_change" | "proceed_with_conditions" | "defer_ic";
export type JudgmentPriceImpact = "no_change" | "revisit_price";
export interface JudgmentSourceDto { claimId: string; value: string | null; quote: string; materialTitle: string | null; location: string | null; evidenceId: string | null }
export interface JudgmentNoteDto {
  id: string; subjectKey: string; status: JudgmentStatus; finding: string; verifiedValue: string | null; evidenceIds: string[];
  icImpact: JudgmentIcImpact; priceImpact: JudgmentPriceImpact; nextStep: string | null; drlItemId: string | null;
  sources: JudgmentSourceDto[]; author: string; createdAt: string;
  /** False: every cited passage is company material, so the figure is provisional. */
  independent: boolean;
  /** At least one passage the decision relied on was withdrawn or rewritten; recheck the joint support. */
  evidenceWithdrawn?: boolean;
}
export interface JudgmentSubjectDto {
  key: string; metricKey: string | null; periodLabel: string | null; open: boolean; sources: JudgmentSourceDto[];
  latest: JudgmentNoteDto | null; history: JudgmentNoteDto[];
  receivedEvidence?: Array<{ evidenceId: string; materialTitle: string; location: string; quote: string }>;
}

export interface DdWorkflowDto {
  decisionChecks?: import("../../gateway/src/modules/vc-screening/decision-checks").DecisionCheck[];
  /** "What changed our judgment": one subject per open conflict; records never change figures or the gate. */
  judgment?: JudgmentSubjectDto[];
  /** What "generate the checklist" would add or change; viewing a deal never writes. */
  suggestedRequests?: { add: number; bySource: Record<string, number>; close: number; reopen: number };
  dealOwner?: string | null;
  /** The person explicitly authorised to confirm risk exclusions; null means nobody can exclude yet. */
  /** Open hard conflicts not yet in the register; each counts as one critical item in the gate. */
  unregisteredConflicts?: Array<{ id: string; metricKey: string; periodLabel: string; summary: string; values?: string[] }>;
  riskReviewer?: { reviewer: string; assignedBy: string; reason: string; assignedAt: string } | null;
  evidenceLabels?: Record<string, string>;
  dealId: string;
  requests: DrlItemDto[];
  requestCounts: Record<DrlStatus, number>;
  materials: Array<{ id: string; title: string; canVerify?: boolean }>;
  risks: RiskDto[];
  riskGate: { gate: "clear" | "conditional" | "blocked"; openCritical: number; openSignificant: number; ruleVersion: string };
  termAsks: TermAskDto[];
  protections: Array<{ key: string; labelZh: string; labelEn: string; status: "secured" | "in_draft" | "mentioned_in_documents" | "missing"; evidenceId: string | null }>;
  revenueQuality: { input: RevenueQualityInputDto; output: RevenueQualityOutputDto };
  icPlan: IcPlanDto;
  icReadiness: { components: Array<{ key: string; labelZh: string; labelEn: string; status: "complete" | "partial" | "missing"; hintZh: string; hintEn: string }>; completeCount: number };
}

export class ApiRequestError extends Error {
  constructor(public readonly kind: "timeout" | "offline" | "missing" | "server" | "demo", message: string, public readonly status?: number, public readonly demoCase?: "uk" | "cn", public readonly code?: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const read = !init?.method || init.method === "GET";
  const timeout = read && !init?.signal ? AbortSignal.timeout(15_000) : undefined;
  try {
    const endpoint = inDemo ? path.replace(/^\/v1\/vc\//, demoApi + "/vc/") : path;
    const response = await fetch(endpoint, {
      ...init,
      signal: init?.signal ?? timeout,
      headers: {
        "content-type": "application/json",
        "x-proofdeck-client": "vc-web",
        "x-proofdeck-actor": encodeURIComponent(getActor()),
        ...(init?.headers ?? {}),
      },
    });
    if (response.status === 401 && import.meta.env?.PD_WEB) window.dispatchEvent(new Event("trial-expired"));
    if (!response.ok) {
      const body = await response.text();
      let kind: ApiRequestError["kind"] = response.status === 404 ? "missing"
        : response.status === 408 || response.status === 504 ? "timeout"
        : response.status === 502 || response.status === 503 ? "offline"
        : "server";
      // Show people the server's own sentence, never a raw JSON body or an internal error key.
      let message = body || `HTTP ${response.status}`;
      const zh = typeof document === "undefined" || document.documentElement.lang.startsWith("zh");
      let demoCase: "uk" | "cn" | undefined;
      let code: string | undefined;
      try {
        const parsed = JSON.parse(body) as { message?: unknown; error?: unknown; demoCase?: unknown; duplicate?: { name?: string } };
        if (typeof parsed.error === "string") code = parsed.error;
        if (parsed.error === "model_mismatch" || parsed.error === "incomplete_receipt") {
          message = zh ? "无法核实返回模型，已停止分析。请检查模型服务地址。" : "Could not verify the responding model. Analysis stopped. Check the endpoint.";
        } else if (parsed.error === "model_unavailable" || parsed.error === "auth_error" || parsed.error === "endpoint_error") {
          message = zh ? "指定模型无法访问，请检查密钥、权限和服务地址。" : "Cannot access the selected model. Check credentials, model access and endpoint.";
        } else if (parsed.error === "vc_valuation_stale" || parsed.error === "vc_waterfall_stale") {
          message = zh ? "交易数据已更新。请重新加载并核对最新金额和条款。" : "Deal inputs changed. Reload and review the latest amounts and terms.";
        } else if (parsed.error === "vc_followup_stale") {
          message = zh ? "其他窗口已修改追问，请先核对新版本。" : "The question changed in another window. Review the latest draft.";
        } else if (parsed.error === "stale_config") {
          message = zh ? "分析模式或服务设置已更改，请核对后重新操作。" : "Mode or service settings changed. Check the current settings before trying again.";
        } else if (parsed.error === "vc_demo_only") {
          kind = "demo";
          if (parsed.demoCase === "uk" || parsed.demoCase === "cn") demoCase = parsed.demoCase;
          message = zh ? "请通过演示入口查看样例。" : "Open the sample in Explore demo.";
        } else if (parsed.error === "vc_duplicate_company") {
          const name = parsed.duplicate?.name ?? "";
          message = zh ? `已有同名公司「${name}」。请改名，或在新建窗口里确认归档到这家公司。` : `A company named “${name}” already exists. Change the name or add the documents to that company.`;
        } else if (typeof parsed.message === "string" && parsed.message.trim() && !/^Route |^body\/|must have required property/.test(parsed.message)) message = parsed.message;
        else if (typeof parsed.error === "string") message = response.status === 404
          ? (zh ? "要找的内容不存在或已被删除，请刷新后重试。" : "This item is no longer available. Refresh the page and try again.")
          : (zh ? "操作没有成功，请刷新后重试；如果反复出现，请把出错的步骤告诉管理员。" : "Could not complete the action. Refresh the page and try again.");
      } catch { /* plain text body */ }
      throw new ApiRequestError(kind, message, response.status, demoCase, code);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  } catch (error) {
    if (timeout?.aborted) throw new ApiRequestError("timeout", "Request timed out");
    if (error instanceof TypeError) throw new ApiRequestError("offline", error.message);
    throw error;
  }
}

export type DraftMultipleBasis = "ev" | "equity";
export type DraftFieldKey = "arr" | "multiple" | "netCash" | "preMoney" | "postMoney" | "roundSize" | "investment";
export type DraftValueKind = "verified" | "reconciled" | "confirmed" | "assumption" | "stated";
export interface DraftCandidateDto {
  historical?: boolean;
  id: string; field: DraftFieldKey; amount: number; currency: string | null; period: string | null; basis?: DraftMultipleBasis | null; origin: "report" | "project" | "deal"; nature: "stated" | "assumption";
  lead: boolean; evidenceId: string | null; materialTitle: string; location: string; quote: string;
}
interface DraftHumanValueDto { amount: number; currency: string | null; author: string; at: string }
export interface DraftFieldDto {
  key: DraftFieldKey; candidates: DraftCandidateDto[]; conflict: boolean; confirmed: DraftHumanValueDto | null; confirmationStale: boolean; assumed: DraftHumanValueDto | null; withdrawn?: boolean;
  effective: { amount: number; currency: string | null; basis?: DraftMultipleBasis | null; kind: DraftValueKind; author?: string } | null;
}
export interface DraftScenarioDto {
  amount: number; currency: string; period: string | null; citations: Array<{ label: string; evidenceId: string | null }>;
  product: number; value: number | null; valueInAskCurrency: number | null; versusAskPct: number | null; askMultiple: number | null; adopted: boolean;
}
export interface ValuationDraftDto {
  modelCurrency?: string; metricCurrency?: string;
  askRatios?: Array<Pick<DraftScenarioDto, "amount" | "currency" | "period" | "citations"> & { ratio: number }>;
  dealId: string; reports: Array<{ id: string; title: string }>; project: boolean; fields: DraftFieldDto[]; fxRate: DraftHumanValueDto | null;
  scenarios: DraftScenarioDto[]; missing: string[]; warnings: string[]; ready: boolean;
  approval: { author: string; at: string; stale: boolean; multiple: number; multipleKind: DraftValueKind; basis: DraftMultipleBasis; netCash: { amount: number; currency: string; kind: DraftValueKind } | null; fxRate: number | null; fxCurrency?: string | null; preMoney: { amount: number; currency: string; kind: DraftValueKind }; arr: { amount: number; currency: string; kind: DraftValueKind }; scenarios: DraftScenarioDto[] } | null;
}

export async function fileToBase64(file: File): Promise<string> {
  // Let the browser encode large files without creating a second binary JS string.
  if (typeof FileReader !== "undefined") {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error("File read failed"));
      reader.onabort = () => reject(new Error("File read cancelled"));
      reader.onload = () => {
        const data = String(reader.result);
        const comma = data.lastIndexOf(",");
        if (comma < 0 || !data.slice(0, comma).endsWith(";base64")) reject(new Error("File encoding failed"));
        else resolve(data.slice(comma + 1));
      };
      reader.readAsDataURL(file);
    });
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface MemoSnapshotDto {
  workspace:CompanyWorkspace; workflow:DdWorkflowDto; valuation:ValuationResponseDto;
  waterfall:WaterfallResponseDto|null; diagnostics:DealDiagnosticsReportDto;
  draft:ValuationDraftDto; decision:DealDecisionPayloadDto;
  materials:MaterialItem[]; followup:string;
}

export interface Proof { value:string;quote:string;offset:number }
export interface DocumentReview {
  company:Proof|null;round:Proof|null;kind:string;model:string;provider:string;partial:boolean;pagesFailed:number;rejected:number;
  facts:(Proof & {metric:string;period:string;basis:string;amount:number|null;unit:string|null})[]
}
export const tickets=new WeakMap<File,string>()
type ScreeningHistory = { items: Array<{ id: string; status: string; model: string; createdAt: string; modules: Array<{ id: string; dimensionKey: string; status: string; attempt: number; reused?: boolean; maxAttempts: number; errorCode?: string | null; errorMessage: string | null }> }> };

interface DealOverview {
  workspace: CompanyWorkspace;
  materials: {items: MaterialItem[]} | null;
  "screening-runs": ScreeningHistory | null;
  "dd-checklist": {items: DdChecklistItemDto[]} | null;
  notes: {items: PartnerNote[]} | null;
  valuation: ValuationResponseDto | null;
  diagnostics: DealDiagnosticsReportDto | null;
  "dd-workflow": DdWorkflowDto | null;
  failed: string[];
}

export const vcApi = {
  overview: (dealId: string, signal: AbortSignal) =>
    request<DealOverview>(`/v1/vc/deals/${dealId}/overview`, {signal}),
  aiReview:async(file:File,revision:string,signal:AbortSignal)=>request<{review:DocumentReview;ticket:string}>("/v1/vc/imports/ai-review",{method:"POST",signal,body:JSON.stringify({revision,filename:file.name,contentBase64:await fileToBase64(file)})}),
  discard:async(files:File[])=>{
    const ids=files.map(file=>tickets.get(file)).filter(Boolean)
    if(ids.length)await request("/v1/vc/imports/discard",{method:"POST",body:JSON.stringify({tickets:ids})}).catch(()=>{})
  },
  memoSnapshot: (id:string) => request<MemoSnapshotDto>("/v1/vc/deals/" + id + "/memo-snapshot",{cache:"no-store"}),
  followup: (id: string) => request<{draft:string|null}>("/v1/vc/deals/" + id + "/follow-up"),
  saveFollowup: (id:string,draft:string,expectedDraft:string|null) => request<{draft:string}>("/v1/vc/deals/" + id + "/follow-up",{method:"PUT",body:JSON.stringify({draft,expectedDraft})}),
  openDemo: (dealId?: string) => request<{ dealId: string }>(demoApi + (dealId ? "/reset" : "/open"), {
    method: "POST", body: JSON.stringify({ dealId }),
  }),
  addDemoFinance: (id: string) => request<{ open: boolean }>(`/v1/vc/deals/${id}/demo-finance`, {
    method: "POST", body: "{}",
  }),
  dashboard: () => request<{ items: DashboardDeal[] }>("/v1/vc/dashboard"),
  companyWorkspace: (dealId: string) => request<CompanyWorkspace>(`/v1/vc/deals/${dealId}/workspace`),
  materials: (dealId: string) => request<{ items: MaterialItem[] }>(`/v1/vc/deals/${dealId}/materials`),
  previewProfile: async (file: File, revision?: string) =>
    request<ProfilePreview>("/v1/vc/imports/profile-preview", {
      method: "POST",
      body: JSON.stringify({ revision, filename: file.name, contentBase64: await fileToBase64(file) }),
    }),
  createCompany: (input: {
    revision?: string;
    existingCompanyId?: string;
    name: string;
    stage: string;
    roundName?: string;
    sector?: string;
    geography?: string;
    requestedCheckSize?: number;
    actor: string;
  }) =>
    request<{ companyId: string; dealId: string; reusedCompany: boolean }>("/v1/vc/companies", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  importCsv: (csv: string) =>
    request<{ total: number; created: number; failed: number; rows: Array<{ row: number; status: string; companyName: string; error?: string }> }>("/v1/vc/imports/csv", {
      method: "POST",
      body: JSON.stringify({ csv, actor: getActor() }),
    }),
  uploadMaterial: async (dealId: string, file: File, materialId?: string, revision?: string) =>
    request<{ id: string; processingStatus: string; duplicate?: boolean }>(`/v1/vc/deals/${dealId}/materials`, {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        contentBase64: await fileToBase64(file),
        mimeType: file.type || undefined,
        revision,
        aiTicket: tickets.get(file),
        uploadedBy: getActor(),
        materialId,
      }),
    }),
  retryMaterial: (materialId: string) =>
    request(`/v1/vc/materials/${materialId}/retry`, {
      method: "POST",
      body: JSON.stringify({ actor: getActor() }),
    }),
  updateMaterialRights: (materialId: string, input: { rightsClass: MaterialItem["rightsClass"]; aiProcessingAllowed: boolean; storageAllowed: boolean; reason: string }) =>
    request(`/v1/vc/materials/${materialId}/rights`, {
      method: "PATCH",
      body: JSON.stringify({ ...input, actor: getActor() }),
    }),
  originalPdfPage: (id: string) => request<OriginalPdfPage>(`/v1/vc/evidence/${id}/original-page`),
  reviseEvidence: (evidenceId: string, input: { quotedText?: string; evidenceType?: EvidenceItem["evidenceType"]; reason: string }) =>
    request<EvidenceItem>(`/v1/vc/evidence/${evidenceId}/revise`, {
      method: "POST",
      body: JSON.stringify({ ...input, actor: getActor() }),
    }),
  disableEvidence: (evidenceId: string, reason: string) =>
    request(`/v1/vc/evidence/${evidenceId}/disable`, {
      method: "POST",
      body: JSON.stringify({ reason, actor: getActor() }),
    }),
  dismissConflict: (conflictId: string, reason: string) =>
    request(`/v1/vc/conflicts/${conflictId}/dismiss`, { method: "POST", body: JSON.stringify({ reason, actor: getActor() }) }),
  reopenConflict: (conflictId: string, reason: string) =>
    request(`/v1/vc/conflicts/${conflictId}/reopen`, { method: "POST", body: JSON.stringify({ reason, actor: getActor() }) }),
  analyzeClaims: (dealId: string) =>
    request(`/v1/vc/deals/${dealId}/claims/analyze`, {
      method: "POST",
      body: JSON.stringify({ actor: getActor() }),
    }),
  startScreening: (dealId: string, mode?: string | { revision: string }) =>
    request<{ id: string }>(`/v1/vc/deals/${dealId}/screening-runs`, {
      method: "POST",
      signal: mode ? AbortSignal.timeout(120_000) : undefined,
      body: JSON.stringify({ actor: getActor(), ...(typeof mode === "string" ? { expectedRevision: mode } : mode) }),
    }),
  screeningRun: (runId: string) =>
    request<{ id: string; dealId: string; model: string; status: string; modules: Array<{ id: string; dimensionKey: string; status: string; reused?: boolean; errorMessage: string | null }> }>(
      `/v1/vc/screening-runs/${runId}`),
  screeningRuns: (dealId: string) =>
    request<ScreeningHistory>(`/v1/vc/deals/${dealId}/screening-runs`),
  cancelScreening: (runId: string) =>
    request(`/v1/vc/screening-runs/${runId}/cancel`, {
      method: "POST",
      body: JSON.stringify({ actor: getActor() }),
    }),
  recordDecision: (runId: string, input: { result: string; reason: string; promoteToMemory: boolean }) =>
    request(`/v1/vc/screening-runs/${runId}/decision-overrides`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  memories: (status?: string) =>
    request<{ items: MemoryItem[] }>(status ? `/v1/vc/memories?status=${encodeURIComponent(status)}` : "/v1/vc/memories"),
  createMemory: (input: { memoryType: "fund" | "deal_history" | "decision" | "evidence"; content: string; reason: string; stage?: string; sector?: string; dimensionKey?: string }) =>
    request<MemoryItem>("/v1/vc/memories", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  reviewMemory: (id: string, action: "review" | "approve" | "reject" | "archive", reason: string) =>
    request<MemoryItem>(`/v1/vc/memories/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ action, reason }),
    }),
  fundSettings: () => request<FundSettingsDto>("/v1/vc/fund-settings"),
  updateFundSettings: (input: {
    thesis: string;
    targetStages: string[];
    targetSectors: string[];
    targetGeographies: string[];
    checkSizeMin: number | null;
    checkSizeMax: number | null;
    defaultCheckSize: number | null;
    fundSize: number | null;
    hardExclusions: string[];
  }) =>
    request<FundSettingsDto>("/v1/vc/fund-settings", {
      method: "PATCH",
      body: JSON.stringify({ ...input, actor: getActor() }),
    }),
  cloneRubric: (id: string, changeNote: string) =>
    request<RubricVersionDto>(`/v1/vc/rubrics/${id}/clone`, {
      method: "POST",
      body: JSON.stringify({ actor: getActor(), changeNote }),
    }),
  updateRubric: (id: string, input: { name: string; changeNote: string; criteria: Array<Omit<RubricCriterionDto, "id">>; hardGates: Array<Omit<RubricHardGateDto, "id">> }) =>
    request<RubricVersionDto>(`/v1/vc/rubrics/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ ...input, actor: getActor() }),
    }),
  publishRubric: (id: string) =>
    request<RubricVersionDto>(`/v1/vc/rubrics/${id}/publish`, {
      method: "POST",
      body: JSON.stringify({ actor: getActor() }),
    }),
  runtimeConfig: () => request<RuntimeConfigDto>("/v1/vc/runtime-config"),
  changeMode: (action:"pause"|"resume",revision:string) =>
    request<RuntimeConfigDto>("/v1/vc/runtime-config",{method:"PUT",body:JSON.stringify({action,revision})}),
  saveRuntimeConfig: (input: { revision?:string; provider: "local" | "openai" | "anthropic"; apiKey?: string; baseUrl?: string; model?: string; pdfVisionMode: "auto" | "all" | "off" }) =>
    request<RuntimeConfigDto>("/v1/vc/runtime-config", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  ddChecklist: (dealId: string) => request<{ items: DdChecklistItemDto[] }>(`/v1/vc/deals/${dealId}/dd-checklist`),
  runExternalDd: (dealId: string) =>
    request<{ created: number; findings: Array<{ workstream: string; title: string; url: string; snippet: string; source: string }>; checklist: DdChecklistItemDto[] }>(
      `/v1/vc/deals/${dealId}/external-dd`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  updateOwner: (dealId: string, owner: string | null) =>
    request<{ dealId: string; owner: string | null }>(`/v1/vc/deals/${dealId}/owner`, {
      method: "PATCH",
      body: JSON.stringify({ owner, actor: getActor() }),
    }),
  notes: (dealId: string) => request<{ items: PartnerNote[] }>(`/v1/vc/deals/${dealId}/notes`),
  addNote: (dealId: string, input: { author: string; text: string; tag: string }) =>
    request<PartnerNote>(`/v1/vc/deals/${dealId}/notes`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  wechatFiles: (limit = 30) =>
    request<{ roots: string[]; customRoots: string[]; unavailable: boolean; truncated: boolean; items: WeChatFileItem[] }>(`/v1/vc/intake/wechat/files?limit=${limit}`),
  setWeChatRoots: (customRoots: string[]) =>
    request<{ roots: string[]; customRoots: string[] }>("/v1/vc/intake/wechat/roots", {
      method: "POST",
      body: JSON.stringify({ customRoots }),
    }),
  inboxReviewFile:(fullPath:string)=>request<{name:string;data:string}>("/v1/vc/intake/wechat/review-file",{method:"POST",body:JSON.stringify({fullPath})}),
  importWeChatFile: (fullPath: string, autoScreen = true, actor?: string) =>
    request<{ dealId: string; companyName: string; screeningRunId: string | null; digest?: ScreeningDigestDto }>("/v1/vc/intake/wechat/import", {
      method: "POST",
      body: JSON.stringify({ fullPath, autoScreen, ...(actor ? { actor } : {}) }),
    }),
  quickTriageFile: async (file: File, actor?: string) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return request<{ dealId: string; companyName: string; screeningRunId: string | null; digest: ScreeningDigestDto }>("/v1/vc/intake/quick-triage", {
      method: "POST",
      body: JSON.stringify({ filename: file.name, contentBase64: btoa(binary), ...(actor ? { actor } : {}) }),
    });
  },
  feishuStatus: () => request<FeishuIntakeStatus>("/v1/vc/intake/feishu/status"),
  startFeishu: () => request<FeishuIntakeStatus>("/v1/vc/intake/feishu/start", { method: "POST", body: "{}" }),
  stopFeishu: () => request<FeishuIntakeStatus>("/v1/vc/intake/feishu/stop", { method: "POST", body: "{}" }),
  setFeishuWebhook: (webhookUrl: string | null) =>
    request<FeishuIntakeStatus>("/v1/vc/intake/feishu/webhook", { method: "POST", body: JSON.stringify({ webhookUrl }) }),
  pushDigestToFeishu: (dealId: string) =>
    request<{ ok: boolean; companyName: string }>("/v1/vc/intake/feishu/push-digest", { method: "POST", body: JSON.stringify({ dealId }) }),
  analyze: (dealId: string, mode: ReviewMode, question: string, locale: "zh" | "en", revision?: string) =>
    request<AnalystResult>(`/v1/vc/deals/${encodeURIComponent(dealId)}/analysis`, {
      // Allow the gateway's 165 s analysis and review budget plus transport time.
      method: "POST", signal: AbortSignal.timeout(180_000), body: JSON.stringify({ mode, question, locale, revision }),
    }),
  copilotPropose: (input: {
    revision?: string;
    instruction: string;
    dealIds: string[];
    locale?: "zh" | "en";
    currentInsights?: string[];
    hiddenDealIds?: string[];
    focusDimensions?: string[];
  }) =>
    request<CopilotProposeResponse>("/v1/vc/copilot/propose", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  copilotApply: (input: {
    proposals: CopilotProposalDto[];
    actor?: string;
    currentInsights?: string[];
    hiddenDealIds?: string[];
    focusDimensions?: string[];
  }) =>
    request<CopilotApplyResponse>("/v1/vc/copilot/apply", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  diagnostics: (dealId: string) => request<DealDiagnosticsReportDto>(`/v1/vc/deals/${dealId}/diagnostics`),
  valuation: (dealId: string) => request<ValuationResponseDto>(`/v1/vc/deals/${dealId}/valuation`),
  saveValuation: (dealId: string, patch: Partial<ValuationInputDto>, expectedVersion: string) =>
    request<ValuationResponseDto>(`/v1/vc/deals/${dealId}/valuation`, {
      method: "PUT",
      body: JSON.stringify({ ...patch, expectedVersion }),
    }),
  waterfall: (dealId: string) => request<WaterfallResponseDto>(`/v1/vc/deals/${dealId}/waterfall`),
  saveWaterfall: (dealId: string, patch: Partial<WaterfallInputDto>, expectedVersion: string) =>
    request<WaterfallResponseDto>(`/v1/vc/deals/${dealId}/waterfall`, {
      method: "PUT",
      body: JSON.stringify({ ...patch, expectedVersion }),
    }),
  ddWorkflow: (dealId: string) => request<DdWorkflowDto>(`/v1/vc/deals/${dealId}/dd-workflow`),
  ddFounderRequest: (dealId: string, locale: "zh" | "en") => request<{ text: string }>(`/v1/vc/deals/${dealId}/dd-workflow/founder-request?locale=${locale}`),
  ddSyncRequests: (dealId: string) =>
    request<{ added: number; bySource: Record<string, number>; closed: number; reopened: number }>(`/v1/vc/deals/${dealId}/dd-requests/sync`, { method: "POST", body: "{}" }),
  ddAddRequest: (dealId: string, body: { line: DdLine; priority?: "P0" | "P1"; title: string; purpose?: string; conflictId?: string; reviewKey?: string }) =>
    request<DrlItemDto & { existing: boolean }>(`/v1/vc/deals/${dealId}/dd-requests`, { method: "POST", body: JSON.stringify(body) }),
  ddUpdateRequest: (itemId: string, patch: { status?: DrlStatus; materialId?: string | null; note?: string | null }) =>
    request<DrlItemDto>(`/v1/vc/dd-requests/${itemId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  ddImportRisks: (dealId: string) => request<{ imported: number }>(`/v1/vc/deals/${dealId}/dd-risks/import`, { method: "POST", body: "{}" }),
  ddAddRisk: (dealId: string, body: { category: RiskCategory; title: string; observation?: string; likelihood: RiskLevel; impact: RiskLevel; exposureAmount?: number | null }) =>
    request<{ ok: true }>(`/v1/vc/deals/${dealId}/dd-risks`, { method: "POST", body: JSON.stringify(body) }),
  ddUpdateRisk: (riskId: string, patch: Partial<{ title: string; observation: string; category: RiskCategory; likelihood: RiskLevel; impact: RiskLevel; residualLikelihood: RiskLevel | null; residualImpact: RiskLevel | null; exposureAmount: number | null; owner: string | null }>) =>
    request<{ ok: true }>(`/v1/vc/dd-risks/${riskId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  valuationDraft: (dealId: string) => request<ValuationDraftDto>(`/v1/vc/deals/${dealId}/valuation-draft`),
  valuationDraftSource: (dealId: string, input: { materialId: string } | { project: true }) =>
    request<ValuationDraftDto>(`/v1/vc/deals/${dealId}/valuation-draft/sources`, { method: "POST", body: JSON.stringify(input) }),
  valuationDraftField: (dealId: string, field: DraftFieldKey | "fxRate", input: { action: "confirm" | "assume" | "clear"; author: string; amount?: number; currency?: string | null; basis?: DraftMultipleBasis | null; candidateId?: string }) =>
    request<ValuationDraftDto>(`/v1/vc/deals/${dealId}/valuation-draft/fields/${field}`, { method: "PUT", body: JSON.stringify(input) }),
  valuationDraftApprove: (dealId: string, author: string) =>
    request<ValuationDraftDto>(`/v1/vc/deals/${dealId}/valuation-draft/approve`, { method: "POST", body: JSON.stringify({ author }) }),
  ddRecordJudgment: (dealId: string, input: { subjectKey: string; status: JudgmentStatus; finding: string; verifiedValue?: string; evidenceIds?: string[]; icImpact: JudgmentIcImpact; priceImpact: JudgmentPriceImpact; nextStep?: string; drlItemId?: string; author: string }) =>
    request<JudgmentNoteDto>(`/v1/vc/deals/${dealId}/judgment-notes`, { method: "POST", body: JSON.stringify(input) }),
  ddAssignRiskReviewer: (dealId: string, input: { reviewer: string; assignedBy: string; reason: string }) =>
    request(`/v1/vc/deals/${dealId}/risk-reviewer`, { method: "PUT", body: JSON.stringify(input) }),
  ddReviewRisk: (riskId: string, input: { action: "propose" | "exclude" | "reopen"; reviewer: string; reason: string; evidenceIds?: string[] }) =>
    request<{ ok: true }>(`/v1/vc/dd-risks/${riskId}/reviews`, { method: "POST", body: JSON.stringify(input) }),
  ddDeleteRisk: (riskId: string) => request<{ ok: true }>(`/v1/vc/dd-risks/${riskId}`, { method: "DELETE", body: "{}" }),
  ddAddMitigation: (riskId: string, body: { type: MitigationType; description: string; drlItemId?: string | null; termKey?: TermKey | null; line?: DdLine | null }) =>
    request<{ ok: true }>(`/v1/vc/dd-risks/${riskId}/mitigations`, { method: "POST", body: JSON.stringify(body) }),
  ddRemoveMitigation: (riskId: string, mitigationId: string) => request<{ ok: true }>(`/v1/vc/dd-risks/${riskId}/mitigations/${mitigationId}`, { method: "DELETE", body: "{}" }),
  ddAddTermAsk: (dealId: string, body: { termKey: TermKey; description: string }) =>
    request<TermAskDto>(`/v1/vc/deals/${dealId}/term-asks`, { method: "POST", body: JSON.stringify(body) }),
  ddUpdateTermAsk: (askId: string, status: TermAskStatus) => request<TermAskDto>(`/v1/vc/term-asks/${askId}`, { method: "PATCH", body: JSON.stringify({ status }) }),
  ddSaveRevenueQuality: (dealId: string, input: RevenueQualityInputDto) =>
    request<{ input: RevenueQualityInputDto; output: RevenueQualityOutputDto }>(`/v1/vc/deals/${dealId}/revenue-quality`, { method: "PUT", body: JSON.stringify(input) }),
  ddSaveIcPlan: (dealId: string, plan: IcPlanDto) => request<IcPlanDto>(`/v1/vc/deals/${dealId}/ic-plan`, { method: "PUT", body: JSON.stringify(plan) }),
  forensics: (dealId: string) => request<FinancialForensicsResponseDto>(`/v1/vc/deals/${dealId}/forensics`),
  saveForensics: (dealId: string, patch: Partial<FinancialForensicsInputDto>) =>
    request<FinancialForensicsResponseDto>(`/v1/vc/deals/${dealId}/forensics`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  decisionAnalysis: (dealId: string) => request<DealDecisionPayloadDto>(`/v1/vc/deals/${dealId}/decision-analysis`),
  saveDecisionAnalysis: (dealId: string, patch: Partial<DealDecisionModelInputDto>) =>
    request<DealDecisionPayloadDto>(`/v1/vc/deals/${dealId}/decision-analysis`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  portfolioSimulator: () => request<FundPortfolioSimPayloadDto>("/v1/vc/portfolio-simulator"),
  savePortfolioSimulator: (patch: Partial<PortfolioSimulatorInputDto>) =>
    request<FundPortfolioSimPayloadDto>("/v1/vc/portfolio-simulator", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
};

export type ReviewMode = "thesis" | "crosscheck" | "challenge" | "ask";
export interface AnalystSource {
  evidenceId: string; title: string; location: string; locationType: string; quote: string;
  sourceVersionId?: string; contentHash?: string;
}
export interface AnalystResult {
  depthGaps?: string[];
  missingFields?: string[];
  diligence?: Array<{topic:string;question:string;sources:AnalystSource[]}>;
  differences?: Array<{metric:string; sources:AnalystSource[]}>;
  reconciliations?: Array<{kind:"cash"|"financing"|"operating"|"endingCash"|"research"; columns:number; terms:number[];total:number;sources:AnalystSource[];
    scope?:Array<{period:string; currency:string; scale:number; currencyBasis:"explicit"|"context"}>;
    rows?:Array<{label:string;values:number[]}>; totalValues?:number[]; header?:string[];
  }>;
  reconciliationIssues?: Array<{kind:string;reason:string;sources:AnalystSource[]}>;
  cache?: "hit" | "shared" | "miss";
  skipped?: string[];
  partial?: boolean;
  issues?: Array<{ code: string; index?: number; kind?: string; round: number }>;
  reviewedBy?: string;
  receipts?: Array<{ model: string | null; status: number }>;
  engine: string; reason: string | null; files: number; total: number; reviewed: number;
  tools: string[]; conflicts: number;
  terms: null | { status: string; currency?: string; postMoney?: number; entryPct?: number | null; sources: AnalystSource[] };
  matches: AnalystSource[];
  findings: Array<{ kind: string; analysis: string; verify: string; sources: AnalystSource[];
    basis?: "disclosure" | "calculation" | "inference" | "unresolved" }>;
}

export type CopilotProposalType =
  | "override_score"
  | "add_partner_note"
  | "add_memory"
  | "update_compare_insight"
  | "update_chart_view";

export interface CopilotProposalDto {
  id: string;
  type: CopilotProposalType;
  title: string;
  detail: string;
  impact: string;
  payload: Record<string, unknown>;
}

export interface CopilotProposeResponse {
  reply: string;
  engine: string;
  proposals: CopilotProposalDto[];
}

export interface CopilotApplyResponse {
  applied: Array<{
    id: string;
    type: CopilotProposalType;
    ok: boolean;
    summary: string;
    error?: string;
  }>;
  refreshDealIds: string[];
  compareInsights?: string[];
  chartView?: {
    focusDimensions?: string[];
    hiddenDealIds?: string[];
  };
}

export interface ScreeningDigestDto {
  dealId: string;
  companyName: string;
  tier: string;
  score: number | null;
  coverage: number | null;
  verdict: string | null;
  verdictLabelZh: string;
  verdictLabelEn: string;
  conflictsCount: number;
  spikes: string[];
  topQuestions: string[];
  markdown: string;
}

export interface WeChatFileItem {
  name: string;
  folder: string;
  ext: string;
  sizeBytes: number;
  receivedAt: string;
  fullPath: string;
}

export interface FeishuIntakeStatus {
  running: boolean;
  ready: boolean;
  cliAvailable?: boolean;
  webhookConfigured?: boolean;
  webhookMasked?: string | null;
  startedAt: string | null;
  lastError: string | null;
  recentImports: Array<{
    at: string;
    filename: string;
    companyName: string;
    dealId: string;
    status: "imported" | "screened" | "failed";
    detail?: string;
  }>;
}

export interface DdChecklistItemDto {
  id: string;
  workstream: "commercial" | "financial" | "technology" | "team" | "legal";
  priority: "P0" | "P1";
  item: string;
  status: "covered" | "missing" | "red_flag";
  note: string;
}

export interface MemoryItem {
  id: string;
  dealId: string | null;
  companyName: string | null;
  memoryType: "fund" | "deal_history" | "decision" | "evidence";
  content: string;
  status: "candidate" | "reviewed" | "approved" | "rejected" | "superseded";
  dimensionKey: string | null;
  stage: string | null;
  sector: string | null;
  reviewedBy: string | null;
  approvedBy: string | null;
  createdBy: string;
  createdAt: string;
  sourceValid: boolean;
  sourceIssue: string | null;
}

export interface RubricCriterionDto {
  id: string;
  dimensionKey: string;
  criterionKey: string;
  label: string;
  weightBps: number;
  ordinal: number;
  scoringGuide: string;
  requiredEvidence: string[];
  scoreDefinitions: Record<string, string>;
  criticalRedFlags: string[];
}

export interface RubricHardGateDto {
  id: string;
  gateKey: string;
  label: string;
  field: string;
  operator: "in" | "not_in" | "between";
  expectedValue: unknown;
  ordinal: number;
}

export interface RubricVersionDto {
  id: string;
  stage: string;
  version: number;
  status: "draft" | "published" | "superseded";
  name: string;
  changeNote: string | null;
  contentHash: string | null;
  totalWeightBps: number;
  criteria: RubricCriterionDto[];
  hardGates: RubricHardGateDto[];
}

export interface FundSettingsDto {
  fund: {
    id: string;
    name: string;
    thesis: string;
    baseCurrency: string;
    targetStages: string[];
    targetSectors: string[];
    targetGeographies: string[];
    checkSizeMin: number | null;
    checkSizeMax: number | null;
    defaultCheckSize: number | null;
    /** Total committed capital (base currency); drives the return-the-fund check. */
    fundSize: number | null;
    hardExclusions: string[];
  };
  rubrics: RubricVersionDto[];
}

export interface RuntimeConfigDto {
  pausedModel?:string;
  revision:string;
  provider: "local" | "openai" | "anthropic";
  baseUrl: string;
  model: string;
  pdfVisionMode: "auto" | "all" | "off";
  hasApiKey: boolean;
}

export interface DiagnosticEvidenceRefDto {
  evidenceId: string;
  materialTitle: string;
  locationValue: string;
  quote: string;
}

export interface DealDiagnosticsReportDto {
  dealId: string;
  generatedAt: string;
  summaryCounts: {
    termSheetCritical: number;
    termSheetWarning: number;
    reconcileCount?: number;
    impossibleCount: number;
    implausibleCount: number;
    improbableCount: number;
    cleanupCount: number;
  };
  termSheetFlags: Array<{
    id: string;
    code: string;
    severity: "critical" | "warning" | "info";
    titleZh: string;
    titleEn: string;
    explanationZh: string;
    explanationEn: string;
    evidence: DiagnosticEvidenceRefDto;
  }>;
  sanityChecks: Array<{
    id: string;
    tier: "impossible" | "implausible" | "improbable" | "reconcile";
    category: string;
    titleZh: string;
    titleEn: string;
    detailZh: string;
    detailEn: string;
    evidence?: DiagnosticEvidenceRefDto;
  }>;
  cashValley: {
    status: "covered" | "tight" | "underfunded" | "insufficient_data";
    monthlyBurn: number | null;
    cashBalance: number | null;
    cashCurrency?: string;
    runwayMonths: number | null;
    postRoundRunwayMonths: number | null;
    conflatesProfitWithCash: boolean;
    summaryZh: string;
    summaryEn: string;
    evidence: DiagnosticEvidenceRefDto[];
  };
  privateCleanupFlags: Array<{
    id: string;
    code: string;
    severity: "critical" | "warning" | "info";
    titleZh: string;
    titleEn: string;
    detailZh: string;
    detailEn: string;
    evidence?: DiagnosticEvidenceRefDto;
  }>;
}

export interface ValuationScenarioDto {
  key: "home_run" | "quick_win" | "long_slug" | "big_flop";
  label: string;
  probability: number;
  exitValue: number;
  exitYears: number;
  futureDilution: number;
}

export interface TransactionSourceDto {
  kind: "company_stated" | "analyst" | "assumption" | "deal_check";
  evidenceId?: string;
  citation?: string;
}
export interface ArrBasisDto {
  issue?: "unclear" | "currency" | "period" | "run_rate";
  settled?: ArrBasisDto["kind"];
  evidenceId?: string;
  kind: "verified" | "reconciled" | "company_stated" | "unverified_conflict" | "fx_missing" | "analyst" | "analyst_cleared" | "assumption";
  originalAmount?: number; originalCurrency?: string; fxRate?: number; fxCurrency?: string;
  metric?: "arr" | "mrr" | "revenue"; citation?: string; author?: string;
}
export type TransactionSourcesDto = Record<"askingPreMoney" | "roundRaiseAmount" | "investmentAmount", TransactionSourceDto>;

export interface ValuationInputDto {
  modelWarning?: "currency_changed" | "invalid_snapshot" | "oversized_cheque";
  arrBasis?: ArrBasisDto;
  roundRaiseAmount?: number;
  transactionSources?: TransactionSourcesDto;
  currency: string;
  stage: string;
  askingPreMoney: number;
  investmentAmount: number;
  currentArr: number | null;
  stageMedianPreMoney: number;
  screeningScore: number | null;
  vcm: {
    projectedExitMetric: number;
    exitMultiple: number;
    exitYears: number;
    baseDiscountRate: number;
    annualFailureRate: number;
    expectedFutureDilution: number;
    targetMoic: number;
  };
  scenarios: ValuationScenarioDto[];
  scenarioDiscountRate: number;
  comps: {
    preRoundNetCash?: number | null;
    metricValue: number | null;
    forecastEntered?: boolean;
    metricLabel: string;
    metricBasis: "ltm" | "forward";
    peerMultiples: number[];
    multipleBasis: "ltm" | "forward";
    isMaComps: boolean;
    minorityDiscountPct: number;
    illiquidityDiscountPct: number;
  };
}

export interface ValuationOutputDto {
  arrBasis?: ArrBasisDto;
  currentArr?: number | null;
  peersAssumed?: boolean;
  roundRaiseAmount?: number;
  transactionSources?: TransactionSourcesDto;
  currency: string;
  askingPreMoney: number;
  investmentAmount: number;
  askingPostMoney: number;
  scorecard: {
    stageMedianPreMoney: number;
    overallMultiplier: number;
    impliedPreMoneyLow: number;
    impliedPreMoneyMid: number;
    impliedPreMoneyHigh: number;
    dimensions: Array<{ dimensionKey: string; label: string; score: number; weight: number; multiplier: number }>;
  };
  vcm: {
    failureAdjustedDiscountRate: number;
    targetCcm: number;
    expectedExitValue: number;
    retentionFactor: number;
    impliedPostMoney: number;
    impliedPreMoney: number | null;
    impliedPreMoneyLow: number;
    impliedPreMoneyHigh: number;
    requiredOwnershipPct: number | null;
  };
  scenarios: {
    probabilitySum: number;
    probabilityNormalized: boolean;
    expectedExitValue: number;
    impliedPostMoney: number;
    impliedPreMoney: number | null;
    impliedPreMoneyLow: number;
    impliedPreMoneyHigh: number;
    breakdown: Array<{
      key: string;
      label: string;
      probability: number;
      exitValue: number;
      exitYears: number;
      futureDilution: number;
      discountedContribution: number;
    }>;
  };
  comps: {
    enabled: boolean;
    equityComparable?: boolean;
    enterpriseValueMid?: number | null;
    peerCount: number;
    rawP25: number;
    rawMedian: number;
    rawP75: number;
    rawMean: number;
    effectiveP25: number;
    effectiveMedian: number;
    effectiveP75: number;
    totalDiscountFactor: number;
    impliedPreMoneyLow: number;
    impliedPreMoneyMid: number;
    impliedPreMoneyHigh: number;
    outlierSkewWarning: boolean;
    basisMismatchWarning: boolean;
    warnings: string[];
  };
  reverseAsk: {
    askingPreMoney: number;
    askingPostMoney: number;
    ownershipAtAskPct: number;
    dilutedOwnershipAtExitPct: number;
    targetMoic: number;
    requiredExitValue: number;
    requiredExitRevenue: number | null;
    impliedAnnualGrowthPct: number | null;
  };
  returnTheFund: null | {
    fundSize: number;
    requiredExitValue: number;
    fundMultipleAtExpectedExit: number | null;
    returnsFundAtExpectedExit: boolean;
  };
  footballField: Array<{
    method: "scorecard" | "vcm" | "scenarios" | "comps";
    label: string;
    low: number;
    mid: number;
    high: number;
    enabled: boolean;
    note: string;
  }>;
  consensus: {
    low: number;
    mid: number;
    high: number;
    verdict: "cheap" | "fair" | "expensive" | "insufficient_data";
    askingDeltaPct: number | null;
    /** True when the methods disagree on basis and no consensus band should be shown. */
    suppressed: boolean;
    suppressionReason: string | null;
  };
}

export interface ValuationResponseDto {
  version: string;
  input: ValuationInputDto;
  output: ValuationOutputDto;
  persisted: boolean;
}

export type WaterfallTermsStatus = "hypothetical" | "entered" | "verified";
export const termEvidenceFields = ["seniority", "conversion", "participation", "cap"] as const;
export type WaterfallTermEvidence = Partial<Record<typeof termEvidenceFields[number], string>>;

export interface WaterfallInputDto {
  roundRaiseAmount?: number;
  termsStatus?: WaterfallTermsStatus;
  termEvidence?: WaterfallTermEvidence;
  dilutionMode?: "baseline" | "local";
  localFutureRounds?: WaterfallInputDto["futureRounds"];

  currency: string;
  preMoneyValuation: number;
  investmentAmount: number;
  esopPoolPct: number;
  esopTiming: "pre_money" | "post_money";
  existingInvestorPct: number;
  safeNote: { capBasis?: "pre_money" | "post_money"; amount: number; valuationCap: number | null; discountPct: number } | null;
  futureRounds: Array<{ name: string; dilutionPct: number }>;
  liquidationMultiple: number;
  participating: boolean;
  participationCapMultiple: number | null;
  annualDividendPct: number;
  holdingYears: number;
  priorLiquidationStack: number;
  seniority: "senior" | "pari_passu";
}

export interface WaterfallOutputDto {
  currency: string;
  headlinePreMoney: number;
  headlinePostMoney: number;
  effectivePreMoneyForFounders: number;
  optionPoolShuffleFounderCostPct: number;
  safeConversionValuation: number | null;
  safeOwnershipPct: number;
  newInvestorPostRoundPct: number;
  newInvestorFinalExitPct: number;
  founderPostRoundPct: number;
  founderFinalExitPct: number;
  capTable: Array<{
    key: string;
    label: string;
    preRoundPct: number;
    postRoundPct: number;
    finalExitPct: number;
  }>;
  roundByRoundDilution: Array<{
    roundName: string;
    newRoundDilutionPct: number;
    founderPct: number;
    newInvestorPct: number;
    esopPct: number;
  }>;
  thresholds: {
    preferenceThreshold: number;
    accruedDividends: number;
    conversionThreshold: number | null;
    capHitThreshold: number | null;
    commonSwitchThreshold: number | null;
  };
  curve: Array<{
    exitValue: number;
    newInvestorPayoff: number;
    founderPayoff: number;
    otherCommonAndPriorPayoff: number;
    newInvestorMoic: number;
    newInvestorEffectivePct: number;
    regime: string;
  }>;
  illusionAlerts: Array<{
    severity: "critical" | "warning" | "info";
    code: string;
    title: string;
    detail: string;
  }>;
}

export interface WaterfallResponseDto {
  version: string;
  input: WaterfallInputDto;
  output: WaterfallOutputDto;
  persisted: boolean;
  scenario: {
  assumedFields?: Array<"askingPreMoney" | "roundRaiseAmount" | "investmentAmount">;
  recoveryReason?: "currency_changed" | "invalid_terms";
  baselineVersion: string;
  baselineRounds?: WaterfallInputDto["futureRounds"];
  baselineDilutionPct: number;
  baselineExitOwnershipPct: number;
  activeDilutionPct: number;
};
}

export type MoatSourceKeyDto =
  | "innovative_product"
  | "quality"
  | "brand"
  | "customer_lock_in"
  | "rational_price_discipline"
  | "innovative_business_method"
  | "unique_resources"
  | "local_economies_of_scale"
  | "scalable_product_process"
  | "network_economies";

export interface FinancialForensicsInputDto {
  currency: string;
  commercial: {
    businessModel: "saas" | "marketplace" | "fintech_payments" | "hybrid_1p_3p" | "hardware_other" | null;
    gmv: number | null;
    netRevenue: number | null;
    threePRevenueShare: number | null;
    reportedGrowthPct: number | null;
    fxImpactPct: number | null;
    maImpactPct: number | null;
    accountingImpactPct: number | null;
    volumeGrowthPct: number | null;
    priceMixGrowthPct: number | null;
    growthTactic:
      | "create_new_market"
      | "expand_usage_or_new_customers"
      | "share_gain_fast_market"
      | "bolt_on_ma"
      | "price_war_or_incremental_share"
      | "large_ma"
      | "pure_price_hike" | null;
  };
  moat: {
    selectedSources: MoatSourceKeyDto[];
    claimsNetworkEffect: boolean;
    hasTwoSidedValueProof: boolean;
    claimsNationalScale: boolean;
    fulfillmentIsLocal: boolean;
  };
  evBridge: {
    coreOperatingEv: number | null;
    annualRevenue: number | null;
    totalCash: number | null;
    nonconsolidatedInvestments: number | null;
    nolTaxAssets: number | null;
    interestBearingDebt: number | null;
    operatingLeaseLiabilities: number | null;
    contingentAndOtherClaims: number | null;
    noncontrollingInterests: number | null;
    hybridOptionClaimsValue: number | null;
    undilutedSharesM: number | null;
    dilutedSharesM: number | null;
    shareCountMethod: "option_deducted_undiluted" | "conversion_diluted";
  };
  workingCapital: {
    annualRevenue: number | null;
    annualCogs: number | null;
    accountsReceivable: number | null;
    inventory: number | null;
    accountsPayable: number | null;
    deferredRevenue: number | null;
    netOperatingAssets: number | null;
    operatingLiabilities: number | null;
  };
  maExit: {
    archetype:
      | "improve_target_ops"
      | "consolidate_excess_capacity"
      | "accelerate_market_access"
      | "acquire_tech_or_skills"
      | "industry_scalability"
      | "pick_winners_early"
      | "rollup_fragmented"
      | "influence_pricing"
      | "transformational_merger"
      | "buy_cheap" | null;
    claimedCostSynergyPct: number | null;
    claimedRevenueSynergyPct: number | null;
    assumedPremiumPct: number | null;
    startupReliesOnRollup: boolean;
  };
  longTermGrowthPct: number | null;
  assumedRoicPct: number | null;
  heavyIntangibleExpensing: boolean;
  /** True until inputs saved by older versions have been reviewed for seeded defaults. */
  legacyReviewRequired?: boolean;
}

export interface FinancialForensicsOutputDto {
  currency: string;
  commercial: {
    impliedTakeRatePct: number | null;
    organicGrowthPct: number | null;
    distortionGapPct: number | null;
    growthHierarchyTier: "high_value" | "medium_value" | "low_value" | null;
    retaliationRisk: "low" | "medium" | "high" | null;
    onePThreePMixed: boolean;
  };
  moat: {
    pricePremiumCount: number;
    costEfficiencyCount: number;
    hasNetworkEconomies: boolean;
    moatStrength: "strong" | "moderate" | "weak" | null;
    fakeNetworkEffectFlag: boolean;
    localScaleMismatchFlag: boolean;
  };
  evBridge: {
    operatingCashRequired: number | null;
    excessCash: number | null;
    totalNonoperatingAssets: number | null;
    totalEnterpriseValue: number | null;
    totalNonequityClaims: number | null;
    impliedEquityValue: number | null;
    effectiveSharesM: number | null;
    impliedValuePerShare: number | null;
    doubleCountPrevented: boolean;
    hiddenClaimsRatioPct: number | null;
  };
  workingCapital: {
    dsoDays: number | null;
    dioDays: number | null;
    dpoDays: number | null;
    deferredRevenueDays: number | null;
    cashConversionCycleDays: number | null;
    netWorkingCapitalDays: number | null;
    ollev: number | null;
    isNegativeWorkingCapital: boolean;
  };
  tornado: {
    basePreMoney: number | null;
    bars: Array<{
      driverKey: string;
      labelZh: string;
      labelEn: string;
      basePreMoney: number;
      lowPreMoney: number;
      highPreMoney: number;
      swing: number;
      lowLabel: string;
      highLabel: string;
    }>;
    topDriversForDd: string[];
  };
  growthGuardrails: {
    requiredReinvestmentRatePct: number | null;
    exceedsEmpiricalDecay: boolean;
    zeroReinvestmentFallacy: boolean;
    intangibleExpensingNote: boolean;
  };
  maExit: {
    isValueCreatingArchetype: boolean | null;
    riskAdjustedSynergyPct: number | null;
    netValueCreatedPct: number | null;
    verdict: "value_creating" | "marginal" | "value_destroying" | null;
  };
  alerts: Array<{
    severity: "critical" | "warning" | "info";
    code: string;
    module: "commercial" | "moat" | "ev_bridge" | "working_capital" | "growth_decay" | "ma_exit";
    titleZh: string;
    titleEn: string;
    detailZh: string;
    detailEn: string;
  }>;
}

export interface FinancialForensicsResponseDto {
  invalidSavedModel?: boolean;
  valuationCurrency?: string;
  currentArr?: number | null;
  arrBasis?: ArrBasisDto;
  input: FinancialForensicsInputDto;
  output: FinancialForensicsOutputDto;
  persisted: boolean;
}

// ---- IFTE0015: Clint Korver Decision Tree, VoI, Cognitive Biases & Power-Law Portfolio Simulator ----
export type DecisionStageKeyDto = "earlyStage" | "crossChasm" | "massMarket";
export type DecisionDimensionKeyDto = "market" | "product" | "team" | "financial";
export type CognitiveBiasKeyDto =
  | "confirmation_bias"
  | "loss_aversion"
  | "bandwagon_effect"
  | "framing_effect"
  | "availability_cascade"
  | "gamblers_fallacy"
  | "dunning_kruger";

export interface RiskNodeInputDto {
  probability: number;
  uncertainty: number;
  rationale?: string;
}

export interface DecisionTreeInputDto {
  stages: Record<DecisionStageKeyDto, Record<DecisionDimensionKeyDto, RiskNodeInputDto>>;
  leaderShareOfMassMarket: number;
  alsoRanShareOfChasmOnly: number;
  outcomeMultiples: {
    marketLeader: number;
    challenger: number;
    alsoRan: number;
    nicheOnly: number;
    failAtChasm: number;
    failEarly: number;
  };
  hurdlePwMoi: number;
}

export interface DecisionTreeOutputDto {
  stageProbabilities: Record<DecisionStageKeyDto, number>;
  cumulativeProbabilities: Record<DecisionStageKeyDto, number>;
  outcomes: Array<{
    key: "market_leader" | "challenger" | "also_ran" | "niche_only" | "fail_at_chasm" | "fail_early";
    labelZh: string;
    labelEn: string;
    probability: number;
    multiple: number;
    weightedContribution: number;
  }>;
  pwMoi: number;
  hurdlePwMoi: number;
  passesHurdle: boolean;
  nominalUpsideMultiple: number;
  upsideToPwMoiRatio: number | null;
  voiRanking: Array<{
    stage: DecisionStageKeyDto;
    dimension: DecisionDimensionKeyDto;
    labelZh: string;
    labelEn: string;
    probability: number;
    uncertainty: number;
    pwMoiLow: number;
    pwMoiHigh: number;
    voiSwing: number;
    evpi: number;
    recommendedDdZh: string;
    recommendedDdEn: string;
  }>;
  methodologyNoteZh: string;
  methodologyNoteEn: string;
}

export interface ZeusFrontPageInputDto {
  whatChanged: string;
  variantPerception: string;
  marketMissing: string;
  catalysts: Array<{ event: string; horizon: string; impact: "high" | "medium" }>;
  isCheapLooking: boolean;
  valueTrapDefense: string;
}

export interface DealDecisionModelInputDto {
  tree: DecisionTreeInputDto;
  zeusFrontPage: ZeusFrontPageInputDto;
  isFollowOn: boolean;
  cleanSheetTestPassed: boolean | null;
  biasResolutions: Partial<Record<CognitiveBiasKeyDto, { status: "open" | "mitigated" | "accepted"; note: string }>>;
}

export interface DealDecisionPayloadDto {
  dealId: string;
  input: DealDecisionModelInputDto;
  previous?: { tree: DecisionTreeInputDto; pwMoi: number; initial: boolean };
  savedAt?: string;
  savedBy?: string;
  tree: DecisionTreeOutputDto;
  biases: {
    flags: Array<{
      key: CognitiveBiasKeyDto;
      nameZh: string;
      nameEn: string;
      severity: "high" | "medium" | "low";
      triggered: boolean;
      reasonZh: string;
      reasonEn: string;
      guardrailPromptZh: string;
      guardrailPromptEn: string;
      resolution: { status: "open" | "mitigated" | "accepted"; note: string };
    }>;
    triggeredCount: number;
    openHighCount: number;
    zeusCompletenessPct: number;
    icGateStatus: "ready" | "needs_review" | "blocked_bias";
  };
  signals: {
    overallScore: number | null;
    coveragePct: number;
    unresolvedRedFlags: number;
    conflictCount: number;
    publicLeadCount: number;
    verifiedEvidenceCount: number;
    totalEvidenceCount: number;
    notesText: string;
    dimScores: Partial<Record<string, number | null>>;
  };
  invalidSavedModel: boolean;
  persisted: boolean;
}

export interface PortfolioSimulatorInputDto {
  fundSize: number;
  portfolioCount: number;
  reserveRatio: number;
  outlierRate: number;
  writeOffRate: number;
  avgEntryPostMoney: number;
  followOnStepUp: number;
  outlierExitMultiple: number;
  moderateExitMultiple: number;
  managementFeePct: number;
  fundLifeYears: number;
  carryPct: number;
  subscriptionLineMonths: number;
}

export interface ReserveScenarioResultDto {
  key: "current" | "no_reserve" | "classical_60_40" | "heavy_pro_rata";
  labelZh: string;
  labelEn: string;
  reserveRatio: number;
  initialCapital: number;
  reserveCapital: number;
  initialCheckSize: number;
  feasible: boolean;
  initialOwnershipPct: number;
  grossTotalValue: number;
  grossMoic: number;
  netTvpi: number;
  lossRatioPct: number;
}

export interface FundPortfolioSimPayloadDto {
  currency: string;
  fundId: string;
  invalidSavedModel: boolean;
  input: PortfolioSimulatorInputDto;
  output: {
    currentScenario: ReserveScenarioResultDto;
    comparisonScenarios: ReserveScenarioResultDto[];
    outlierCaptureCurve: Array<{ portfolioCount: number; probAtLeastOne: number; probAtLeastTwo: number }>;
    stageSurvivalFunnel: Array<{ stage: string; survivalPct: number }>;
    subscriptionLineAlert: null | {
      severity: "warning" | "info";
      estimatedIrrBoostBps: number;
      unleveredIrrPct: number;
      withSubLineIrrPct: number;
      messageZh: string;
      messageEn: string;
    };
    iidAssumptionNoteZh: string;
    iidAssumptionNoteEn: string;
    netMultipleDisclaimerZh: string;
    netMultipleDisclaimerEn: string;
    strategyArchetype: "concentrated_standard" | "balanced_hybrid" | "systematic_power_law";
  };
  persisted: boolean;
}
