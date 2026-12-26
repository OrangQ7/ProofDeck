// Per-page edits to the two published Seed cases. All document sources stay immutable.
import { activeEvidence } from "../../shared/memo-source";
import { rawConflictValue } from "../../shared/conflict-values";
import {
  DD_LINES, DRL_STATUSES, DRL_STATUSES_NEEDING_MATERIAL, PROTECTIONS, RISK_CATEGORIES,
  TERM_ASK_STATUSES, analyzeRevenueQuality, assessRisk, emptyRevenueQualityInput,
  founderRequestText, icReadiness, impactFromExposure, protectionChecklist, riskGate,
  supportedRequests,
} from "../../gateway/src/modules/vc-screening/dd-workflow-engine";
import type {
  CompanyWorkspace, DdWorkflowDto, DrlItemDto, IcPlanDto, JudgmentNoteDto, RiskDto, TermAskDto,
} from "./api";

type Routes = Record<string, any>;
type Suggestions = Pick<DdWorkflowDto, "requests" | "risks" | "evidenceLabels">;
const newId = () => crypto.randomUUID();
const stamp = () => new Date().toISOString();
const trim = (v: unknown) => typeof v === "string" ? v.trim() : "";
const norm = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
const sourceId = (key: string | null) => /^(?:sanity:sanity-impossible-conflict-|conflict:)(.+)$/.exec(key ?? "")?.[1];

export function refreshReadiness(routes: Routes, dealId: string) {
  const base = "/v1/vc/deals/" + dealId;
  const dd: DdWorkflowDto = routes[base + "/dd-workflow"];
  const valuation = routes[base + "/valuation"];
  const waterfall = routes[base + "/waterfall"];
  if (!dd) return;
  dd.icReadiness = icReadiness({
    criteria: routes[base + "/workspace"].runs[0]?.criteria ?? [],
    compsPeerCount: valuation?.output?.peersAssumed ? 0 : valuation?.output?.comps?.peerCount ?? 0,
    valuationSaved: Boolean(valuation?.persisted),
    waterfallSaved: Boolean(waterfall?.persisted && waterfall.input.termsStatus !== "hypothetical"),
    revenueLinesEntered: dd.revenueQuality.input.revenueLines.length,
    termsInSheet: dd.termAsks.filter(t => t.status === "in_term_sheet" || t.status === "agreed").length,
    plan: dd.icPlan, riskCount: dd.risks.length, riskGate: dd.riskGate.gate,
  });
}

function refreshReview(routes: Routes, base: string, dd: DdWorkflowDto, ws: CompanyWorkspace) {
  const evidence = activeEvidence(ws);
  const live = supportedRequests(ws.conflicts, new Map(evidence.map(e => [e.id, e])));
  dd.requests.sort((a, b) => a.priority.localeCompare(b.priority));
  for (const status of DRL_STATUSES) dd.requestCounts[status] = dd.requests.filter(r => r.status === status).length;
  for (const locale of ["zh", "en"] as const) {
    const open = dd.requests.flatMap(r => {
      if (!["not_requested", "requested", "discrepancy"].includes(r.status)) return [];
      const ask = r.source === "conflict" ? live.get(r.itemKey) : r;
      if (!ask) return [];
      const prefix = r.status !== "discrepancy" ? "" : locale === "zh" ? "请补充说明或提供修订资料：" : "Follow-up on the response: ";
      return [{ line: ask.line, title: prefix + (locale === "zh" ? ask.titleZh : ask.titleEn) }];
    });
    routes[base + "/dd-workflow/founder-request?locale=" + locale] = { text: founderRequestText(open, locale) };
  }
  routes[base + "/dd-workflow/founder-request"] = routes[base + "/dd-workflow/founder-request?locale=zh"];
  for (const subject of dd.judgment ?? []) {
    const row = dd.requests.find(r => r.id === subject.latest?.drlItemId) ?? dd.requests.find(r => r.itemKey === subject.key);
    const receivedId = row && DRL_STATUSES_NEEDING_MATERIAL.includes(row.status) ? row.materialId : null;
    subject.receivedEvidence = evidence.filter(e => e.materialId === receivedId).slice(0, 20).map(e => ({
      evidenceId: e.id, materialTitle: e.materialTitle, location: e.locationType + ":" + e.locationValue,
      quote: e.quotedText.replace(/\s+/g, " ").slice(0, 300),
    }));
  }
  const requests = new Map(dd.requests.map(r => [r.id, r.status]));
  const terms = new Map(dd.termAsks.map(t => [t.id, t.status]));
  for (const r of dd.risks) {
    const result = assessRisk(r, requests, terms);
    r.mitigations.forEach((m, i) => Object.assign(m, result.mitigations[i]));
    r.inherentRating = result.inherentRating;
    r.residualRating = result.residualRating;
    r.mitigated = result.mitigated;
    r.residualIgnored = result.residualIgnored;
  }
  // Removing a registered risk must put its open source conflict back in the gate.
  const registered = new Set(dd.risks.map(r => sourceId(r.sourceKey)));
  dd.unregisteredConflicts = ws.conflicts.filter(c => !registered.has(c.id)).map(c => ({
    id: c.id, metricKey: c.metricKey, periodLabel: c.periodLabel, summary: c.summary,
    values: c.members.filter(m => m.evidence.some(ref => evidence.some(e => e.id === ref.id))).map(rawConflictValue),
  }));
  dd.riskGate = riskGate([...dd.risks.filter(r => !r.excludedFromGate).map(r => r.residualRating), ...dd.unregisteredConflicts.map(() => "critical" as const)]);
  Object.assign(dd, { protections: protectionChecklist(dd.termAsks, evidence.map(e => ({ evidenceId: e.id, text: e.quotedText }))) });
  refreshReadiness(routes, dd.dealId);
}

function addRequest(dd: DdWorkflowDto, body: any) {
  const title = trim(body.title);
  if (body.reviewKey || !DD_LINES.includes(body.line) || !title || title.length > 500) return;
  const found = dd.requests.find(r => body.conflictId ? r.itemKey === "conflict:" + body.conflictId :
    [r.titleZh, r.titleEn].some(t => norm(t) === norm(title)));
  if (found) return { ...found, existing: true };
  // Open conflicts in the public cases already have a source-linked request.
  if (body.conflictId) return;
  const row: DrlItemDto = {
    id: newId(), itemKey: "manual:" + newId(), line: body.line, priority: body.priority === "P1" ? "P1" : "P0",
    titleZh: title, titleEn: title, purposeZh: trim(body.purpose), purposeEn: trim(body.purpose),
    unblocks: [], source: "manual", status: "not_requested", materialId: null, materialTitle: null,
    note: null, updatedAt: stamp(), updatedBy: "Demo Analyst",
  };
  dd.requests.push(row);
  return { ...row, existing: false };
}

function editRequest(dd: DdWorkflowDto, id: string, patch: any) {
  const row = dd.requests.find(r => r.id === id);
  if (!row) return;
  const materialId = patch.materialId === undefined ? row.materialId : patch.materialId;
  const doc = dd.materials.find(m => m.id === materialId) as { title: string; canVerify?: boolean } | undefined;
  if (materialId != null && !doc) return;
  const relinked = row.status === "verified" && materialId !== row.materialId;
  const status = patch.status ?? (relinked ? "received" : row.status);
  if (!DRL_STATUSES.includes(status)) return;
  if (DRL_STATUSES_NEEDING_MATERIAL.includes(status) && !doc) throw Error("vc_dd_status_needs_material");
  if (status === "verified" && (!doc?.canVerify || relinked)) throw Error("vc_dd_material_not_verifiable");
  const note = patch.note === undefined ? row.note : trim(patch.note).slice(0, 2000) || null;
  return Object.assign(row, { status, materialId, materialTitle: doc?.title ?? null, note, updatedAt: stamp(), updatedBy: "Demo Analyst" });
}

function saveJudgment(dd: DdWorkflowDto, ws: CompanyWorkspace, input: any) {
  const subject = dd.judgment?.find(s => s.key === input.subjectKey && s.open);
  const { status, icImpact, priceImpact } = input;
  const finding = trim(input.finding), author = trim(input.author);
  const nextStep = trim(input.nextStep) || null, verifiedValue = trim(input.verifiedValue) || null;
  const drlItemId = trim(input.drlItemId) || null;
  const evidenceIds = [...new Set<string>(input.evidenceIds ?? [])];
  const allowed = new Set(activeEvidence(ws).map(e => e.id));
  if (!subject || !finding || !author || finding.length > 2000 || author.length > 200 ||
      !["unverified", "in_progress", "verified"].includes(status) ||
      !["no_change", "proceed_with_conditions", "defer_ic"].includes(icImpact) ||
      !["no_change", "revisit_price"].includes(priceImpact) || evidenceIds.some(id => !allowed.has(id)) ||
      (drlItemId && !dd.requests.some(r => r.id === drlItemId)) ||
      (status === "verified" ? !verifiedValue || !evidenceIds.length : verifiedValue || (!nextStep && !drlItemId))) return;
  // The two supplied PDFs are both company documents. An analyst note cannot independently validate either.
  const note: JudgmentNoteDto = {
    id: newId(), subjectKey: subject.key, status, finding, author, verifiedValue, evidenceIds, icImpact,
    priceImpact, nextStep, drlItemId, sources: structuredClone(subject.sources), createdAt: stamp(), independent: false,
  };
  subject.history.unshift(note);
  subject.latest = note;
  return note;
}

function savePlan(dd: DdWorkflowDto, plan: IcPlanDto) {
  if (!Array.isArray(plan.milestones) || !Array.isArray(plan.exitOptions) || !Array.isArray(plan.fundSupport) ||
      plan.milestones.length > 20 || plan.exitOptions.length > 20) return;
  dd.icPlan = {
    useOfFunds: trim(plan.useOfFunds).slice(0, 4000),
    milestones: plan.milestones.filter(m => trim(m.milestone)).map(m => ({
      milestone: trim(m.milestone), metric: trim(m.metric), targetDate: trim(m.targetDate),
    })),
    fundSupport: plan.fundSupport.map(trim).filter(Boolean).slice(0, 20),
    exitOptions: plan.exitOptions.filter(e => trim(e.name) || trim(e.rationale)).map(e => ({
      route: ["strategic", "financial", "ipo", "secondary"].includes(e.route) ? e.route : "strategic",
      name: trim(e.name), rationale: trim(e.rationale), verified: e.verified === true,
    })),
  };
  return dd.icPlan;
}

const termKeys = [...PROTECTIONS.map(p => p.key), "earn_out", "condition_precedent", "escrow_indemnity", "founder_vesting", "key_person", "other"];
function addTerm(dd: DdWorkflowDto, input: any) {
  const description = trim(input.description);
  if (!description || description.length > 1000 || !termKeys.includes(input.termKey)) return;
  const ask: TermAskDto = { id: newId(), termKey: input.termKey, description, status: "proposed", updatedAt: stamp() };
  dd.termAsks.push(ask);
  return ask;
}

function createRisk(body: any, ws: CompanyWorkspace): RiskDto | undefined {
  const title = trim(body.title).slice(0, 300);
  const { category, likelihood, impact, exposureAmount = null } = body;
  if (!title || !RISK_CATEGORIES.includes(category) || ![1, 2, 3].includes(likelihood) || ![1, 2, 3].includes(impact) ||
      exposureAmount != null && (!Number.isFinite(exposureAmount) || exposureAmount < 0)) return;
  const derived = impactFromExposure(exposureAmount, ws.deal.requestedCheckSize);
  const risk = { id: newId(), likelihood, impact: derived ?? impact, residualLikelihood: null, residualImpact: null, mitigations: [] };
  const result = assessRisk(risk, new Map(), new Map());
  return {
    ...risk, sourceKey: null, title, category, exposureAmount, impactFromExposure: derived != null,
    observation: trim(body.observation).slice(0, 2000), evidenceIds: [], owner: null, updatedAt: stamp(),
    falsePositiveEligible: false, excludedFromGate: false, reviewHistory: [],
    inherentRating: result.inherentRating, residualRating: result.residualRating, mitigated: false, residualIgnored: false,
  };
}

function importRisks(dd: DdWorkflowDto, ws: CompanyWorkspace, suggestions: Suggestions) {
  const start = dd.risks.length;
  for (const risk of suggestions.risks) {
    if (!dd.risks.some(r => r.sourceKey === risk.sourceKey)) dd.risks.push(structuredClone(risk));
  }
  dd.evidenceLabels = { ...dd.evidenceLabels, ...suggestions.evidenceLabels };
  for (const f of dd.revenueQuality.output.findings) {
    const sourceKey = "revenue:" + f.code + ":" + f.titleEn;
    if (f.severity === "info" || dd.risks.some(r => r.sourceKey === sourceKey)) continue;
    const level = f.severity === "critical" ? 3 : 2;
    const risk = createRisk({ category: "financial", title: f.titleZh, observation: f.detailZh, likelihood: level, impact: level }, ws);
    if (risk) dd.risks.push({ ...risk, sourceKey });
  }
  return { imported: dd.risks.length - start };
}

function editRisk(dd: DdWorkflowDto, id: string, sub: string, method: string, body: any) {
  const risk = dd.risks.find(r => r.id === id);
  if (!risk) return;
  if (!sub && method === "DELETE" && !risk.reviewHistory.length) {
    dd.risks = dd.risks.filter(r => r.id !== id);
  } else if (!sub && method === "PATCH") {
    const fields = ["likelihood", "impact", "residualLikelihood", "residualImpact"] as const;
    if (!Object.keys(body).length || Object.keys(body).some(k => !fields.some(f => f === k) ||
        ![1, 2, 3].includes(body[k]) && !(k.startsWith("residual") && body[k] === null)) ||
        risk.impactFromExposure && body.impact !== undefined) return;
    for (const key of fields) if (body[key] !== undefined) risk[key] = body[key];
  } else if (sub === "/mitigations" && method === "POST") {
    const description = trim(body.description).slice(0, 1000);
    if (!description || !["dd_action", "deal_term", "post_investment"].includes(body.type)) return;
    let drlItemId: string | null = null, termAskId: string | null = null;
    if (body.type === "dd_action") {
      drlItemId = body.drlItemId ? dd.requests.find(r => r.id === body.drlItemId)?.id ?? null :
        addRequest(dd, { line: body.line ?? "commercial", title: description })?.id ?? null;
      if (!drlItemId) return;
    } else if (body.type === "deal_term") {
      termAskId = addTerm(dd, { termKey: body.termKey ?? "other", description })?.id ?? null;
      if (!termAskId) return;
    }
    risk.mitigations.push({ id: newId(), type: body.type, description, drlItemId, termAskId, effective: false, reasonZh: "", reasonEn: "" });
  } else if (sub.startsWith("/mitigations/") && method === "DELETE") {
    const index = risk.mitigations.findIndex(m => sub === "/mitigations/" + m.id);
    if (index < 0) return;
    risk.mitigations.splice(index, 1);
  } else if (sub === "/reviews" && method === "POST" && body.action === "propose") {
    const conflictId = sourceId(risk.sourceKey);
    const reviewer = trim(body.reviewer), reason = trim(body.reason);
    if (!conflictId || !reviewer || !reason) return;
    risk.reviewHistory.unshift({ action: "propose", reviewer, reason, conflictId, reviewedAt: stamp() });
  } else return;
  risk.updatedAt = stamp();
  return { ok: true };
}

export function reviewUpdate(routes: Routes, path: string, method: string, body: any, dealId: string): unknown {
  const base = "/v1/vc/deals/" + dealId;
  const dd: DdWorkflowDto = routes[base + "/dd-workflow"];
  const ws: CompanyWorkspace = routes[base + "/workspace"];
  const suggestions: Suggestions = routes[base + "/suggestions"];
  if (dd?.dealId !== dealId || !ws) return;
  let result: unknown;
  const row = /^\/v1\/vc\/(dd-requests|dd-risks|term-asks)\/([^/]+)(.*)$/.exec(path);
  if (method === "POST" && path === base + "/dd-requests") result = addRequest(dd, body);
  else if (method === "PATCH" && row?.[1] === "dd-requests" && !row[3]) result = editRequest(dd, row[2], body);
  else if (method === "POST" && path === base + "/dd-requests/sync" && suggestions) {
    const bySource: Record<string, number> = {};
    const pending = suggestions.requests.filter(s => !dd.requests.some(r => r.itemKey === s.itemKey));
    for (const s of pending) {
      dd.requests.push({ ...structuredClone(s), updatedAt: stamp() });
      bySource[s.source] = (bySource[s.source] ?? 0) + 1;
    }
    dd.suggestedRequests = { add: 0, bySource: {}, close: 0, reopen: 0 };
    result = { added: pending.length, bySource, closed: 0, reopened: 0 };
  } else if (method === "POST" && path === base + "/judgment-notes") result = saveJudgment(dd, ws, body);
  else if (method === "PUT" && path === base + "/ic-plan") result = savePlan(dd, body);
  else if (method === "POST" && path === base + "/term-asks") result = addTerm(dd, body);
  else if (method === "PATCH" && row?.[1] === "term-asks" && !row[3]) {
    const term = dd.termAsks.find(t => t.id === row[2]);
    if (!term || !TERM_ASK_STATUSES.includes(body.status)) return;
    result = Object.assign(term, { status: body.status, updatedAt: stamp() });
  } else if (method === "PUT" && path === base + "/revenue-quality") {
    if (!Array.isArray(body.years) || !Array.isArray(body.revenueLines) || body.years.length > 15 || body.revenueLines.length > 40) return;
    const input = { ...emptyRevenueQualityInput(), ...structuredClone(body) };
    const claims = ws.conflicts.filter(c => c.metricKey === "arr").flatMap(c => c.members.flatMap(m =>
      m.normalizedValueNumeric == null ? [] : [{ claimId: m.id, value: m.normalizedValueNumeric,
        periodLabel: c.periodLabel, currency: m.normalizedUnit?.split("/")[0], text: m.claimText }]));
    result = dd.revenueQuality = { input, output: analyzeRevenueQuality(input, claims) };
  } else if (method === "POST" && path === base + "/dd-risks/import" && suggestions) result = importRisks(dd, ws, suggestions);
  else if (method === "POST" && path === base + "/dd-risks") {
    const risk = createRisk(body, ws);
    if (!risk) return;
    dd.risks.push(risk);
    result = { ok: true };
  } else if (row?.[1] === "dd-risks") result = editRisk(dd, row[2], row[3], method, body);
  else if (method === "PUT" && path === base + "/risk-reviewer") {
    const reviewer = trim(body.reviewer), assignedBy = trim(body.assignedBy), reason = trim(body.reason);
    if (!reviewer || !assignedBy || !reason) return;
    result = dd.riskReviewer = { reviewer, assignedBy, reason, assignedAt: stamp() };
  }
  if (result !== undefined) refreshReview(routes, base, dd, ws);
  return result;
}
