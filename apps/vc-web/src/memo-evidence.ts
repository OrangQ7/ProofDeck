import { currentRequests, supportedRequests } from "../../gateway/src/modules/vc-screening/dd-workflow-engine";
import { activeEvidence } from "../../shared/memo-source";
import { decisionChecks } from "../../gateway/src/modules/vc-screening/decision-checks";
import type { CompanyWorkspace, DdWorkflowDto, DealDecisionPayloadDto, DealDiagnosticsReportDto,
  DiagnosticEvidenceRefDto, EvidenceItem, ValuationDraftDto, ValuationOutputDto, WorkspaceRun } from "./api";
import { isOfflineScreen } from "./brief-priorities";
import { outsideEarlyTemplate } from "./stage-scope";

const clean = (v: string) => v.replace(/\s+/g, " ").trim();

export function memoCitation(e: EvidenceItem, zh: boolean) {
  const page = e.locationType === "page", para = e.locationType === "paragraph";
  const where = zh ? (page || para ? "第 " + e.locationValue + (page ? " 页" : " 段") : e.locationValue)
    : (page ? "p." : para ? "¶" : "") + e.locationValue;
  return "[" + clean(e.materialTitle) + " · " + where + " · v" + e.sourceVersion + "]";
}

interface MemoInputs {
  data: CompanyWorkspace; run: WorkspaceRun | null;
  valuation?: ValuationOutputDto | null; diagnostics?: DealDiagnosticsReportDto | null;
  ddWorkflow?: DdWorkflowDto | null; draft?: ValuationDraftDto | null;
  decision?: DealDecisionPayloadDto | null; materialWarning?: string;
}

export function memoEvidence(input: MemoInputs, zh: boolean) {
  const { data, run, decision } = input;
  let { ddWorkflow, diagnostics, draft, valuation } = input;
  const { deal } = data;
  if ([ddWorkflow, diagnostics, draft, decision].some(s => s && s.dealId !== deal.id))
    throw Error("memo_deal_mismatch");
  const evidence = activeEvidence(data);
  const active = new Map(evidence.map(e => [e.id, e]));
  const open = data.conflicts.filter(c => c.status === "open");
  const disputed = new Set(open.flatMap(c => c.members.flatMap(m => m.evidence.map(e => e.id))));
  const references = (ids: string[]) => [...new Set(ids.map(id => active.get(id))
    .filter((e): e is EvidenceItem => !!e).map(e => memoCitation(e, zh)))].join(" ");
  const conflicts = open.flatMap(c => {
    const members = c.members.map(m => ({ ...m, evidence: m.evidence.flatMap(ref => {
      const e = active.get(ref.id);
      return e && e.locationValue === ref.locationValue && e.locationType === ref.locationType &&
        e.sourceVersion === ref.sourceVersion && e.quotedText === ref.quotedText ? [e] : [];
    }) }));
    return members.length >= 2 && members.every(m => m.evidence.length) ? [{ ...c, members }] : [];
  });
  const filingFacts = data.filingFacts?.filter(f => active.has(f.evidenceId) && Number.isFinite(f.amount) &&
    !open.some(c => c.metricKey === f.metric && (c.periodLabel === f.period ||
      c.members.some(m => m.evidence.some(e => e.id === f.evidenceId)))));
  const originalTransaction = { ...data.originalTransaction };
  for (const key of ["pre", "round"] as const) {
    const term = originalTransaction[key];
    if (term && (!active.has(term.evidenceId) || !Number.isFinite(term.amount) || term.amount <= 0 ||
      open.some(c => c.metricKey === (key === "pre" ? "valuation" : "funding_raised"))))
      delete originalTransaction[key];
  }

  // Only a run belonging to this workspace can be used. A caller's copy may
  // have obsolete criteria even if its id is still current.
  const current = run && run.id === deal.latestRunId && !deal.mandateStale
    ? data.runs.find(r => r.id === run.id && r.status === "completed") : undefined;
  const local = !!current && isOfflineScreen(current.model);
  let invalid = false;
  let missingSource = false;
  const criteria = (current?.criteria ?? []).map(c => {
    const live = c.evidenceIds.length && !c.unavailableEvidenceCount && !c.conflictingEvidenceIds?.length &&
      c.evidenceIds.every(id => active.has(id) && !disputed.has(id));
    // Screening prose has no independent entailment review. A shared number,
    // a score, or a partial sentence cannot certify the rest of an assessment.
    // Only reproduce an entire cited passage. Keep scores labelled as judgments.
    const exact = live && clean(c.rationale) && c.evidenceIds.some(id =>
      clean(active.get(id)!.quotedText) === clean(c.rationale));
    if (live && (local || exact) && c.rawScore !== null)
      return { ...c, rationale: clean(c.rationale), verified: c.evidenceIds.every(id => active.get(id)!.evidenceType === "verified_fact") };
    if (c.rawScore !== null) {
      invalid = true;
      if (!c.evidenceIds.length || c.unavailableEvidenceCount || c.evidenceIds.some(id => !active.has(id))) missingSource = true;
    }
    return { ...c, rawScore: null, evidenceIds: [], rationale: "", verified: false };
  });
  // A module alert has no citation of its own. Only pass exact, directly
  // attributed disclosures. Warn if a review is still needed in the workspace.
  const cited = new Set(criteria.flatMap(c => c.evidenceIds));
  const flags = current ? deal.redFlags.flatMap(flag => {
    const match = evidence.find(e => cited.has(e.id) && clean(e.quotedText) === clean(flag));
    return match ? [clean(flag) + " " + memoCitation(match, zh)] : [];
  }) : [];
  const hold = !!run && (!current || invalid || (!local && (outsideEarlyTemplate(deal) ||
    deal.incompleteModules > 0 || !!deal.redFlags.length || !!open.length ||
    ddWorkflow?.riskGate.gate === "blocked" || input.materialWarning || !criteria.some(c => c.rawScore !== null))));
  const warnings = [input.materialWarning];
  if (flags.length < deal.redFlags.length) warnings.push(zh
    ? "有风险提示缺少可核对的出处，请查阅初筛记录。" : "Some risk alerts lack direct sources. Check the screening record.");
  if (conflicts.length !== open.length) warnings.push(zh
    ? "部分冲突的原文不完整，请补充材料后复核。" : "Some discrepancies lack current sources. Request updated records.");
  // The finance note can contradict the deck even if the last run cited a different page.
  const documentedConflict = (local || !run) && !missingSource && open.length > 0 && conflicts.length === open.length;
  if (documentedConflict) {
    warnings.push(zh
      ? "材料中的数字不一致。请逐项核对下方列出的原文，在尽调中记录采用哪个数字及其依据。"
      : "The documents report different figures. Compare the sources below and record your decision in due diligence.");
  } else if (hold) warnings.push(local ? (zh
    ? "部分初筛引用已失效或仍有争议。请核对当前材料和访问权限后重新初筛。" : "Check the current sources and permissions before repeating the offline review.") : zh
    ? "部分初筛依据缺失、已变更或存在冲突。已暂缓总分和建议，请核对原文并重新初筛。"
    : "Screening score and recommendation withheld. Check missing, changed or disputed evidence and rerun screening.");
  const result: CompanyWorkspace = { ...data, evidence, filingFacts, originalTransaction, conflicts,
    deal: { ...deal, redFlags: flags, suggestionReason: null, ...(hold ? {
      suggestedResult: "watch_requires_review", screeningScore: null, evidenceCoverage: null, fundFit: documentedConflict ? deal.fundFit : "unknown",
    } : {}) } };
  const screened = current ? { ...current, criteria } : null;

  if (ddWorkflow) {
    // Older workflow snapshots can contain a previously sent request title.
    // Rebuild its publication view against this memo's own original evidence.
    const live = supportedRequests(open, active);
    const materials = new Set(evidence.map(e=>e.materialId));
    // Only republish checks still supported by this memo's own source snapshot.
    const requested = new Set(ddWorkflow.decisionChecks?.map(c=>c.itemKey));
    const checks = requested.size ? decisionChecks(evidence).filter(c=>requested.has(c.itemKey)) : [];
    ddWorkflow = { ...ddWorkflow,
      decisionChecks: checks,
      requests: currentRequests(ddWorkflow.requests, live).filter(r=>!r.itemKey.startsWith("review:") ||
        checks.some(c=>c.itemKey===r.itemKey)).map(r =>
        r.materialId && !materials.has(r.materialId) ? {...r,materialTitle:null} : r),
      unregisteredConflicts: ddWorkflow.unregisteredConflicts?.map(c =>
        conflicts.some(found=>found.id===c.id) ? c : {...c,values:[]}),
      risks: ddWorkflow.risks.map(r => {
        if(!r.sourceKey || !r.evidenceIds?.some(id=>!active.has(id)))return r;
        return {...r,title:zh?"风险依据已变更，待复核":"Risk sources changed, review required",observation:""};
      }),
      judgment: ddWorkflow.judgment?.map(s => {
        const sources = s.sources.flatMap(ref => {
          const e = ref.evidenceId && active.get(ref.evidenceId);
          return e && ref.quote?.trim() && clean(e.quotedText).includes(clean(ref.quote)) && ref.location === e.locationType + ":" + e.locationValue
            ? [{ ...ref, materialTitle: e.materialTitle }] : [];
        });
        const stale = sources.length !== s.sources.length || s.latest?.evidenceIds.some(id => !active.has(id));
        return { ...s, sources, latest: stale && s.latest ? { ...s.latest, evidenceWithdrawn: true } : s.latest };
      }),
    };
  }
  const matches = (ref: DiagnosticEvidenceRefDto) => {
    const e = active.get(ref.evidenceId);
    return !!e && e.materialTitle === ref.materialTitle && e.locationValue === ref.locationValue && !!ref.quote.trim() && e.quotedText.includes(ref.quote);
  };
  if (diagnostics) {
    const cash = diagnostics.cashValley;
    diagnostics = { ...diagnostics,
      termSheetFlags: diagnostics.termSheetFlags.filter(f => matches(f.evidence)),
      sanityChecks: diagnostics.sanityChecks.filter(f => f.evidence ? matches(f.evidence) : conflicts.some(c => f.id === "sanity-impossible-conflict-" + c.id)),
      cashValley: cash.evidence.every(matches) && (cash.evidence.length || cash.status === "insufficient_data")
        ? cash : { ...cash, evidence: [], summaryZh: "原文待复核，暂不估算。", summaryEn: "Estimate withheld pending source review." } };
  }
  const valid = (ref: { evidenceId?: string; kind: string }, metric?: string) => {
    if (ref.kind === "company_stated" && !ref.evidenceId) return false;
    if (!ref.evidenceId) return true;
    const id = ref.evidenceId;
    return active.has(id) && !open.some(c => c.metricKey === metric && c.members.some(m => m.evidence.some(e => e.id === id)));
  };
  if (valuation && (!Object.entries(valuation.transactionSources ?? {}).every(([key, ref]) =>
    valid(ref, key === "askingPreMoney" ? "valuation" : key === "roundRaiseAmount" ? "funding_raised" : undefined)) ||
    (valuation.arrBasis && !valid(valuation.arrBasis, valuation.arrBasis.metric)))) {
    valuation = null;
    warnings.push(zh ? "估值依据已变更，请重新核对交易条款和收入。" : "Valuation withheld. Recheck the transaction and revenue sources.");
  }
  if (draft) {
    const stale = (s: { citations: { evidenceId: string | null }[] }) => s.citations.some(c => c.evidenceId && !active.has(c.evidenceId));
    draft = { ...draft, askRatios: draft.askRatios?.filter(s => !stale(s)),
      approval: draft.approval?.scenarios.some(s => s.adopted && stale(s)) ? { ...draft.approval, stale: true } : draft.approval };
  }
  return { data: result, run: screened, references, hold, valuation, diagnostics, ddWorkflow, draft, decision,
    materialWarning: warnings.filter(Boolean).join(" ") };
}

// Evidence revisions are append-only. Compare identity, permissions, locators,
// the selected run and current facts instead of hashing whole PDFs in the UI.
export function sameMemoSources(previous: CompanyWorkspace, current: CompanyWorkspace) {
  // Compare strings directly. An extracted block may change without the
  // underlying file hash changing, for instance after correcting its OCR.
  if (previous.evidence.length !== current.evidence.length ||
    previous.evidence.some((e, i) => e.quotedText !== current.evidence[i]?.quotedText)) return false;
  const key = (ws: CompanyWorkspace) => JSON.stringify([
    ws.deal, ws.runs.find(r => r.id === ws.deal.latestRunId), ws.conflicts, ws.originalTransaction, ws.filingFacts,
    ws.evidence.map(e => [e.id, e.materialId, e.materialTitle, e.sourceVersionId, e.sourceVersion, e.contentHash,
      e.locationType, e.locationValue, e.disabledAt, e.aiProcessingAllowed, e.storageAllowed, e.publicLead,
      e.blockIndex, e.supersedesId, e.evidenceType, e.locatorMetadata]),
  ]);
  return key(previous) === key(current);
}
