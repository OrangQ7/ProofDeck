import { memoEvidence } from "../memo-evidence";
import { loadMemoSnapshot, sameMemoSnapshot, type MemoSnapshot } from "../memo-snapshot";
import { filingSummary } from "../filing-facts";
import { isOfflineScreen } from "../brief-priorities";
import { consistentBaseline, eligibleForMemo } from "../ic-snapshot";
import { Check, Code2, Copy, Download, Eye, MessageSquare, Printer, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  computeRankingScore,
  type CompanyWorkspace,
  type DdWorkflowDto,
  type DealDiagnosticsReportDto,
  type ValuationOutputDto,
  type ValuationDraftDto,
  type DealDecisionPayloadDto,
  type WorkspaceRun,
} from "../api";
import type { Locale } from "../i18n";
import { dimensionLabel } from "./DimensionRadar";
import { arrLine, groundedRange, groundedTransaction, sourceLabel, trialReasons, valuationGrounding } from "../transaction-display";
import { coverageHelp, memoSections, reviewRecord, riskReview } from "../memo-review";
import { conflictSummary, gateSummary, humanizeRiskText, reviewRiskTitle, reviewTime, settledFigure, sourceLines, subjectTitle, verifiedNote } from "../judgment-display";
import { describeDilution, waterfallTermsLabel } from "../waterfall-scenario";
import { outsideEarlyTemplate } from "../stage-scope";
import { criterionLabel, geoLabel, isPublicFilingTitle, metricLabel, stageLabel } from "../text";

interface IcMemoModalProps {
  followup?: string;
  locale: Locale;
  data: CompanyWorkspace;
  run: WorkspaceRun | null;
  onClose: () => void;
}

function verdictLabel(verdict: string | null | undefined, zh: boolean): string {
  if (!verdict) return "—";
  const mapZh: Record<string, string> = {
    proceed: "建议推进",
    watch_requires_review: "需人工复核",
    watch: "观察 / 补材料",
    reject: "建议放弃",
    check_only: "仅抽取与核对",
  };
  const mapEn: Record<string, string> = {
    proceed: "Proceed",
    watch_requires_review: "Needs Review",
    watch: "Watch / Request Info",
    reject: "Pass / Reject",
    check_only: "Source review only",
  };
  return (zh ? mapZh[verdict] : mapEn[verdict]) ?? verdict;
}

function fitLabel(fit: string | null | undefined, zh: boolean, offline: boolean): string {
  if (offline && !zh && fit !== "out_of_scope") {
    if (fit === "fail") return "Outside mandate rules";
    if (fit === "pass") return "Meets mandate rules";
    return "To be assessed";
  }
  if (fit === "pass") return zh ? "通过" : "Pass";
  if (fit === "fail") return zh ? "不通过" : "Fail";
  if (fit === "out_of_scope") return zh ? "不套早期模板" : "Outside template";
  return zh ? "待核实" : "Unknown";
}

// A literal excerpt must not introduce active HTML or Markdown links in the download.
function excerptMarkdown(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/([\\`*_[\]|])/g, "\\$1");
}

function cleanSpacing(text: string): string {
  return text.replace(/(\d+(?:\.\d+)?)(USD|CNY|EUR|GBP)(M|K)?\b/g, "$1 $2$3");
}

function riskLabel(risk: DdWorkflowDto["risks"][number], zh: boolean, diagnostics?: DealDiagnosticsReportDto | null) {
  if (risk.falsePositiveEligible && !risk.excludedFromGate) return reviewRiskTitle(risk, zh);
  if (zh || !risk.sourceKey) return risk.title;
  // Only translate built-in labels. Preserve any custom wording entered by the analyst.
  const finding = diagnostics?.sanityChecks.find(s => risk.sourceKey === "sanity:" + s.id)
    ?? diagnostics?.termSheetFlags.find(s => risk.sourceKey === "term:" + s.code)
    ?? diagnostics?.privateCleanupFlags.find(s => risk.sourceKey === "cleanup:" + s.code);
  if (finding && risk.title === finding.titleZh) return finding.titleEn;
  return humanizeRiskText(risk.title, false);
}

function reviewStatusText(count: number, level: "critical" | "significant") {
  const status = level === "critical" ? "Blocked" : "Conditional";
  return `${status} (${count} open ${level} ${count === 1 ? "risk" : "risks"})`;
}

function requestSummary(dd: DdWorkflowDto, zh: boolean) {
  const c = dd.requestCounts;
  return zh
    ? `总计 ${dd.requests.length} 项（已核实 ${c.verified} · 已收到 ${c.received} · 已发送 ${c.requested} · 未发送 ${c.not_requested} · 有出入 ${c.discrepancy} · 不适用 ${c.not_applicable}）`
    : `${dd.requests.length} total (${c.verified} verified, ${c.received} received, ${c.requested} sent, ${c.not_requested} unsent, ${c.discrepancy} ${c.discrepancy === 1 ? "discrepancy" : "discrepancies"}, ${c.not_applicable} N/A)`;
}

function conflictPeriod(p: string, zh: boolean) {
  if (zh) return "（" + (p === "unspecified" ? "未注明期间" : p) + "）";
  return " (" + (p === "unspecified" ? "period unspecified" : p) + ")";
}

function metricLabelZh(key: string): string {
  return metricLabel(key, true);
}

export function buildMarkdownMemo(
  locale: Locale,
  data: CompanyWorkspace,
  run: WorkspaceRun | null,
  valuation?: ValuationOutputDto | null,
  diagnostics?: DealDiagnosticsReportDto | null,
  ddWorkflow?: DdWorkflowDto | null,
  approvedModel?: string | null,
  draft?: ValuationDraftDto | null,
  decision?: DealDecisionPayloadDto | null,
  materialWarning = "",
): string {
  return renderMarkdownMemo(locale, memoEvidence({ data, run, valuation, diagnostics, ddWorkflow, draft, decision, materialWarning }, locale === "zh"), approvedModel);
}

function renderMarkdownMemo(locale: Locale, view: ReturnType<typeof memoEvidence>, model?: string | null) {
  const zh = locale === "zh";
  const { data, run, valuation, diagnostics, ddWorkflow, draft, decision, materialWarning, hold, references: citeText } = view;
  const approvedModel = valuation ? model : null;
  const deal = data.deal;
  const rank = computeRankingScore(deal);
  const criteria = run?.criteria ?? [];
  const scored = criteria.filter((c) => c.rawScore !== null);
  const strengths = [...scored].filter((c) => (c.rawScore ?? 0) >= 3).sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0)).slice(0, 4);
  const concerns = [...scored].filter((c) => (c.rawScore ?? 0) <= 1).sort((a, b) => (a.rawScore ?? 0) - (b.rawScore ?? 0)).slice(0, 4);
  const isOfflineHeuristic = !run || isOfflineScreen(run.model);
  const sep = zh ? "：" : ": ";
  const gate = ddWorkflow?.riskGate;
  const gateText = !gate
    ? "—"
    : gate.gate === "blocked"
      ? zh ? `阻断（${gate.openCritical} 项未缓释严重风险）` : reviewStatusText(gate.openCritical, "critical")
      : gate.gate === "conditional"
        ? zh ? `有条件（${gate.openSignificant} 项未缓释重大风险）` : reviewStatusText(gate.openSignificant, "significant")
        : zh ? "暂未登记阻断项" : "No blockers on record";

  const filingOnly = filingWithoutTerms(data, valuation);
  const hasPublicFiling = data.evidence.some((e) => !e.disabledAt && !e.publicLead && isPublicFilingTitle(e.materialTitle));
  const dealFitValue = outsideEarlyTemplate(deal) && deal.fundFit === "unknown" ? "out_of_scope" : deal.fundFit;
  const openRisks = (ddWorkflow?.risks ?? []).filter((r) => !r.excludedFromGate && (r.residualRating === "critical" || r.residualRating === "significant"));

  const lines: string[] = [
    `# ${deal.companyName} — ${zh ? "投委会初筛简报" : "Investment committee screening memo"}`,
    "",
    ...(materialWarning ? ["> **" + materialWarning + "**", ""] : []),
    `| ${zh ? "字段" : "Field"} | ${zh ? "内容" : "Value"} |`,
    `|---|---|`,
    `| ${zh ? "阶段 / 赛道 / 地域" : "Stage / sector / location"} | ${[deal.stage ? stageLabel(deal.stage, zh) : null, deal.sector, deal.geography ? geoLabel(deal.geography, zh) : null].filter(Boolean).join(" / ") || "—"} |`,
    isOfflineHeuristic
      ? (zh ? "| 处理方式 | 本地规则提取 · 商业判断由团队复核 |" : "| Mode | Source review only · analyst assessment required |")
      : `| ${zh ? "系统建议" : "System Verdict"} | **${verdictLabel(deal.suggestedResult, zh)}**${deal.suggestionReason ? (zh ? `（${deal.suggestionReason}）` : ` (${deal.suggestionReason})`) : ""} |`,
    `| ${zh ? "风险闸门" : "IC status"} | **${gateText}**${ddWorkflow ? ` · ${zh ? "上会完整性" : "IC readiness"} ${ddWorkflow.icReadiness.completeCount}/9` : ""} |`,
    !run || hold ? `| ${zh ? "有效原文片段" : "Active excerpts"} | ${data.evidence.filter(e => !e.disabledAt && !e.publicLead).length} |` : isOfflineHeuristic
      ? `| ${zh ? "引用覆盖率" : "Citation coverage"} | ${Math.round(deal.evidenceCoverage ?? 0)}% |`
      : deal.screeningScore == null
      ? `| ${zh ? "暂缓评级 · 引用覆盖率" : "Rating on hold · Citation coverage"} | ${Math.round(deal.evidenceCoverage ?? 0)}% |`
      : Math.abs(rank - deal.screeningScore) < 0.05
      ? `| ${zh ? "初筛分 / 覆盖率" : "Score / Coverage"} | **${rank.toFixed(1)}** / ${Math.round(deal.evidenceCoverage ?? 0)}% |`
      : `| ${zh ? "排序分 / 原始分 / 覆盖率" : "Rank / Raw / Coverage"} | **${rank.toFixed(1)}** / ${deal.screeningScore?.toFixed(1) ?? "—"} / ${Math.round(deal.evidenceCoverage ?? 0)}% |`,
    ...(!isOfflineHeuristic && deal.scoredCoverage != null ? [
      `| ${zh ? "可评分权重" : "Scored weight"} | ${Math.round(deal.scoredCoverage)}% |`
    ] : []),
    `| ${zh ? "基金匹配 / 规则版本" : "Mandate fit / criteria"} | ${fitLabel(dealFitValue, zh, isOfflineHeuristic)} / ${run ? `${run.rubricStage} v${run.rubricVersion}` : (zh ? "仅抽取与核对" : "Source review only")} |`,
    `| ${zh ? "生成时间" : "Generated"} | ${reviewTime(new Date().toISOString(), zh)} |`,
    "",
    ...(run ? [coverageHelp(zh),""] : []),
    ...(memoFacts(data,zh).length ? [
      zh ? "## 财务披露 · 待核实" : "## Financial disclosures · unverified",
      ...memoFacts(data,zh).map(row=>"- "+row), "",
    ] : []),
    ...(ddWorkflow
      ? [
          `## ${zh ? "实时尽调进度与风险登记册" : "Due diligence and open risks"}`,
          ...(zh ? [`- **风险闸门**：${gateText}`] : []),
          `- **${zh ? "资料清单 (DRL)" : "Document requests"}**${sep}${requestSummary(ddWorkflow, zh)}`,
          ...ddWorkflow.risks.filter((risk) => risk.excludedFromGate).map((risk) =>
            `- **${zh ? "历史误报已排除" : "Historical false positive excluded"}** · ${riskLabel(risk, zh, diagnostics)} · ${risk.reviewHistory?.find((review) => review.action === "exclude")?.reviewer ?? "—"}`),
          ...(ddWorkflow.unregisteredConflicts ?? []).map((c) => `- **[${zh ? "严重风险 · 未登记冲突" : "CRITICAL · unregistered conflict"}]** ${metricLabel(c.metricKey, zh)}${conflictPeriod(c.periodLabel, zh)}`),
          ...(openRisks.length
            ? openRisks.map((r) => `- **[${r.residualRating === "critical" ? (zh ? "严重风险" : "CRITICAL") : (zh ? "重大风险" : "SIGNIFICANT")}]** ${riskLabel(r, zh, diagnostics)}${zh ? "（" : " ("}${riskReview(r, ddWorkflow, zh)}${zh ? "）" : ")"}`)
            : [(ddWorkflow.unregisteredConflicts ?? []).length
              ? `- ${zh ? "风险登记册里尚无已登记的严重/重大风险；上面的冲突还没导入登记册，但已计入闸门。" : "These discrepancies block investment committee review even before they enter the risk register."}`
              : `- ${zh ? "风险登记册中暂无未缓释的严重/重大风险。" : "No critical or significant risks are currently recorded."}`]),
          "",
          `### ${zh ? "判断依据：什么改变了我们的判断？" : "Evidence and analyst review"}`,
          ...((ddWorkflow.judgment ?? []).length
            ? (ddWorkflow.judgment ?? []).flatMap((subject) => [
                `- **${subjectTitle(subject, zh)}**${subject.open ? "" : (zh ? "（冲突已关闭）" : " (conflict closed)")}`,
                ...sourceLines(subject, zh).map((line) => `  - ${zh ? "原始说法" : "Source"}${sep}${line}`),
                `  - ${zh ? "人工结论" : "Analyst"}${sep}${reviewRecord(subject, zh)}`,
              ])
            : [`- ${zh ? "当前未登记待解决的数字冲突。" : "No open discrepancies recorded."}`]),
          "",
        ]
      : []),
    ...(isOfflineHeuristic ? [] : [
    `## ${zh ? "初筛亮点 · 评分为分析判断" : "Strengths · screening judgments"}`,
    ...(strengths.length
      ? strengths.map((s) => `- **${criterionLabel(s.label, zh)} (${s.rawScore}/4${s.verified ? "" : zh ? "，未核实" : ", unverified"})**${sep}${excerptMarkdown(s.rationale)} ${citeText(s.evidenceIds)}`)
      : [`- ${zh ? "暂无可引用的 ≥3 分项。" : "No directly sourced strengths to show."}`]),
    "",
    ]),
    `## ${zh ? "风险警示与数据冲突" : "Discrepancies and other risks"}`,
    ...(data.conflicts.length
      ? data.conflicts.map(
          (c) =>
            `- **[${zh ? "数据冲突" : "CONFLICT"}] ${metricLabel(c.metricKey, zh)}${conflictPeriod(c.periodLabel, zh)}**${sep}${conflictSummary(c, zh, true)}${verifiedNote(ddWorkflow, c.id) ? ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}` : ""}`
        )
      : []),
    ...(deal.redFlags.length ? deal.redFlags.slice(0, 5).map((f) => `- **[${zh ? "红旗" : "RED FLAG"}]** ${excerptMarkdown(f)}`) : []),
    ...(!isOfflineHeuristic && concerns.length ? concerns.map((c) => `- **${criterionLabel(c.label, zh)} (${c.rawScore}/4)**${sep}${excerptMarkdown(c.rationale)} ${citeText(c.evidenceIds)}`) : []),
    ...(!data.conflicts.length && !deal.redFlags.length && !concerns.length ? [`- ${zh ? "本节暂无可引用的风险提示，请继续核查原文。" : "No directly sourced alerts to show here. Check the original documents."}`] : []),
    "",
    `## ${filingOnly ? (zh ? "分析范围" : "Scope") : zh ? "估值体检与要价反推" : "Valuation basis"}`,
    ...(filingOnly ? ["- " + scopeNote(zh)] : valuation
      ? [
          `- ${groundedTransaction(valuation, zh)}`,
          ...(["askingPreMoney", "roundRaiseAmount", "investmentAmount"] as const).flatMap((field, index) => {
            if (!valuation.transactionSources?.[field] || valuation.transactionSources[field].kind === "assumption") return [];
            const source = valuation.transactionSources?.[field];
            const names = zh ? ["投前估值", "整轮募资", "本基金拟投"] : ["Pre-money", "Total raise", "Fund cheque"];
            return `  - ${names[index]} · ${sourceLabel(source, zh)}${source?.citation ? ` · ${source.citation}` : ""}`;
          }),
          `  - ${arrLine(valuation, zh, { publicFiling: hasPublicFiling })}`,
          ...(trialReasons(valuation, zh).length && valuationGrounding(valuation, zh).range ? [`- **${zh ? "仅试算，不判断贵贱" : "Trial only"}**${sep}${trialReasons(valuation, zh).join(zh ? "；" : " · ")}`] : []),
          `- **${groundedRange(valuation, zh)}**`,
          ...valuation.footballField
            .filter((b) => b.enabled && valuationGrounding(valuation, zh).range)
            .map((b) => `  - ${b.label}: ${valuation.currency} ${b.low}M – ${b.high}M (Mid ${b.mid}M) — ${cleanSpacing(b.note)}`),
        ]
      : [`- ${zh ? "本次未取得估值快照。" : "Valuation snapshot unavailable."}`]),
    "",
    ...(approvedModel ? [`> **${approvedModel}**`, ""] : []),
    ...memoSections(ddWorkflow, draft, decision, zh).flatMap(section => [
      "## " + section.heading, ...section.lines.map(line => "- " + line.replace(/[\r\n]+/g, " ").replace(/</g, "&lt;")), "",
    ]),
    ...(filingOnly && !diagnostics?.termSheetFlags.length && !diagnostics?.sanityChecks.length ? [] : [
    `## ${zh ? "交易条款排雷与现金谷底" : "Cash runway and investment terms"}`,
    ...(diagnostics
      ? [
          `- **${zh ? "现金谷底校验" : "Cash runway"}**${sep}${cleanSpacing(zh ? diagnostics.cashValley.summaryZh : diagnostics.cashValley.summaryEn)}`,
          ...(diagnostics.termSheetFlags.length
            ? diagnostics.termSheetFlags.map((f) => `- **[${zh ? ({ critical: "高风险", warning: "提醒", info: "提示" })[f.severity] : f.severity.toUpperCase()} · ${zh ? "交易条款" : "Term Sheet"}]** ${zh ? f.titleZh : f.titleEn}: ${cleanSpacing(zh ? f.explanationZh : f.explanationEn)} [${f.evidence.materialTitle} · ${f.evidence.locationValue}]`)
            : [`- ${zh ? "已扫描的材料未命中相关条款规则，仍需复核协议原文。" : "No term sheet provisions were flagged by the automated checks. Review the underlying agreement before drawing conclusions."}`]),
          ...diagnostics.sanityChecks.map((s) => `- **[${zh ? ({ impossible: "数值超界", implausible: "异常值", improbable: "待核查", reconcile: "待对账" })[s.tier] : s.tier.toUpperCase()}]** ${zh ? s.titleZh : s.titleEn}: ${cleanSpacing(zh ? s.detailZh : s.detailEn)}`),
        ]
      : [`- ${zh ? "暂无诊断数据。" : "No diagnostics available."}`]),
    "",
    ]),
    ...(isOfflineHeuristic ? [] : [
    `## ${zh ? "八维度评分汇总" : "8-Dimension Breakdown"}`,
    `| ${zh ? "维度" : "Dimension"} | ${zh ? "评分项" : "Criterion"} | ${zh ? "权重" : "Weight"} | ${zh ? "评分" : "Score"} | ${zh ? "出处" : "Citations"} |`,
    `|---|---|---:|---:|---|`,
    ...criteria.map(
      (c) =>
        `| ${dimensionLabel(c.dimensionKey, locale)} | ${criterionLabel(c.label, zh)} | ${c.weightBps != null ? `${(c.weightBps / 100).toFixed(1)}%` : "—"} | ${c.rawScore === null ? (zh ? "未评（缺证据）" : "Unknown") : `${c.rawScore}/4`} | ${citeText(c.evidenceIds) || "—"} |`
    ),
    "",
    ]),
    `---`,
    `*${zh ? "本简报按项目材料整理。最终投资决策由合伙人做出。" : "Prepared with ProofDeck for internal review. The investment team must verify the source documents."}*`,
  ];
  return lines.join("\n");
}

export function IcMemoModal(props: IcMemoModalProps) {
  return <MemoForRun key={props.data.deal.id + "/" + (props.run?.id ?? "unscored")} {...props} />;
}

function MemoForRun({ locale, data: initial, run: selected, onClose }: IcMemoModalProps) {
  const zh = locale === "zh";
  const [copied, setCopied] = useState(false);
  const [rawView, setRawView] = useState(false);
  const [snapshot, setSnapshot] = useState<MemoSnapshot | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [copyFailed, setCopyFailed] = useState(false);
  const [includeModel, setIncludeModel] = useState(false);
  const checking = useRef<MemoSnapshot | null>(null);
  const [checkingSources, setCheckingSources] = useState(false);

  useEffect(() => {
    let active = true;
    setSnapshot(null);
    setLoadFailed(false);
    setIncludeModel(false);
    void loadMemoSnapshot(initial.deal.id).then(value => {
      if (active) setSnapshot(value);
    }).catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; checking.current = null; };
  }, [initial.deal.id, selected?.id, retry]);

  const workspace = snapshot?.workspace ?? initial;
  const followup = snapshot?.followup ?? "";
  const valuationSnapshot = snapshot?.valuation.output;
  const decision = snapshot?.decision;
  const failedCount = snapshot?.materials.filter(m => m.processingStatus === "failed").length ?? 0;
  const modelSnapshot = snapshot?.waterfall && valuationSnapshot && consistentBaseline(snapshot.waterfall, valuationSnapshot)
    ? { waterfall: snapshot.waterfall, valuation: valuationSnapshot } : null;
  const modelUnavailable = !!snapshot && !modelSnapshot;
  const view = useMemo(() => memoEvidence({
    data: workspace, run: selected, valuation: valuationSnapshot, diagnostics: snapshot?.diagnostics,
    ddWorkflow: snapshot?.workflow, draft: snapshot?.draft, decision, materialWarning: failedCount ? (zh
      ? "有 " + failedCount + " 份材料解析失败，核对结果不完整。请补交可读取的版本。"
      : "Unreadable files: " + failedCount + ". Review is incomplete. Request readable copies.") : "",
  }, zh), [workspace, selected, valuationSnapshot, snapshot, decision, failedCount, zh]);
  const { data, run, ddWorkflow, diagnostics, draft, valuation: currentValuation, materialWarning, references, hold } = view;
  const isOfflineHeuristic = !run || isOfflineScreen(run.model);

  const modelText = currentValuation && modelSnapshot && eligibleForMemo(modelSnapshot.waterfall, modelSnapshot.valuation) ? [
    waterfallTermsLabel(modelSnapshot.waterfall.input.termsStatus, zh),
    describeDilution(modelSnapshot.waterfall, zh),
    zh
      ? `按估值基准测算，达到 ${modelSnapshot.valuation.reverseAsk.targetMoic}x MOIC 需要退出股权价值 ${modelSnapshot.valuation.currency} ${modelSnapshot.valuation.reverseAsk.requiredExitValue}M`
      : `Baseline exit equity value required for ${modelSnapshot.valuation.reverseAsk.targetMoic}x MOIC: ${modelSnapshot.valuation.currency} ${modelSnapshot.valuation.reverseAsk.requiredExitValue}M`,
  ].join(" · ") : null;
  const approvedModel = includeModel ? modelText : null;
  const excludedCount = ddWorkflow?.risks.filter((risk) => risk.excludedFromGate).length ?? 0;

  const sections = useMemo(() => memoSections(ddWorkflow, draft, decision, zh), [ddWorkflow, draft, decision, zh]);
  const baseMarkdown = useMemo(() => renderMarkdownMemo(locale, view, approvedModel), [locale, view, approvedModel]);
  const draftLabel = zh?"给创始人的补件追问 · 未发送":"Draft request to the founder · unsent";
  const quoted = followup.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\r?\n/g,"\n> ");
  const markdown = followup ? baseMarkdown.replace(/\n/,()=>"\n\n## "+draftLabel+"\n\n> "+quoted+"\n\n") : baseMarkdown;
  const rank = computeRankingScore(data.deal);
  const citations = data.evidence.filter(e=>!e.disabledAt && !e.publicLead).length;
  const disclosures = memoFacts(data,zh);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const [copiedBrief, setCopiedBrief] = useState(false);

  const partnerBrief = useMemo(() => {
    const deal = data.deal;
    const gate = ddWorkflow?.riskGate;
    const gateStr = !gate
      ? "—"
      : gate.gate === "blocked"
        ? zh ? `阻断（${gate.openCritical} 项严重风险）` : reviewStatusText(gate.openCritical, "critical")
        : gate.gate === "conditional"
          ? zh ? `有条件（${gate.openSignificant} 项重大风险）` : reviewStatusText(gate.openSignificant, "significant")
          : zh ? "暂未登记阻断项" : "No blockers on record";
    const sep = zh ? "：" : ": ";
    const issuer = zh ? `【${deal.companyName}】` : deal.companyName + " · ";
    const fatalQuestions = [
      ...data.conflicts.map((c) => zh ? `核实 ${metricLabelZh(c.metricKey)}（${c.periodLabel === "unspecified" ? "未注明期间" : c.periodLabel}）口径冲突` : `Reconcile ${metricLabel(c.metricKey, false)}${conflictPeriod(c.periodLabel, false)}: ${conflictSummary(c, false)}`),
      ...deal.redFlags.slice(0, 3),
      ...(isOfflineHeuristic ? [] : run?.criteria ?? []).filter((c) => c.rawScore !== null && c.rawScore <= 1).map((c) => `${criterionLabel(c.label, zh)} (${c.rawScore}/4)`),
    ].slice(0, 3);
    const valLine = filingWithoutTerms(data, currentValuation) ? scopeNote(zh) : currentValuation
      ? `${groundedTransaction(currentValuation, zh)} · ${groundedRange(currentValuation, zh)}`
      : null;
    return [
      hold ? `${issuer}${zh ? "待复核" : "Review required"}` : isOfflineHeuristic
        ? `${issuer}${zh ? "本地规则提取 · 人工复核" : "Source review only · analyst assessment required"}`
        : `${issuer}${verdictLabel(deal.suggestedResult, zh)} · ${zh ? "排序分" : "Rank"} ${rank.toFixed(1)} · ${zh ? "覆盖率" : "Coverage"} ${Math.round(deal.evidenceCoverage ?? 0)}%`,
      materialWarning,
      `- ${zh ? "风险闸门" : "IC status"}${sep}${gateStr}`,
      valLine ? `- ${zh ? "估值快照" : "Valuation"}${sep}${valLine}` : null,
      ...(ddWorkflow?.judgment ?? []).filter(s => s.open && s.latest).map(s => "- " + subjectTitle(s, zh) + " · " + reviewRecord(s, zh)),
      ...sections.map(s => "- " + s.heading + " · " + s.lines.slice(0, 3).join(" / ") + (s.lines.length > 3 ? zh ? "（详见简报）" : " (see memo)" : "")),
      fatalQuestions.length
        ? `- ${zh ? "核心追问" : "Key questions"}${sep}\n${fatalQuestions.map((q, i) => `  ${i + 1}. ${q}`).join("\n")}`
        : null,
    ].filter(Boolean).join("\n");
  }, [data, ddWorkflow, run, currentValuation, rank, zh, isOfflineHeuristic, sections, materialWarning, hold]);

  const copyText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyFailed(false);
      return true;
    } catch {
      setCopyFailed(true);
      return false;
    }
  };
  // The drawer may stay open while another tab replaces a file or withdraws
  // a citation. Never silently export a different draft than the one previewed.
  const checkSources = async () => {
    if (!snapshot || checking.current) return false;
    checking.current = snapshot;
    setCheckingSources(true);
    try {
      const live = await loadMemoSnapshot(workspace.deal.id);
      if (checking.current !== snapshot) return false;
      if (sameMemoSnapshot(snapshot, live)) return true;
    } catch {
      if (checking.current !== snapshot) return false;
    } finally {
      checking.current = null;
      setCheckingSources(false);
    }
    setSnapshot(null);
    setIncludeModel(false);
    setLoadFailed(true);
    return false;
  };
  const copyPartnerBrief = async () => {
    if (!await checkSources()) return;
    if (!await copyText(partnerBrief+(followup?"\n\n"+draftLabel+"\n"+followup:""))) return;
    setCopiedBrief(true);
    setTimeout(() => setCopiedBrief(false), 1800);
  };

  const copyMd = async () => {
    if (!await checkSources()) return;
    if (!await copyText(markdown)) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const downloadMd = async () => {
    if (!await checkSources()) return;
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${data.deal.companyName.replace(/[^\w\u4e00-\u9fff-]+/g, "_")}_IC_Memo.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const printPdf = async () => {
    const win = window.open("", "_blank", "width=920,height=780");
    if (!win) return;
    if (!await checkSources()) { win.close(); return; }
    const escRow = (text: string) => String(text ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
    const runCriteria = run?.criteria ?? [];
    const rowHtml = (c: WorkspaceRun["criteria"][number]) => {
        const why = [c.rationale, references(c.evidenceIds)].filter(Boolean).join(" ");
        return `<tr><td class="dim">${escRow(dimensionLabel(c.dimensionKey, locale))}</td><td><strong>${escRow(criterionLabel(c.label, zh))}</strong>${why ? `<div class="why">${escRow(why)}</div>` : ""}</td><td class="num">${c.weightBps != null ? `${(c.weightBps / 100).toFixed(1)}%` : "—"}</td><td class="num score">${c.rawScore === null ? (zh ? "未知" : "n/a") : `${c.rawScore}/4`}</td></tr>`;
    };
    const half = Math.ceil(runCriteria.length / 2);
    const scoreHead = `<thead><tr><th>${zh ? "维度" : "Dimension"}</th><th>${zh ? "评分项" : "Criterion"}</th><th class="num">${zh ? "权重" : "Weight"}</th><th class="num">${zh ? "评分" : "Score"}</th></tr></thead>`;
    const rows = runCriteria.slice(0, half).map(rowHtml).join("");
    const rowsRight = runCriteria.slice(half).map(rowHtml).join("");
    const gateHtml = ddWorkflow
      ? `<div style="margin:12px 0;padding:10px 14px;border-radius:6px;background:${ddWorkflow.riskGate.gate === "blocked" ? "#FBEAEA" : "#f6f7f9"};border:1px solid ${ddWorkflow.riskGate.gate === "blocked" ? "#F1C9C8" : "#E2E6EC"}">
           <strong>${zh ? "实时尽调与风险闸门" : "IC status"}:</strong>
           ${ddWorkflow.riskGate.gate === "blocked" ? (zh ? `阻断（${ddWorkflow.riskGate.openCritical} 项严重风险未缓释）` : "Blocked") : ddWorkflow.riskGate.gate === "conditional" ? (zh ? "有条件" : "Conditional") : (zh ? "暂未登记阻断项" : "No blockers on record")}
           · ${zh ? "DRL" : "Documents"}: ${escRow(requestSummary(ddWorkflow, zh))} · ${zh ? "上会完整性" : "IC readiness"} ${ddWorkflow.icReadiness.completeCount}/9
         </div>`
      : "";
    const esc = (text: string) => text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
    const gateInfo = gateSummary(ddWorkflow, zh);
    const printBasisHtml = ddWorkflow ? `
      ${gateInfo.blockers.length || openRisks.length ? `<h2>${zh ? "待处理风险" : "Open risks"}</h2><ul>${[
        ...openRisks.map(r => riskLabel(r, zh, diagnostics) + " · " + riskReview(r, ddWorkflow, zh)),
        ...gateInfo.blockers.filter(b => b.startsWith(zh ? "未登记冲突" : "Unregistered")),
      ].map(b => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
      <h2>${zh ? "判断依据：什么改变了我们的判断？" : "Evidence and analyst review"}</h2>
      ${(ddWorkflow.judgment ?? []).length ? (ddWorkflow.judgment ?? []).map((subject) => `
        <div style="margin:0 0 10px"><strong>${esc(subjectTitle(subject, zh))}${subject.open ? "" : zh ? "（冲突已关闭）" : " (conflict closed)"}</strong>
        <ul style="margin:4px 0">${sourceLines(subject, zh, 160).map((line) => `<li>${zh ? "原始说法：" : "Source: "}${esc(line)}</li>`).join("")}
        <li><strong>${zh ? "人工结论：" : "Analyst: "}</strong>${esc(reviewRecord(subject, zh))}</li></ul></div>`).join("") : `<p>${zh ? "当前未登记待解决的数字冲突。" : "No open discrepancies recorded."}</p>`}` : "";
    const verdictColor = isOfflineHeuristic ? "#94590B" : data.deal.suggestedResult === "proceed" ? "#1A6A4E" : data.deal.suggestedResult === "reject" ? "#9E2B28" : "#94590B";
    const verdictBg = isOfflineHeuristic ? "#FBF1E1" : data.deal.suggestedResult === "proceed" ? "#dcfce7" : data.deal.suggestedResult === "reject" ? "#F1C9C8" : "#FBF1E1";
    const topStrengthsHtml = strengths.length
      ? `<ul>${strengths.map((s) => `<li><strong>${esc(criterionLabel(s.label, zh))} (${s.rawScore}/4${s.verified ? "" : zh ? "，未核实" : ", unverified"})</strong>${zh ? "：" : ": "}${esc(s.rationale + " " + references(s.evidenceIds))}</li>`).join("")}</ul>`
      : `<p class="muted">${zh ? "暂无可引用的 ≥3 分项。" : "No directly sourced strengths to show."}</p>`;
    const riskItemsHtml = [
      ...data.conflicts.map((c) => `<li><strong>[${zh ? "冲突" : "CONFLICT"}] ${esc(metricLabel(c.metricKey, zh))}</strong>${esc(conflictPeriod(c.periodLabel,zh))}${zh ? "：" : ": "}${esc(conflictSummary(c, zh))}</li>`),
      ...data.deal.redFlags.slice(0, 4).map((f) => `<li><strong>[${zh ? "红旗" : "FLAG"}]</strong> ${esc(f)}</li>`),
    ];
    const topRisksHtml = riskItemsHtml.length ? `<ul>${riskItemsHtml.join("")}</ul>` : `<p class="muted">${zh ? "本节暂无可引用的风险提示，请继续核查原文。" : "No directly sourced alerts to show here. Check the original documents."}</p>`;
    const valHtml = filingOnly ? `<div class="card">${scopeNote(zh)}</div>` : currentValuation
      ? `<div class="card">
           <div class="card-title">${zh ? "估值体检与交易结构" : "Valuation & Transaction Basis"}</div>
           <div style="font-weight:600;margin-bottom:4px">${esc(groundedTransaction(currentValuation, zh))}</div>
           <div class="muted">${esc(arrLine(currentValuation, zh, { publicFiling: hasPublicFilingModal }))}</div>
           <div style="margin-top:4px"><strong>${esc(groundedRange(currentValuation, zh))}</strong></div>
           ${approvedModel ? `<div style="margin-top:6px;padding:6px 10px;border-left:3px solid #94590B;background:#FBF1E1;font-size:11.5px;font-weight:600">${esc(approvedModel)}</div>` : ""}
         </div>`
      : "";
    const stageDisplay = data.deal.stage === "Unknown" || !data.deal.stage ? (zh ? "待确认" : "Unconfirmed") : stageLabel(data.deal.stage, zh);
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(data.deal.companyName)} — ${zh ? "投委会初筛简报" : "IC Memo"}</title>
      <style>
        @page{size:A4;margin:11mm 13mm}
        *{-webkit-print-color-adjust:exact;print-color-adjust:exact;box-sizing:border-box}
        body{font-family:"Segoe UI","Microsoft YaHei UI","PingFang SC",-apple-system,sans-serif;color:#0F172A;padding:24px 28px;max-width:820px;margin:0 auto;line-height:1.48;font-size:11.5px;overflow-wrap:anywhere;border-top:5px solid #0F2554}
        @media print{body{padding:12px 0 0;max-width:none}}
        .header{padding:0 0 12px;border-bottom:1.5px solid #0F2554;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin-bottom:14px}
        .eyebrow{font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#14306B;margin-bottom:4px}
        .header h1{margin:0;font-size:21px;font-weight:700;letter-spacing:-.02em;color:#0F172A}
        .meta{color:#475569;margin-top:4px;font-size:11px}
        .verdict-pill{padding:5px 13px;border-radius:999px;font-weight:700;font-size:12px;white-space:nowrap;background:${verdictBg};color:${verdictColor}}
        .kpis{display:grid;grid-template-columns:1.25fr 1fr 1fr;gap:10px;margin-bottom:12px}
        .kpi-box{padding:9px 12px;background:#F6F8FB;border:1px solid #E2E8F0;border-radius:7px}
        .kpi-box span{display:block;font-size:10px;font-weight:600;color:#64748B;margin-bottom:3px}
        .kpi-box strong{font-size:13.5px;color:#0F172A;display:block}
        .kpi-box small{font-size:10.5px;color:#475569}
        .two-col{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:10px 0;break-inside:avoid}
        .card{padding:11px 13px;border:1px solid #E2E8F0;border-radius:7px;background:#ffffff;break-inside:avoid;margin-bottom:10px}
        .card-title{font-size:12px;font-weight:700;color:#0F2554;margin-bottom:6px;padding-left:8px;border-left:3px solid #14306B}
        .card ul{margin:0;padding-left:16px}.card li{margin-bottom:4px}
        .muted{color:#475569;font-size:11px}
        h2{font-size:12.5px;font-weight:700;margin:12px 0 6px;padding-left:8px;border-left:3px solid #14306B;color:#0F2554}
        table{width:100%;border-collapse:collapse;font-size:10.5px;font-variant-numeric:tabular-nums}
        th,td{padding:4px 7px;border-bottom:1px solid #E2E8F0;text-align:left;vertical-align:top}
        td.dim{color:#475569;white-space:nowrap;width:58px}td.num{text-align:right;white-space:nowrap;width:48px}td.score{font-weight:600}
        .why{color:#64748B;font-size:9.5px;font-weight:400}
        .score-cols{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start}
        th{background:#F8FAFC;color:#475569;font-weight:600;border-top:1px solid #CBD5E1;border-bottom:1px solid #CBD5E1}
        tr,li{break-inside:avoid} h2,h3{break-after:avoid} body{overflow-wrap:anywhere}
        .memo-section{break-inside:avoid}
        .review-lines{padding:0;list-style:none;margin:6px 0}
        .review-lines li{padding:5px 8px;border-bottom:1px solid #e3e8eb;line-height:1.6;font-variant-numeric:tabular-nums}
        .review-lines li:first-child{background:#f1f5f8;font-weight:600}
        .footer{margin-top:14px;padding-top:8px;border-top:1px solid #E2E8F0;display:flex;justify-content:space-between;font-size:10px;color:#64748B}
      </style></head><body>
      <div class="header">
        <div>
          <div class="eyebrow">${zh ? "ProofDeck · 投委会初筛简报（A4）" : "PROOFDECK · INVESTMENT COMMITTEE BRIEF"}</div>
          <h1>${esc(data.deal.companyName)}</h1>
          <div class="meta">${esc([stageDisplay, data.deal.sector, data.deal.geography ? geoLabel(data.deal.geography, zh) : null].filter(Boolean).join(" · "))}</div>
        </div>
        <div class="verdict-pill">${esc(isOfflineHeuristic ? (zh ? "人工复核" : "Review required") : verdictLabel(data.deal.suggestedResult, zh))}</div>
      </div>
      ${followup ? '<h2>'+esc(draftLabel)+'</h2><blockquote style="white-space:pre-wrap">'+esc(followup)+'</blockquote>' : ""}
      ${materialWarning ? "<p><strong>" + esc(materialWarning) + "</strong></p>" : ""}
      <div class="kpis">
        <div class="kpi-box">
          <span>${zh ? "初筛处理方式" : "Screening review"}</span>
          <strong>${esc(isOfflineHeuristic ? (zh ? "人工复核" : "Review required") : verdictLabel(data.deal.suggestedResult, zh))}</strong>
          <small>${zh ? `基金匹配：${fitLabel(data.deal.fundFit, zh, isOfflineHeuristic)}` : `Fund fit: ${fitLabel(data.deal.fundFit, zh, isOfflineHeuristic)}`}</small>
        </div>
        <div class="kpi-box">
          <span>${zh ? "材料事实与覆盖" : "Evidence & Coverage"}</span>
          <strong>${!run || hold ? (zh?"有效原文片段 ":"Active excerpts ")+citations : zh ? `引用覆盖 ${Math.round(data.deal.evidenceCoverage ?? 0)}%` : `${Math.round(data.deal.evidenceCoverage ?? 0)}% cited`}</strong>
          <small>${zh ? `开放冲突 ${data.conflicts.length} 项 · 红旗 ${data.deal.redFlags.length} 项` : `${data.conflicts.length} conflicts · ${data.deal.redFlags.length} flags`}</small>
        </div>
        <div class="kpi-box">
          <span>${zh ? "估值与条款状态" : "Valuation Status"}</span>
          <strong>${esc(filingOnly ? (zh ? "仅核对披露" : "Disclosure review") : currentValuation ? groundedTransaction(currentValuation, zh).split(" · ")[0]! : (zh ? "未配置" : "Not set"))}</strong>
          <small>${esc(filingOnly ? "—" : currentValuation ? groundedRange(currentValuation, zh).split(zh ? "：" : ". ")[0]! : "—")}</small>
        </div>
      </div>
      ${isOfflineHeuristic ? `<div style="margin:0 0 10px;padding:8px 12px;border-radius:6px;background:#FFFDF5;border:1px solid #FDE68A;color:#78350F;font-size:11px"><strong>${zh ? "离线抽数模式：" : "Source review. "}</strong>${zh ? "已提取原文出处与数据差异，商业判断由团队复核。" : "Evidence and discrepancies extracted by rules. Analyst review required."}</div>` : ""}
      ${gateHtml}
      <div class="muted">${run ? coverageHelp(zh) : ""}</div>
      ${disclosures.length ? '<div class="card">'+(zh?"财务披露 · 待核实":"Financial disclosures · unverified")+disclosures.map(row=>'<div>'+esc(row)+'</div>').join("")+'</div>' : ""}
      <div class="two-col" ${isOfflineHeuristic ? 'style="grid-template-columns:1fr"' : ""}>
        ${isOfflineHeuristic ? "" : `<div class="card"><div class="card-title">${zh ? "初筛亮点 · 评分为分析判断" : "Strengths · screening judgments"}</div>${topStrengthsHtml}</div>`}
        <div class="card"><div class="card-title" style="color:#B42318;border-left-color:#B42318">${zh ? "数据冲突与红旗警示" : "Discrepancies and other risks"}</div>${topRisksHtml}</div>
      </div>
      ${valHtml}
      ${printBasisHtml}
      ${sections.map(s => `<section class="memo-section"><h2>${esc(s.heading)}</h2><ul class="review-lines">${s.lines.map(line => `<li>${esc(line)}</li>`).join("")}</ul></section>`).join("")}
      ${excludedCount ? `<p class="muted">${zh ? "已排除的历史误报" : "Historical false positives excluded"} · ${excludedCount}</p>` : ""}
      ${isOfflineHeuristic ? "" : `<h2>${zh ? "八维度评分明细" : "8-Dimension Breakdown"}</h2>
      <div class="score-cols"><table>${scoreHead}<tbody>${rows}</tbody></table><table>${scoreHead}<tbody>${rowsRight}</tbody></table></div>`}
      <div class="footer"><span>${zh ? "ProofDeck 投资核查工作台 · 内部投委会议使用 · 情景假设须独立复核" : "INTERNAL REVIEW · VERIFY ALL SCENARIO ASSUMPTIONS"}</span><span>${reviewTime(new Date().toISOString(), zh)}</span></div>
      </body></html>`);
    win.document.close();
    win.focus();win.print();
  };

  const filingOnly = filingWithoutTerms(data, currentValuation);
  const hasPublicFilingModal = data.evidence.some((e) => !e.disabledAt && !e.publicLead && isPublicFilingTitle(e.materialTitle));
  const modalFitValue = outsideEarlyTemplate(data.deal) && data.deal.fundFit === "unknown" ? "out_of_scope" : data.deal.fundFit;
  const openRisks = (ddWorkflow?.risks ?? []).filter((r) => !r.excludedFromGate && (r.residualRating === "critical" || r.residualRating === "significant"));
  const strengths = (run?.criteria ?? []).filter((c) => (c.rawScore ?? 0) >= 3).sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0)).slice(0, 4);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: 780, maxHeight: "88vh", display: "flex", flexDirection: "column" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{zh ? "投委会简报草稿" : "Draft investment committee memo"}</h2>
            <div className="company-sub">{data.deal.companyName} · {run ? `${run.rubricStage} v${run.rubricVersion}` : (zh ? "事实抽取与核对简报" : "Evidence & fact-check brief")}</div>
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: "4px 10px" }} onClick={() => setRawView((v) => !v)}>
              {rawView ? <><Eye size={13} /> {zh ? "排版预览" : "Formatted"}</> : <><Code2 size={13} /> Markdown</>}
            </button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        {copyFailed && <p role="alert">{zh ? "未能复制。请下载文件或在 Markdown 视图中手动复制。" : "Copy failed. Download or copy from the Markdown view."}</p>}
        {!ddWorkflow ? (
          <div role="status" style={{padding:20}}>
            {loadFailed ? <><p>{zh ? "材料、估值、条款或尽调记录有变动，或暂时无法核对。请重试并复核最新简报。" : "Evidence, valuation, terms or diligence changed or could not be checked. Retry and review the latest memo before exporting."}</p>
              <button type="button" className="btn-secondary" onClick={() => setRetry(v => v + 1)}>{zh ? "重试" : "Retry"}</button></>
              : (zh ? "正在核对最新尽调记录和交易条款…" : "Checking diligence and transaction terms…")}
          </div>
        ) : rawView ? (
          <pre className="memo-preview">{markdown}</pre>
        ) : (
          <div style={{ overflowY: "auto", padding: "16px 20px", display: "grid", gap: 14, fontSize: 13 }}>
            {followup && <div className="question-proof"><strong>{draftLabel}</strong><div>{followup}</div></div>}
            {materialWarning && <div role="alert" className="banner-error">{materialWarning}</div>}
            {isOfflineHeuristic ? (
              <div style={{ padding: "9px 12px", borderRadius: 8, border: "1px solid #F0D9AE", background: "#FBF1E1", color: "#7E4D0A", fontSize: 12 }}>
                <strong>{run ? (zh ? "离线覆盖度试筛：" : "Source review. ") : (zh ? "尚未初筛。" : "Not screened. ")}</strong>
                {zh ? "原文和数据差异由规则提取。请按核实记录判断，未运行大模型。" : "Figures were extracted using rules. No AI investment assessment was performed."}
              </div>
            ) : null}
            {/* Summary KPI Strip */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, background: "var(--surface-sunken, #f6f7f9)", padding: 12, borderRadius: 8, border: "1px solid var(--border-rule)" }}>
              <div>
                <div className="company-sub" style={{ fontSize: 11 }}>{isOfflineHeuristic ? (zh ? "核对状态" : "Status") : (zh ? "系统建议" : "Verdict")}</div>
                <strong>{isOfflineHeuristic ? (zh ? "人工复核" : "Review required") : verdictLabel(data.deal.suggestedResult, zh)}</strong>
              </div>
              <div>
                <div className="company-sub" style={{ fontSize: 11 }}>{!run || hold ? (zh ? "有效原文片段" : "Active excerpts") : isOfflineHeuristic ? (zh ? "引用覆盖率" : "Citation coverage") : zh ? "评分 / 完整度" : "Score / Coverage"}</div>
                <strong className="tabular">{!run || hold ? citations : <>{isOfflineHeuristic ? "" : (data.deal.screeningScore?.toFixed(1) ?? "—") + " / "}{Math.round(data.deal.evidenceCoverage ?? 0)}%</>}</strong>
              </div>
              <div>
                <div className="company-sub" style={{ fontSize: 11 }}>{zh ? "基金匹配" : "Fund Fit"}</div>
                <strong>{fitLabel(modalFitValue, zh, isOfflineHeuristic)}</strong>
              </div>
              <div>
                <div className="company-sub" style={{ fontSize: 11 }}>{zh ? "上会完整性" : "IC readiness"}</div>
                <strong className="tabular">{ddWorkflow ? `${ddWorkflow.icReadiness.completeCount}/9` : "—"}</strong>
              </div>
            </div>

            {run && <div className="muted-copy" style={{ fontSize: 12 }}>{coverageHelp(zh)}</div>}
            {disclosures.length > 0 && <section><h4>{zh ? "财务披露 · 待核实" : "Financial disclosures · unverified"}</h4>
              {disclosures.map(row=><div key={row}>{row}</div>)}</section>}
            {/* IC status Strip */}
            {ddWorkflow ? (
              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: 8,
                  border: `1px solid ${ddWorkflow.riskGate.gate === "blocked" ? "#F1C9C8" : ddWorkflow.riskGate.gate === "conditional" ? "#F0D9AE" : "#bbf7d0"}`,
                  background: ddWorkflow.riskGate.gate === "blocked" ? "#FBEAEA" : ddWorkflow.riskGate.gate === "conditional" ? "#FBF1E1" : "#f0fdf4",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <strong>
                    {zh ? "实时风险闸门：" : "IC status: "}
                    {ddWorkflow.riskGate.gate === "blocked"
                      ? zh ? `阻断（${ddWorkflow.riskGate.openCritical} 项未缓释严重风险）` : reviewStatusText(ddWorkflow.riskGate.openCritical, "critical")
                      : ddWorkflow.riskGate.gate === "conditional"
                        ? zh ? `有条件（${ddWorkflow.riskGate.openSignificant} 项未缓释重大风险）` : reviewStatusText(ddWorkflow.riskGate.openSignificant, "significant")
                        : zh ? "暂未登记阻断项" : "No blockers on record"}
                  </strong>
                  <span className="company-sub" style={{ fontSize: 12 }}>
                    {zh ? "资料请求清单：" : "DRL: "}{requestSummary(ddWorkflow, zh)}
                  </span>
                </div>
                {excludedCount > 0 && <p>{zh ? `已排除 ${excludedCount} 项历史误报，可在尽调登记册查看复核记录。` : `${excludedCount} historical false positives excluded. Reviews are in the risk register.`}</p>}
            {openRisks.length > 0 ? (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12 }}>
                    {openRisks.map((r) => (
                      <li key={r.id}><strong>{riskLabel(r, zh, diagnostics)}</strong>{zh ? "（" : " ("}{riskReview(r, ddWorkflow, zh)}{zh ? "）" : ")"}</li>
                    ))}
                  </ul>
                ) : null}
                {(ddWorkflow.unregisteredConflicts ?? []).length > 0 ? (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12 }}>
                    {gateSummary(ddWorkflow, zh).blockers.filter((b) => b.startsWith(zh ? "未登记冲突" : "Unregistered")).map((b) => <li key={b}><strong>{b}</strong></li>)}
                  </ul>
                ) : null}
                <div style={{ marginTop: 10, fontSize: 12 }}>
                  <strong>{zh ? "判断依据：什么改变了我们的判断？" : "Evidence and analyst review"}</strong>
                  {(ddWorkflow.judgment ?? []).length ? (ddWorkflow.judgment ?? []).map((subject) => (
                    <div key={subject.key} style={{ marginTop: 4 }}>
                      <div><b>{subjectTitle(subject, zh)}{subject.open ? "" : zh ? "（冲突已关闭）" : " (conflict closed)"}</b></div>
                      <ul style={{ margin: "2px 0", paddingLeft: 18 }}>
                        {sourceLines(subject, zh, 90).map((line) => <li key={line}>{line}</li>)}
                        <li><b>{zh ? "人工结论：" : "Analyst: "}</b>{reviewRecord(subject, zh)}</li>
                      </ul>
                    </div>
                  )) : <div>{zh ? "当前未登记待解决的数字冲突。" : "No open discrepancies recorded."}</div>}
                </div>
              </div>
            ) : null}

            {/* Discrepancies and other risks */}
            {data.conflicts.length > 0 || data.deal.redFlags.length > 0 ? (
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 13.5, color: "var(--reject-fg)" }}>
                  {zh ? "数据冲突与红旗警示" : "Discrepancies and other risks"}
                </h3>
                <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                  {data.conflicts.map((c) => (
                    <li key={c.id}>
                      <strong>{metricLabel(c.metricKey,zh)}</strong>{conflictPeriod(c.periodLabel,zh)}{zh ? "：" : ": "}
                      {conflictSummary(c, zh)}
                      {verifiedNote(ddWorkflow, c.id) ? <b>{zh ? ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}` : ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}`}</b> : null}
                    </li>
                  ))}
                  {data.deal.redFlags.slice(0, 5).map((f) => <li key={f}>{f}</li>)}
                </ul>
              </div>
            ) : null}

            {/* Strengths */}
            {!isOfflineHeuristic && strengths.length > 0 ? (
            <div>
              <h3 style={{ margin: "0 0 6px", fontSize: 13.5 }}>{zh ? "初筛亮点 · 评分为分析判断" : "Strengths · screening judgments"}</h3>
              <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                {strengths.map((s) => (
                  <li key={s.criterionKey}>
                    <strong>{criterionLabel(s.label, zh)} ({s.rawScore}/4{s.verified ? "" : zh ? "，未核实" : ", unverified"})</strong>{zh ? "：" : ": "}{s.rationale} {references(s.evidenceIds)}
                  </li>
                ))}
              </ul>
            </div>
            ) : null}

            {/* Valuation */}
            {filingOnly ? <p>{scopeNote(zh)}</p> : currentValuation ? (
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 13.5 }}>{zh ? "估值体检与要价反推" : "Valuation basis"}</h3>
                <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                  <li><strong>{groundedTransaction(currentValuation, zh)}</strong></li>
                  <li>{arrLine(currentValuation, zh, { publicFiling: hasPublicFilingModal })}</li>
                  {trialReasons(currentValuation, zh).length && valuationGrounding(currentValuation, zh).range ? <li><strong>{zh ? "仅试算，不判断贵贱：" : "Trial only: "}</strong>{trialReasons(currentValuation, zh).join(zh ? "；" : " · ")}</li> : null}
                  <li>
                    {groundedRange(currentValuation, zh)}
                  </li>
                  {approvedModel && <li><strong>{approvedModel}</strong></li>}
                </ul>
              </div>
            ) : null}
            {sections.map(section => (
              <section key={section.heading} style={{ marginTop: 12 }}>
                <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>{section.heading}</h3>
                {section.lines.map((line, i) => <div key={i} style={{ padding: "6px 9px", background: i === 0 ? "var(--bg-subtle)" : undefined,
                  borderBottom: "1px solid var(--border)", overflowWrap: "anywhere", fontSize: 12.5, lineHeight: 1.65 }}>{line}</div>)}
              </section>
            ))}
          </div>
        )}

        <div style={{ padding: "10px 16px", borderTop: "1px solid var(--border)", background: "var(--bg-subtle, #f8fafc)" }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-muted)", marginBottom: 4 }}>
            {zh ? "稀释与退出推演（可选纳入）" : "Dilution & Exit Scenario (Optional)"}
          </div>
          {modelSnapshot && !modelText ? (
            <span role="status" className="muted-copy" style={{ fontSize: 12 }}>
              {zh
                ? "需确认投前报价、整轮金额及拟投金额，并保存已核验的条款后，才能纳入推演。"
                : "Confirm the ask, total raise and cheque, then save verified terms before including this scenario."}
            </span>
          ) : modelText ? (
            <label style={{ display: "flex", alignItems: "start", gap: 8 }}>
              <input type="checkbox" disabled={checkingSources} checked={includeModel} onChange={(e) => setIncludeModel(e.target.checked)} />
              <span>
                <strong>{zh ? "我已复核，纳入本份 IC 简报" : "I have reviewed these results. Include them in this memo."}</strong>
                <br />{modelText}
              </span>
            </label>
          ) : <span role="status">{modelUnavailable
            ? (zh ? "无法核对最新稀释情景，简报省略相关结果。重新打开后可重试。" : "Could not reconcile the latest dilution scenario. Reopen the memo to retry.")
            : (zh ? "正在核对稀释情景…" : "Checking the dilution scenario…")}</span>}
        </div>
        {checkingSources && <div role="status" className="muted-copy" style={{ padding: "4px 16px" }}>{zh ? "正在核对简报数据…" : "Checking the latest records…"}</div>}
        {ddWorkflow && <div className="modal-foot" aria-busy={checkingSources} style={{ flexWrap: "wrap" }}>
          <button type="button" className="btn-secondary" disabled={checkingSources} onClick={() => void copyPartnerBrief()}>
            {copiedBrief ? <Check size={14} /> : <MessageSquare size={14} />}
            {copiedBrief ? (zh ? "已复制合伙人群简报" : "Copied Brief") : (zh ? "复制合伙人群简报" : "Copy Partner Brief")}
          </button>
          <button type="button" className="btn-secondary" disabled={checkingSources} onClick={() => void copyMd()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? (zh ? "已复制 Markdown" : "Copied") : (zh ? "复制 Markdown" : "Copy Markdown")}
          </button>
          <button type="button" className="btn-secondary" disabled={checkingSources} onClick={downloadMd}>
            <Download size={14} />
            {zh ? "下载 .md 文件" : "Download .md"}
          </button>
          <button type="button" className="btn-primary" disabled={checkingSources} onClick={printPdf}>
            <Printer size={14} />
            {zh ? "导出 IC 简报 PDF（A4）" : "Export IC memo PDF (A4)"}
          </button>
        </div>}
      </div>
    </div>
  );
}

function filingWithoutTerms(data: CompanyWorkspace, valuation?: ValuationOutputDto | null) {
  return !data.originalTransaction?.pre && !data.originalTransaction?.round && (outsideEarlyTemplate(data.deal) || !!data.filingFacts?.length)
    && !!valuation && !valuationGrounding(valuation, true).ask;
}

function scopeNote(zh: boolean) {
  return zh ? "当前仅核对披露数据。缺少可核实的投前报价，不推算本轮交易倍数或入场股比。"
    : "No supported pre-money valuation is available. The memo excludes entry multiples and ownership estimates.";
}

function memoFacts(data: CompanyWorkspace, zh: boolean) {
  const rows = outsideEarlyTemplate(data.deal) ? filingSummary(data, zh) : [];
  for (const key of ["pre", "round"] as const) {
    const val = data.originalTransaction?.[key];
    if (!val || data.conflicts.some(c => c.metricKey === (key === "pre" ? "valuation" : "funding_raised"))) continue;
    const e = data.evidence.find(e => e.id === val.evidenceId && !e.disabledAt && !e.publicLead);
    if (!e) continue;
    const label = key === "pre" ? (zh ? "材料投前报价" : "Reported pre-money") : (zh ? "整轮融资金额" : "Reported round");
    rows.push(label + "  " + val.amount.toLocaleString("en-US") + " " + val.currency + " · " + e.materialTitle + " · " + (e.locationType === "page" ? "p." : "") + e.locationValue);
  }
  return rows;
}
