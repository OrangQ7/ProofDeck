import type { CompanyWorkspace, DashboardDeal, DdWorkflowDto, DrlItemDto, RiskDto } from "./api";
import { outsideEarlyTemplate } from "./stage-scope";
import { metricLabel } from "./text";
import { comparedFigures, humanizeRiskText, icImpactLabel, releaseCondition, settledFigure, verifiedNote } from "./judgment-display";

/** Only this run type uses fixed neutral values for every supported criterion. */
export function isOfflineScreen(model: string | null | undefined): boolean {
  return /^local-evidence-constrained-v1(?:\s*·\s*回测导入)?$/.test(model?.trim() ?? "");
}

/** Keep evidence and actual fund exclusions. Local extraction has no investment verdict. */
export function dashboardDealView(deal: DashboardDeal): DashboardDeal {
  const local = isOfflineScreen(deal.model);
  if (outsideEarlyTemplate(deal)) {
    return {
      ...deal,
      fundFit: "out_of_scope", screeningScore: null, suggestedResult: "check_only",
      suggestionReason: null, spikes: [], isOutlierSpike: false,
    };
  }
  if (!local && deal.suggestedResult !== "check_only") return deal;
  const excluded = deal.fundFit === "fail" && deal.suggestedResult === "reject";
  return {
    ...deal,
    screeningScore: null,
    suggestedResult: excluded ? "reject" : "check_only",
    suggestionReason: local && !excluded ? null : deal.suggestionReason,
    spikes: [],
    isOutlierSpike: false,
  };
}

/** Never fall back to an older, failed or still-running assessment in the comparison. */
export function comparisonView(workspace: CompanyWorkspace) {
  const current = workspace.runs.find((run) => run.status === "completed" && run.id === workspace.deal.latestRunId);
  const deal = dashboardDealView(current && isOfflineScreen(current.model)
    ? { ...workspace.deal, model: current.model }
    : workspace.deal);
  const run = deal.screeningScore != null && current ? current : null;
  return { ...workspace, deal: run ? deal : { ...deal, screeningScore: null }, run };
}

export function pendingOrCheckOnly(deal: DashboardDeal): boolean {
  return !deal.suggestedResult || deal.suggestedResult === "check_only";
}

/**
 * First-screen ranking: at most three items most likely to change the current decision.
 *
 * Tiers, in order:
 *   0  counts in the risk gate right now (unexcluded residual-critical risk, or a hard conflict not yet in the register) → P0
 *   1  a received document contradicts the claim (DRL "discrepancy")
 *   2  significant residual risk (makes the gate conditional, does not block)
 *   3  P0 request received and awaiting verification
 *   4  P0 request not yet sent
 *   5  P0 request sent, nothing back yet
 * Within a tier: likelihood × impact, then a historical conflict awaiting review goes after live ones.
 * Only tier 0 is labelled P0. A DRL item that was merely sent never lowers the risk it backs:
 * the risk keeps its tier and the item is shown as "sent, not received".
 */
export interface BriefPriority {
  id: string;
  blocking: boolean;
  title: string;
  why: string;
  missing: string;
  where: string;
  requestKey?: string;
  check?: NonNullable<DdWorkflowDto["decisionChecks"]>[number];
}

export interface BriefPriorities {
  items: BriefPriority[];
  more: number;
}

const LEVEL: Record<string, number> = { low: 1, medium: 2, high: 3 };
const level = (value: unknown) => (typeof value === "number" ? value : LEVEL[String(value)] ?? 2);
const clip = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function conflictIdOf(sourceKey: string | null): string | null {
  if (!sourceKey) return null;
  for (const prefix of ["sanity:sanity-impossible-conflict-", "conflict:"]) {
    if (sourceKey.startsWith(prefix)) return sourceKey.slice(prefix.length);
  }
  return null;
}

function linkedRequest(risk: RiskDto, requests: DrlItemDto[]): DrlItemDto | undefined {
  const ids = new Set(risk.mitigations.map((m) => m.drlItemId).filter(Boolean));
  const conflictId = conflictIdOf(risk.sourceKey);
  return requests.find((r) => ids.has(r.id)) ?? (conflictId ? requests.find((r) => r.itemKey.includes(conflictId)) : undefined);
}

function requestState(request: DrlItemDto | undefined, zh: boolean): string {
  switch (request?.status) {
    case "requested": return zh ? "补件已发出、尚未收到——发出不等于缓释，风险等级不变" : "Request sent, nothing received — sending is not mitigation";
    case "received": return zh ? "资料已收到，尚未核实" : "Document received, not yet verified";
    case "discrepancy": return zh ? "收到的资料与说法不符" : "Received document contradicts the claim";
    case "verified": return zh ? "资料已核实，但风险评级仍为严重，需更新残余评估" : "Verified, but residual rating is still critical";
    default: return zh ? "尚无缓释：缺一手材料或条款保护" : "No mitigation yet: needs primary evidence or a term protection";
  }
}

/** What is left once a figure is verified: not more evidence, but closing the risk in the register. */
function afterVerification(workflow: DdWorkflowDto, conflictId: string | null, registered: boolean, zh: boolean): Pick<BriefPriority, "why" | "missing"> | null {
  const note = verifiedNote(workflow, conflictId);
  if (!note) return null;
  return {
    why: zh ? `${settledFigure(note, zh)} — ${note.author}：${clip(note.finding, 60)} · ${icImpactLabel(note.icImpact, zh)}` : `${settledFigure(note, zh)} — ${note.author}: ${clip(note.finding, 60)}`,
    missing: zh
      ? `闸门未放行。${registered ? "" : "先点“从诊断导入”登记这条风险；"}${releaseCondition(note, zh)}`
      : `The gate is still closed. ${registered ? "" : "Import the risk first; "}${releaseCondition(note, zh)}`,
  };
}

const EARLY_SAAS_ONLY_DRL_KEYS = new Set([
  "tpl:cohort-retention",
  "tpl:arr-bridge",
  "tpl:revenue-by-type",
  "tpl:pipeline",
  "tpl:contractors",
  "tpl:cap-table",
  "tpl:option-pool",
  "tpl:valuation-basis",
]);

export function rankBriefPriorities(workflow: DdWorkflowDto | null, zh: boolean, limit = 3, outOfEarlyScope = false): BriefPriorities {
  if (!workflow) return { items: [], more: 0 };
  const ranked: Array<BriefPriority & { tier: number; weight: number }> = [];
  const shownRequests = new Set<string>();
  const registerWhere = zh ? "尽调 › 风险登记册" : "DD › Risk register";
  const drlWhere = zh ? "尽调 › 补件清单" : "DD › Request list";

  for (const conflict of workflow.unregisteredConflicts ?? []) {
    ranked.push({
      id: `conflict:${conflict.id}`, tier: 0, weight: 9, blocking: true,
      title: zh ? `待核对口径 · ${metricLabel(conflict.metricKey, true)}（${conflict.periodLabel === "unspecified" ? "未注明期间" : conflict.periodLabel}）` : `Data conflict: ${metricLabel(conflict.metricKey, false)} (${conflict.periodLabel})`,
      why: (() => {
        const shown = conflict.values?.length ? comparedFigures(conflict.values, zh, zh ? " 与 " : " vs ") : clip(conflict.summary, 60);
        return zh ? `不同材料列示的数值为 ${shown}。需核实统计范围和所属期间，核实前暂停上会。` : `Reported figures differ (${shown}). Check definitions and periods before IC.`;
      })(),
      missing: zh ? "能确定以哪个数为准的一手材料（合同、账目或客户名单）" : "Primary evidence that settles which figure is right",
      where: zh ? "尽调 › 风险登记册（从诊断导入后可分配和缓释）" : "DD › Risk register (import to assign and mitigate)",
      ...afterVerification(workflow, conflict.id, false, zh),
    });
  }

  for (const risk of workflow.risks) {
    if (risk.excludedFromGate) continue;
    const blocking = risk.residualRating === "critical";
    if (!blocking && risk.residualRating !== "significant") continue;
    const request = linkedRequest(risk, workflow.requests);
    if (request) shownRequests.add(request.id);
    // The register keeps the wording from when the risk was imported; the figures still in use may have changed since.
    const sources = workflow.judgment?.find((s) => s.open && s.key === `conflict:${conflictIdOf(risk.sourceKey)}`)?.sources;
    const live = sources && comparedFigures(sources.map(s => s.value ?? "?"), zh, zh ? " 与 " : " vs ");
    const weight = level(risk.residualLikelihood ?? risk.likelihood) * level(risk.residualImpact ?? risk.impact);
    if (risk.falsePositiveEligible) {
      const reviewer = workflow.riskReviewer?.reviewer;
      ranked.push({
        id: risk.id, tier: blocking ? 0 : 2, weight: weight - 0.5, blocking,
        title: humanizeRiskText(risk.title, zh),
        why: zh ? "当前材料已无这项冲突。指定复核人核对原文、确认排除后才能解除这项阻断。" : "Current evidence no longer shows this conflict. A designated reviewer must check the source before lifting the block.",
        missing: reviewer
          ? (zh ? `等待 ${reviewer} 引用原文确认排除` : `Waiting for ${reviewer} to confirm with cited evidence`)
          : (zh ? "尚未指定复核人——指定前无法排除" : "No reviewer designated — cannot be excluded yet"),
        where: registerWhere,
      });
      continue;
    }
    ranked.push({
      id: risk.id, tier: blocking ? 0 : 2, weight, blocking,
      title: humanizeRiskText(risk.title, zh),
      why: live ? (zh ? `跨材料口径不一致：${live}` : `Conflicting figures across materials: ${live}`) : clip(humanizeRiskText(risk.observation || risk.title, zh)),
      missing: requestState(request, zh),
      where: request ? drlWhere : registerWhere,
      requestKey: request?.itemKey,
      ...(verifiedNote(workflow, conflictIdOf(risk.sourceKey))
        ? { ...afterVerification(workflow, conflictIdOf(risk.sourceKey), true, zh), where: registerWhere, requestKey: undefined } : {}),
    });
  }

  // Issuer disclosures warrant a question, never a fabricated critical rating.
  // A linked request occupies only one slot even after its status changes.
  for (const check of workflow.decisionChecks ?? []) {
    const request = workflow.requests.find(r=>r.itemKey===check.itemKey);
    if (request) shownRequests.add(request.id);
    if (request?.status === "verified" || request?.status === "not_applicable") continue;
    ranked.push({
      id:check.itemKey, tier:request?.status==="discrepancy" ? 1 : 2.5, weight:0,
      check, blocking:false, requestKey:request?.itemKey,
      title:zh ? check.titleZh : check.titleEn, why:zh ? check.whyZh : check.whyEn,
      missing:request && request.status!=="not_requested" ? requestState(request,zh) : zh ? check.askZh : check.askEn,
      where:zh ? "查看披露原文" : "Inspect the disclosure",
    });
  }
  const requestTier: Record<string, number> = { discrepancy: 1, received: 3, not_requested: 4, requested: 5 };
  for (const request of workflow.requests) {
    if (shownRequests.has(request.id) || request.priority !== "P0") continue;
    if (outOfEarlyScope && EARLY_SAAS_ONLY_DRL_KEYS.has(request.itemKey)) continue;
    const tier = requestTier[request.status];
    if (tier == null || (tier > 1 && request.source === "conflict")) continue;
    ranked.push({
      id: request.id, tier, weight: request.unblocks.length, blocking: false,
      title: zh ? request.titleZh : request.titleEn,
      why: clip(zh ? request.purposeZh : request.purposeEn),
      missing: request.status === "not_requested"
        ? (zh ? "尚未向公司发出补件请求" : "Not yet requested from the company")
        : requestState(request, zh),
      where: drlWhere,
      requestKey: request.itemKey,
    });
  }

  ranked.sort((a, b) => a.tier - b.tier || b.weight - a.weight);
  return {
    items: ranked.slice(0, limit).map(({ tier: _tier, weight: _weight, ...item }) => item),
    more: Math.max(0, ranked.length - limit),
  };
}
