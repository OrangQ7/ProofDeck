import { Check, ChevronDown, Code2, Copy, Download, Eye, MessageSquare, Printer, X } from "lucide-react";
import "../styles/memo-reader.css";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  computeRankingScore,
  vcApi,
  type CompanyWorkspace,
  type DdWorkflowDto,
  type DealDiagnosticsReportDto,
  type ValuationOutputDto,
  type WaterfallResponseDto,
  type WorkspaceRun,
} from "../api";
import type { Locale } from "../i18n";
import { dimensionLabel } from "./DimensionRadar";
import { arrLine, chequeGrounded, groundedRange, groundedTransaction, sourceLabel, trialReasons, valuationGrounding } from "../transaction-display";
import { gateSummary, riskTitle, noteSummary, settledFigure, sourceLines, subjectTitle, verifiedNote } from "../judgment-display";
import { describeDilution, waterfallTermsLabel } from "../waterfall-scenario";
import { outsideEarlyTemplate } from "../stage-scope";
import { compactNumber, criterionLabel, formatFigure, geoLabel, isPublicFilingTitle, metricLabel, rationaleLabel, stageLabel } from "../text";

interface IcMemoModalProps {
  ddWorkflow: DdWorkflowDto;
  locale: Locale;
  data: CompanyWorkspace;
  run: WorkspaceRun | null;
  valuation?: ValuationOutputDto | null;
  diagnostics?: DealDiagnosticsReportDto | null;
  onClose: () => void;
}

function verdictLabel(verdict: string | null | undefined, zh: boolean, offline = false): string {
  if (offline && verdict==="reject") return zh?"不符合基金条件":"Outside mandate";
  if (offline) return zh?"离线核对 · 未评级":"Local checks · Unrated";
  if (!verdict) return "—";
  const mapZh: Record<string, string> = {
    proceed: "建议推进",
    watch_requires_review: "需人工复核",
    watch: "观察 / 补材料",
    reject: "建议放弃",
    check_only: "仅抽取与核对（不套早期模板）",
  };
  const mapEn: Record<string, string> = {
    proceed: "Proceed",
    watch_requires_review: "Needs Review",
    watch: "Watch / Request Info",
    reject: "Pass / Reject",
    check_only: "Extract & check only",
  };
  return (zh ? mapZh[verdict] : mapEn[verdict]) ?? verdict;
}

function fitLabel(fit: string | null | undefined, zh: boolean): string {
  if (fit === "pass") return zh ? "通过" : "Pass";
  if (fit === "fail") return zh ? "不通过" : "Fail";
  if (fit === "out_of_scope") return zh ? "不套早期模板" : "Outside template";
  return zh ? "待核实" : "Unknown";
}

function cleanSpacing(text: string): string {
  return text.replace(/(\d+(?:\.\d+)?)(USD|CNY|EUR|GBP)(M|K)?\b/g, "$1 $2$3");
}

function metricLabelZh(key: string): string {
  return metricLabel(key, true);
}

function buildMarkdownMemo(
  locale: Locale,
  data: CompanyWorkspace,
  run: WorkspaceRun | null,
  valuation?: ValuationOutputDto | null,
  diagnostics?: DealDiagnosticsReportDto | null,
  ddWorkflow?: DdWorkflowDto | null,
  approvedModel?: string | null,
): string {
  const zh = locale === "zh";
  const deal = data.deal;
  const rank = computeRankingScore(deal);
  const isOfflineHeuristic = Boolean(run?.model?.startsWith("local-"));
  const showScore = !!run && !isOfflineHeuristic && deal.screeningScore != null;
  const criteria = run?.criteria ?? [];
  const scored = criteria.filter((c) => c.rawScore !== null);
  const strengths = [...scored].filter((c) => (c.rawScore ?? 0) >= 3).sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0)).slice(0, 4);
  const concerns = [...scored].filter((c) => (c.rawScore ?? 0) <= 1).sort((a, b) => (a.rawScore ?? 0) - (b.rawScore ?? 0)).slice(0, 4);
  const evMap = new Map(data.evidence.map((e) => [e.id, e]));
  const citeText = (ids: string[]) =>
    [...new Set(ids
      .map((id) => evMap.get(id))
      .filter(Boolean)
      .map((ev) => `[${ev!.materialTitle} · ${zh ? `第 ${ev!.locationValue} 处` : ev!.locationValue}]`))]
      .slice(0, 2)
      .join(" ");

  const gate = ddWorkflow?.riskGate;
  const gateText = !gate
    ? "—"
    : gate.gate === "blocked"
      ? zh ? `阻断（${gate.openCritical} 项未缓释严重风险）` : `Blocked (${gate.openCritical} open critical)`
      : gate.gate === "conditional"
        ? zh ? `有条件（${gate.openSignificant} 项未缓释重大风险）` : `Conditional (${gate.openSignificant} open significant)`
        : zh ? "通过" : "Clear";

  const hasPublicFiling = data.evidence.some((e) => !e.disabledAt && !e.publicLead && isPublicFilingTitle(e.materialTitle));
  const dealFitValue = outsideEarlyTemplate(deal) && deal.fundFit === "unknown" ? "out_of_scope" : deal.fundFit;
  const openRisks = (ddWorkflow?.risks ?? []).filter((r) => !r.excludedFromGate && (r.residualRating === "critical" || r.residualRating === "significant"));

  const lines: string[] = [
    `# ${deal.companyName} — ${zh ? "投委会初筛简报" : "IC Screening Memo"}`,
    "",
    `| ${zh ? "字段" : "Field"} | ${zh ? "内容" : "Value"} |`,
    `|---|---|`,
    `| ${zh ? "阶段 / 赛道 / 地域" : "Stage / Sector / Geo"} | ${[deal.stage ? stageLabel(deal.stage, zh) : null, deal.sector, deal.geography ? geoLabel(deal.geography, zh) : null].filter(Boolean).join(" / ") || "—"} |`,
    `| ${zh ? "系统建议" : "System Verdict"} | **${verdictLabel(deal.suggestedResult, zh, isOfflineHeuristic)}**${deal.suggestionReason && !isOfflineHeuristic && zh ? `（${deal.suggestionReason}）` : ""} |`,
    ...(isOfflineHeuristic ? [zh ? "| 初筛来源 | 本地规则核对证据类型和核实情况，未作投资评级。 |" : "| Screening source | Local evidence checks only. No investment rating. |"] : []),
    `| ${zh ? "风险闸门" : "Live Risk Gate"} | **${gateText}**${ddWorkflow ? ` · ${zh ? "上会完整性" : "IC Readiness"} ${ddWorkflow.icReadiness.completeCount}/9` : ""} |`,
    showScore
      ? (deal.screeningScore != null && Math.abs(rank - deal.screeningScore) < 0.05
        ? `| ${zh ? "初筛分 / 覆盖率" : "Score / Coverage"} | **${rank.toFixed(1)}** / ${Math.round(deal.evidenceCoverage ?? 0)}% |`
        : `| ${zh ? "排序分 / 原始分 / 覆盖率" : "Rank / Raw / Coverage"} | **${rank.toFixed(1)}** / ${deal.screeningScore?.toFixed(1) ?? "—"} / ${Math.round(deal.evidenceCoverage ?? 0)}% |`)
      : `| ${zh ? "证据条目" : "Extracted Evidence"} | ${data.evidence.filter((e) => !e.disabledAt).length} ${zh ? "条原文引用" : "citations"} |`,
    `| ${zh ? "基金匹配 / 规则版本" : "Fund Fit / Rubric"} | ${fitLabel(dealFitValue, zh)} / ${run ? `${run.rubricStage} v${run.rubricVersion}` : (zh ? "仅抽取与核对（不套早期模板）" : "Extract & check only")} |`,
    `| ${zh ? "生成时间" : "Generated"} | ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC |`,
    "",
    ...(ddWorkflow
      ? [
          `## 0. ${zh ? "实时尽调进度与风险登记册" : "Live DD & Risk Register"}`,
          `- **${zh ? "风险闸门" : "Risk Gate"}**：${gateText}`,
          `- **${zh ? "资料清单 (DRL)" : "Data Request List (DRL)"}**：${zh ? `总计 ${ddWorkflow.requests.length} 项（已核实 ${ddWorkflow.requestCounts.verified} · 已收到 ${ddWorkflow.requestCounts.received} · 已发送 ${ddWorkflow.requestCounts.requested} · 未发送 ${ddWorkflow.requestCounts.not_requested}）` : `${ddWorkflow.requests.length} total (verified ${ddWorkflow.requestCounts.verified}, received ${ddWorkflow.requestCounts.received}, sent ${ddWorkflow.requestCounts.requested}, open ${ddWorkflow.requestCounts.not_requested})`}`,
          ...ddWorkflow.risks.filter((risk) => risk.excludedFromGate).map((risk) =>
            `- **${zh ? "历史误报已排除" : "Historical false positive excluded"}** · ${riskTitle(risk, zh)} · ${risk.reviewHistory?.find((review) => review.action === "exclude")?.reviewer ?? "—"}`),
          ...(ddWorkflow.unregisteredConflicts ?? []).map((c) => `- **[${zh ? "严重风险 · 未登记冲突" : "CRITICAL · unregistered conflict"}]** ${metricLabel(c.metricKey, zh)}（${c.periodLabel}）`),
          ...(openRisks.length
            ? openRisks.map((r) => `- **[${r.residualRating === "critical" ? (zh ? "严重风险" : "CRITICAL") : (zh ? "重大风险" : "SIGNIFICANT")}]** ${riskTitle(r, zh)}${zh ? (r.mitigations.length ? `（已挂 ${r.mitigations.length} 项缓释）` : "（尚无缓释）") : (r.mitigations.length ? ` (${r.mitigations.length} mitigations)` : " (unmitigated)")}`)
            : [(ddWorkflow.unregisteredConflicts ?? []).length
              ? `- ${zh ? "风险登记册里尚无已登记的严重/重大风险；上面的冲突还没导入登记册，但已计入闸门。" : "No registered critical/significant risks; the conflicts above are not yet registered but already count in the gate."}`
              : `- ${zh ? "风险登记册中暂无未缓释的严重/重大风险。" : "No open critical/significant risks in register."}`]),
          "",
          `### ${zh ? "判断依据：什么改变了我们的判断？" : "Basis: what changed our judgment?"}`,
          ...((ddWorkflow.judgment ?? []).length
            ? (ddWorkflow.judgment ?? []).flatMap((subject) => [
                `- **${subjectTitle(subject, zh)}**${subject.open ? "" : (zh ? "（冲突已关闭）" : " (conflict closed)")}`,
                ...sourceLines(subject, zh).map((line) => `  - ${zh ? "原始说法" : "Source"}：${line}`),
                `  - ${zh ? "人工结论" : "Analyst"}：${noteSummary(subject.latest, zh)}`,
              ])
            : [`- ${zh ? "当前没有互相矛盾的关键数字。" : "No conflicting key figures."}`]),
          "",
        ]
      : []),
    `## 1. ${isOfflineHeuristic ? (zh?"证据较充分的条目":"Well-supported criteria") : zh ? "核心亮点" : "Key Strengths"}`,
    ...(strengths.length
      ? strengths.map((s) => `- **${s.label} (${s.rawScore}/4${s.verified ? "" : zh ? "，未核实" : ", unverified"})**：${s.rationale} ${citeText(s.evidenceIds)}`)
      : [`- ${zh ? "暂无 ≥3 分项。" : "None."}`]),
    "",
    `## 2. ${zh ? "风险警示与数据冲突" : "Red Flags & Data Conflicts"}`,
    ...(data.conflicts.length
      ? data.conflicts.map(
          (c) =>
            `- **[${zh ? "数据冲突" : "CONFLICT"}] ${zh ? metricLabelZh(c.metricKey) : c.metricKey.toUpperCase()}（${c.periodLabel === "unspecified" ? (zh ? "未注明期间" : "unspecified") : c.periodLabel}）**：${c.members
              .map((m) => `${m.normalizedValueNumeric != null ? formatFigure(`${m.normalizedValueNumeric} ${m.normalizedUnit ?? ""}`.trim(), zh) : m.claimText.slice(0, 30)} (${m.evidence[0]?.materialTitle ?? ""})`)
              .join(" vs ")}${verifiedNote(ddWorkflow, c.id) ? (zh ? ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}；风险闸门未放行` : ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}; gate not cleared`) : ""}`
        )
      : []),
    ...(deal.redFlags.length ? deal.redFlags.slice(0, 5).map((f) => `- **[${zh ? "红旗" : "RED FLAG"}]** ${f}`) : []),
    ...(concerns.length ? concerns.map((c) => `- **${c.label} (${c.rawScore}/4)**：${c.rationale} ${citeText(c.evidenceIds)}`) : []),
    ...(!data.conflicts.length && !deal.redFlags.length && !concerns.length ? [`- ${zh ? "当前未记录红旗或未解决的数据冲突，仍需人工复核。" : "No flags or open conflicts recorded. Review is still required."}`] : []),
    "",
    `## 3. ${zh ? "估值体检与要价反推" : "Valuation Sanity Check"}`,
    ...(valuation
      ? [
          `- ${groundedTransaction(valuation, zh)}`,
          ...Object.values(valuation.transactionSources ?? {}).map((source, index) => {
            const names = zh ? ["投前估值", "整轮募资", "本基金拟投"] : ["Pre-money", "Total raise", "Fund cheque"];
            return `  - ${names[index]} · ${sourceLabel(source, zh)}${source.citation ? ` · ${source.citation}` : ""}`;
          }),
          `  - ${arrLine(valuation, zh, { publicFiling: hasPublicFiling })}`,
          ...(trialReasons(valuation, zh).length && valuationGrounding(valuation, zh).range ? [`- **${zh ? "仅试算，不判断贵贱" : "Trial only"}**：${trialReasons(valuation, zh).join("；")}`] : []),
          `- **${groundedRange(valuation, zh)}**`,
          ...valuation.footballField
            .filter((b) => b.enabled && valuationGrounding(valuation, zh).range)
            .map((b) => `  - ${b.label}: ${valuation.currency} ${b.low}M – ${b.high}M (Mid ${b.mid}M) — ${cleanSpacing(b.note)}`),
        ]
      : [`- ${zh ? "尚未配置估值模型。" : "Valuation model not configured."}`]),
    "",
    ...(approvedModel ? [`> **${approvedModel}**`, ""] : []),
    `## 4. ${zh ? "交易条款排雷与现金谷底" : "Term Sheet & Cash Valley Diagnostics"}`,
    ...(diagnostics
      ? [
          `- **${zh ? "现金谷底校验" : "Cash Valley"}**：${cleanSpacing(zh ? diagnostics.cashValley.summaryZh : diagnostics.cashValley.summaryEn)}`,
          ...(diagnostics.termSheetFlags.length
            ? diagnostics.termSheetFlags.map((f) => `- **[${f.severity.toUpperCase()} · Term Sheet]** ${zh ? f.titleZh : f.titleEn}: ${cleanSpacing(zh ? f.explanationZh : f.explanationEn)} [${f.evidence.materialTitle} · ${f.evidence.locationValue}]`)
            : [`- ${zh ? "一手材料中未检测到毒丸清算/棘轮条款。" : "No toxic liquidation/ratchet clauses detected in primary files."}`]),
          ...diagnostics.sanityChecks.map((s) => `- **[${s.tier.toUpperCase()}]** ${zh ? s.titleZh : s.titleEn}: ${cleanSpacing(zh ? s.detailZh : s.detailEn)}`),
        ]
      : [`- ${zh ? "暂无诊断数据。" : "No diagnostics available."}`]),
    "",
    ...(criteria.length
      ? [
          `## 5. ${zh ? "八维度评分汇总" : "8-Dimension Breakdown"}`,
          `| ${zh ? "维度" : "Dimension"} | ${zh ? "评分项" : "Criterion"} | ${zh ? "权重" : "Weight"} | ${zh ? "评分" : "Score"} | ${zh ? "出处" : "Citations"} |`,
          `|---|---|---:|---:|---|`,
          ...criteria.map(
            (c) =>
              `| ${dimensionLabel(c.dimensionKey, locale)} | ${criterionLabel(c.label, zh)} | ${c.weightBps != null ? `${(c.weightBps / 100).toFixed(1)}%` : "—"} | ${c.rawScore === null ? (zh ? "未评（缺证据）" : "Unknown") : `${c.rawScore}/4`} | ${citeText(c.evidenceIds) || "—"} |`
          ),
          "",
        ]
      : []),
    `---`,
    `*${zh ? "本简报由 ProofDeck 证据受限引擎生成，所有评分均绑定原始材料引用；最终投资决策由合伙人做出。" : "Generated by ProofDeck evidence-constrained engine. All scores are citation-backed; final investment decisions remain human-owned."}*`,
  ];
  return lines.join("\n");
}

export function IcMemoModal({ locale, data, run, valuation, diagnostics, onClose, ddWorkflow }: IcMemoModalProps) {
  const zh = locale === "zh";
  const [copied, setCopied] = useState(false);
  const [rawView, setRawView] = useState(false);

  const [modelSnapshot, setModelSnapshot] = useState<{ waterfall: WaterfallResponseDto; valuation: ValuationOutputDto } | null>(null);
  const [modelUnavailable, setModelUnavailable] = useState(false);
  const [includeModel, setIncludeModel] = useState(false);

  useEffect(() => {
    let active = true;
    const dealId = data.deal.id;
    void Promise.all([vcApi.waterfall(dealId), vcApi.valuation(dealId)]).then(([waterfall, latestValuation]) => {
      if (!active) return;
      if (!waterfall.scenario || waterfall.scenario.baselineExitOwnershipPct !== latestValuation.output.reverseAsk.dilutedOwnershipAtExitPct) {
        setModelUnavailable(true);
        return;
      }
      setModelSnapshot({ waterfall, valuation: latestValuation.output });
    }).catch(() => { if (active) setModelUnavailable(true); });
    return () => { active = false; };
  }, [data.deal.id]);

  // Built on the default ask or cheque, the dilution scenario is a what-if: it says so wherever it is shown or exported.
  const modelAssumed = modelSnapshot ? !(valuationGrounding(modelSnapshot.valuation, zh).ask && chequeGrounded(modelSnapshot.valuation)) : false;
  const modelText = modelSnapshot ? [
    ...(modelAssumed ? [zh ? "【假设情景：投前报价或拟投金额不是材料给出的，以下金额只是试算】" : "[What-if: the ask or cheque is not from the materials; figures below are assumptions]"] : []),
    waterfallTermsLabel(modelSnapshot.waterfall.input.termsStatus, zh),
    describeDilution(modelSnapshot.waterfall, zh),
    zh
      ? `估值基准达成 ${modelSnapshot.valuation.reverseAsk.targetMoic}x MOIC 所需退出估值 ${modelSnapshot.valuation.currency} ${modelSnapshot.valuation.reverseAsk.requiredExitValue}M`
      : `Exit needed for ${modelSnapshot.valuation.reverseAsk.targetMoic}x MOIC in the baseline: ${modelSnapshot.valuation.currency} ${modelSnapshot.valuation.reverseAsk.requiredExitValue}M`,
  ].join(" · ") : null;
  const approvedModel = includeModel ? modelText : null;
  const currentValuation = modelSnapshot?.valuation ?? valuation;
  const excludedCount = ddWorkflow?.risks.filter((risk) => risk.excludedFromGate).length ?? 0;



  const markdown = useMemo(
    () => buildMarkdownMemo(locale, data, run, currentValuation, diagnostics, ddWorkflow, approvedModel),
    [locale, data, run, currentValuation, diagnostics, ddWorkflow, approvedModel],
  );
  const rank = computeRankingScore(data.deal);
  const isOfflineHeuristic = Boolean(run?.model?.startsWith("local-"));
  const showScore = !!run && !isOfflineHeuristic && data.deal.screeningScore!=null;

  const panel = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => window.matchMedia("(min-width: 881px)").matches);
  const [notice, setNotice] = useState("");
  const onDismiss = useRef(onClose);
  onDismiss.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const breakpoint = window.matchMedia("(min-width: 881px)");
    const onResize = () => setExpanded(breakpoint.matches);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onDismiss.current(); return; }
      if (event.key !== "Tab" || !panel.current) return;
      const list = Array.from(panel.current.querySelectorAll<HTMLElement>('button:enabled, input:enabled, [tabindex="0"]'))
        .filter(el => el.getClientRects().length);
      const first = list[0], last = list[list.length-1];
      if (!first || !last) return;
      if (!panel.current.contains(document.activeElement) || (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current))) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    };
    panel.current?.focus({ preventScroll:true });
    breakpoint.addEventListener("change", onResize);
    window.addEventListener("keydown",onKey);
    return () => {
      breakpoint.removeEventListener("change",onResize);
      window.removeEventListener("keydown",onKey);
      document.body.style.overflow = oldOverflow;
      if (before instanceof HTMLElement && before.isConnected) before.focus({preventScroll:true});
    };
  }, []);

  const [copiedBrief, setCopiedBrief] = useState(false);

  const partnerBrief = useMemo(() => {
    const deal = data.deal;
    const gate = ddWorkflow?.riskGate;
    const gateStr = !gate
      ? "—"
      : gate.gate === "blocked"
        ? zh ? `阻断（${gate.openCritical} 项严重风险）` : `Blocked (${gate.openCritical} critical)`
        : gate.gate === "conditional"
          ? zh ? `有条件（${gate.openSignificant} 项重大风险）` : `Conditional (${gate.openSignificant} significant)`
          : zh ? "通过" : "Clear";
    const fatalQuestions = [
      ...data.conflicts.map((c) => zh ? `核实 ${metricLabelZh(c.metricKey)}（${c.periodLabel === "unspecified" ? "未注明期间" : c.periodLabel}）口径冲突` : `Reconcile ${c.metricKey} (${c.periodLabel}) conflict`),
      ...deal.redFlags.slice(0, 3),
      ...(run?.criteria ?? []).filter((c) => c.rawScore !== null && c.rawScore <= 1).map((c) => `${criterionLabel(c.label, zh)} (${c.rawScore}/4)`),
    ].slice(0, 3);
    const valLine = currentValuation
      ? `${groundedTransaction(currentValuation, zh)} · ${groundedRange(currentValuation, zh)}`
      : null;
    return [
      showScore
        ? `【${deal.companyName}】${verdictLabel(deal.suggestedResult, zh, isOfflineHeuristic)} · ${zh ? "排序分" : "Rank"} ${rank.toFixed(1)} · ${zh ? "覆盖率" : "Coverage"} ${Math.round(deal.evidenceCoverage ?? 0)}%`
        : `【${deal.companyName}】${verdictLabel(deal.suggestedResult, zh, isOfflineHeuristic)} · ${data.evidence.filter((e) => !e.disabledAt).length} ${zh ? "条原文引用" : "citations"}`,
      `- ${zh ? "风险闸门" : "Risk Gate"}：${gateStr}`,
      valLine ? `- ${zh ? "估值快照" : "Valuation"}：${valLine}` : null,
      fatalQuestions.length
        ? `- ${zh ? "核心追问" : "Key Questions"}：\n${fatalQuestions.map((q, i) => `  ${i + 1}. ${q}`).join("\n")}`
        : null,
    ].filter(Boolean).join("\n");
  }, [data, ddWorkflow, run, currentValuation, rank, zh]);

  const copyPartnerBrief = async () => {
    setNotice("");
    try { await navigator.clipboard.writeText(partnerBrief); }
    catch { setNotice(zh ? "复制失败，请打开 Markdown 手动复制。" : "Copy failed. Open Markdown to copy manually."); return; }
    setCopiedBrief(true);
    setTimeout(() => setCopiedBrief(false), 1800);
  };

  const copyMd = async () => {
    setNotice("");
    try { await navigator.clipboard.writeText(markdown); }
    catch { setNotice(zh ? "复制失败，请打开 Markdown 手动复制。" : "Copy failed. Open Markdown to copy manually."); return; }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const downloadMd = () => {
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${data.deal.companyName.replace(/[^\w\u4e00-\u9fff-]+/g, "_")}_IC_Memo.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const printPdf = () => {
    const win = window.open("", "_blank", "width=920,height=780");
    if (!win) { setNotice(zh ? "浏览器阻止了打印窗口，请允许弹窗后重试。" : "Allow the print window and try again."); return; }
    setNotice("");
    const escRow = (text: string) => String(text ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
    const runCriteria = run?.criteria ?? [];
    const rowHtml = (c: WorkspaceRun["criteria"][number]) => {
        const why = rationaleLabel(c.rationale, zh);
        return `<tr><td class="dim">${escRow(dimensionLabel(c.dimensionKey, locale))}</td><td><strong>${escRow(criterionLabel(c.label, zh))}</strong>${why ? `<div class="why">${escRow(why)}</div>` : ""}</td><td class="num">${c.weightBps != null ? `${(c.weightBps / 100).toFixed(1)}%` : "—"}</td><td class="num score">${c.rawScore === null ? (zh ? "未知" : "n/a") : `${c.rawScore}/4`}</td></tr>`;
    };
    const half = Math.ceil(runCriteria.length / 2);
    const scoreHead = `<thead><tr><th>${zh ? "维度" : "Dimension"}</th><th>${zh ? "评分项" : "Criterion"}</th><th class="num">${zh ? "权重" : "Weight"}</th><th class="num">${zh ? "评分" : "Score"}</th></tr></thead>`;
    const rows = runCriteria.slice(0, half).map(rowHtml).join("");
    const rowsRight = runCriteria.slice(half).map(rowHtml).join("");
    const gateHtml = ddWorkflow
      ? `<div style="margin:12px 0;padding:10px 14px;border-radius:6px;background:${ddWorkflow.riskGate.gate === "blocked" ? "#FBEAEA" : "#f6f7f9"};border:1px solid ${ddWorkflow.riskGate.gate === "blocked" ? "#F1C9C8" : "#E2E6EC"}">
           <strong>${zh ? "实时尽调与风险闸门" : "Live DD & Risk Gate"}:</strong>
           ${ddWorkflow.riskGate.gate === "blocked" ? (zh ? `阻断（${ddWorkflow.riskGate.openCritical} 项严重风险未缓释）` : "Blocked") : ddWorkflow.riskGate.gate === "conditional" ? (zh ? "有条件" : "Conditional") : (zh ? "通过" : "Clear")}
           · DRL: ${ddWorkflow.requestCounts.verified}/${ddWorkflow.requests.length} ${zh ? "已核实" : "verified"} · ${zh ? "上会完整性" : "IC Readiness"} ${ddWorkflow.icReadiness.completeCount}/9
         </div>`
      : "";
    const esc = (text: string) => text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
    const gateInfo = gateSummary(ddWorkflow, zh);
    const printBasisHtml = ddWorkflow ? `
      ${gateInfo.blockers.length ? `<h2>${zh ? "阻断项" : "Blockers"}</h2><ul>${gateInfo.blockers.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
      <h2>${zh ? "判断依据：什么改变了我们的判断？" : "Basis: what changed our judgment?"}</h2>
      ${(ddWorkflow.judgment ?? []).length ? (ddWorkflow.judgment ?? []).map((subject) => `
        <div style="margin:0 0 10px"><strong>${esc(subjectTitle(subject, zh))}${subject.open ? "" : zh ? "（冲突已关闭）" : " (conflict closed)"}</strong>
        <ul style="margin:4px 0">${sourceLines(subject, zh, 160).map((line) => `<li>${zh ? "原始说法" : "Source"}：${esc(line)}</li>`).join("")}
        <li><strong>${zh ? "人工结论" : "Analyst"}：</strong>${esc(noteSummary(subject.latest, zh))}</li></ul></div>`).join("") : `<p>${zh ? "当前没有互相矛盾的关键数字。" : "No conflicting key figures."}</p>`}` : "";
    const verdictColor = data.deal.suggestedResult === "proceed" ? "#1A6A4E" : data.deal.suggestedResult === "reject" ? "#9E2B28" : "#94590B";
    const verdictBg = data.deal.suggestedResult === "proceed" ? "#dcfce7" : data.deal.suggestedResult === "reject" ? "#F1C9C8" : "#FBF1E1";
    const topStrengthsHtml = strengths.length
      ? `<ul>${strengths.map((s) => `<li><strong>${esc(criterionLabel(s.label, zh))} (${s.rawScore}/4${s.verified ? "" : zh ? "，未核实" : ", unverified"})</strong>：${esc(rationaleLabel(s.rationale, zh))}</li>`).join("")}</ul>`
      : `<p class="muted">${zh ? "暂无 ≥3 分项。" : "None."}</p>`;
    const fmtPrintVal = (metricKey: string, m: { normalizedValueNumeric: number | null; normalizedUnit: string | null; claimText: string }) => {
      if (m.normalizedValueNumeric == null) return m.claimText.slice(0, 24);
      const u = (m.normalizedUnit ?? "").trim();
      if (/^percent$/i.test(u)) return `${m.normalizedValueNumeric}%`;
      if (/^count$/i.test(u)) return `${compactNumber(m.normalizedValueNumeric)}${zh ? (metricKey.toLowerCase() === "headcount" ? " 人" : metricKey.toLowerCase() === "customer_count" ? " 家" : "") : ""}`;
      return `${compactNumber(m.normalizedValueNumeric)}${u ? ` ${u}` : ""}`;
    };
    const riskItemsHtml = [
      ...data.conflicts.map((c) => `<li><strong>[${zh ? "冲突" : "CONFLICT"}] ${esc(metricLabel(c.metricKey, zh))}</strong>（${esc(c.periodLabel === "unspecified" ? (zh ? "未注明期间" : "unspecified") : c.periodLabel)}）：${esc(c.members.map((m) => fmtPrintVal(c.metricKey, m)).join(" vs "))}</li>`),
      ...data.deal.redFlags.slice(0, 4).map((f) => `<li><strong>[${zh ? "红旗" : "FLAG"}]</strong> ${esc(f)}</li>`),
    ];
    const topRisksHtml = riskItemsHtml.length ? `<ul>${riskItemsHtml.join("")}</ul>` : `<p class="muted">${zh ? "当前未记录红旗或未解决的数据冲突，仍需人工复核。" : "No flags or open conflicts recorded. Review is still required."}</p>`;
    const valHtml = currentValuation
      ? `<div class="card">
           <div class="card-title">${zh ? "估值体检与交易结构" : "Valuation & Transaction Basis"}</div>
           <div style="font-weight:600;margin-bottom:4px">${esc(groundedTransaction(currentValuation, zh))}</div>
           <div class="muted">${esc(arrLine(currentValuation, zh, { publicFiling: hasPublicFilingModal }))}</div>
           <div style="margin-top:4px"><strong>${esc(groundedRange(currentValuation, zh))}</strong></div>
           ${approvedModel ? `<div style="margin-top:6px;padding:6px 10px;border-left:3px solid #94590B;background:#FBF1E1;font-size:11.5px;font-weight:600">${esc(approvedModel)}</div>` : ""}
         </div>`
      : "";
    const stageDisplay = data.deal.stage === "Unknown" || !data.deal.stage ? (zh ? "待确认" : "Unconfirmed") : data.deal.stage;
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
        tr{break-inside:avoid}
        .footer{margin-top:14px;padding-top:8px;border-top:1px solid #E2E8F0;display:flex;justify-content:space-between;font-size:10px;color:#64748B}
      </style></head><body>
      <div class="header">
        <div>
          <div class="eyebrow">${zh ? "ProofDeck · 投委会初筛简报（A4）" : "PROOFDECK · INVESTMENT COMMITTEE BRIEF"}</div>
          <h1>${esc(data.deal.companyName)}</h1>
          <div class="meta">${esc([stageDisplay, data.deal.sector, data.deal.geography].filter(Boolean).join(" · "))}</div>
        </div>
        <div class="verdict-pill">${esc(verdictLabel(data.deal.suggestedResult, zh, isOfflineHeuristic))}</div>
      </div>
      <div class="kpis">
        <div class="kpi-box">
          <span>${zh ? "当前推进结论" : "Current Verdict"}</span>
          <strong>${esc(verdictLabel(data.deal.suggestedResult, zh, isOfflineHeuristic))}</strong>
          <small>${zh ? `基金匹配：${fitLabel(data.deal.fundFit, zh)}` : `Fund fit: ${fitLabel(data.deal.fundFit, zh)}`}</small>
        </div>
        <div class="kpi-box">
          <span>${zh ? "材料事实与覆盖" : "Evidence & Coverage"}</span>
          <strong>${data.deal.evidenceCoverage==null ? (zh?"尚无覆盖率":"Coverage unavailable") : zh ? `引用覆盖 ${Math.round(data.deal.evidenceCoverage ?? 0)}%` : `${Math.round(data.deal.evidenceCoverage ?? 0)}% cited`}</strong>
          <small>${zh ? `开放冲突 ${data.conflicts.length} 项 · 红旗 ${data.deal.redFlags.length} 项` : `${data.conflicts.length} conflicts · ${data.deal.redFlags.length} flags`}</small>
        </div>
        <div class="kpi-box">
          <span>${zh ? "估值与条款状态" : "Valuation Status"}</span>
          <strong>${esc(currentValuation ? groundedTransaction(currentValuation, zh).split(" · ")[0]! : (zh ? "未配置" : "Not set"))}</strong>
          <small>${esc(currentValuation ? groundedRange(currentValuation, zh).split("：")[0]! : "—")}</small>
        </div>
      </div>
      ${isOfflineHeuristic ? `<div style="margin:0 0 10px;padding:8px 12px;border-radius:6px;background:#FFFDF5;border:1px solid #FDE68A;color:#78350F;font-size:11px"><strong>${zh ? "离线抽数模式：" : "Offline Coverage Mode: "}</strong>${zh ? "本地核对已提取原文与冲突。分数只反映证据类型和核实情况，不评价商业质量。" : "Local checks reflect evidence type and verification. They do not rate the business."}</div>` : ""}
      ${gateHtml}
      <div class="two-col">
        <div class="card"><div class="card-title">${isOfflineHeuristic ? (zh?"证据较充分的条目":"Well-supported criteria") : zh ? "核心亮点 (Top 4)" : "Key Strengths (Top 4)"}</div>${topStrengthsHtml}</div>
        <div class="card"><div class="card-title" style="color:#B42318;border-left-color:#B42318">${zh ? "数据冲突与红旗警示" : "Conflicts & Red Flags"}</div>${topRisksHtml}</div>
      </div>
      ${valHtml}
      ${printBasisHtml}
      ${excludedCount ? `<p class="muted">${zh ? "已排除的历史误报" : "Historical false positives excluded"} · ${excludedCount}</p>` : ""}
      ${runCriteria.length ? `<h2>${zh ? "八维度评分明细" : "8-Dimension Breakdown"}</h2><div class="score-cols"><table>${scoreHead}<tbody>${rows}</tbody></table><table>${scoreHead}<tbody>${rowsRight}</tbody></table></div>` : ""}
      <div class="footer"><span>${zh ? "ProofDeck 投资核查工作台 · 内部投委会议使用 · 未披露项绝不代入默认值" : "CONFIDENTIAL · FOR INTERNAL IC USE · NO UNGROUNDED DEFAULTS"}</span><span>${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC</span></div>
      <script>window.onload=()=>window.print()</script></body></html>`);
    win.document.close();
  };

  const hasPublicFilingModal = data.evidence.some((e) => !e.disabledAt && !e.publicLead && isPublicFilingTitle(e.materialTitle));
  const modalFitValue = outsideEarlyTemplate(data.deal) && data.deal.fundFit === "unknown" ? "out_of_scope" : data.deal.fundFit;
  const openRisks = (ddWorkflow?.risks ?? []).filter((r) => !r.excludedFromGate && (r.residualRating === "critical" || r.residualRating === "significant"));
  const strengths = (run?.criteria ?? []).filter((c) => (c.rawScore ?? 0) >= 3).sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0)).slice(0, 4);

  return (
    <div className="modal-backdrop memo-reader" role="dialog" aria-modal="true" aria-labelledby="memo-title" onClick={onClose}>
      <div ref={panel} tabIndex={-1} className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <div className="memo-id">
            <h2 id="memo-title">{zh ? "投委会简报草稿" : "IC memo draft"}</h2>
            <div title={data.deal.companyName}>{data.deal.companyName}</div>
          </div>
          <button type="button" className="memo-mode" onClick={() => setRawView(v=>!v)}>
            {rawView ? <><Eye size={15}/>{zh?"排版预览":"Formatted"}</> : <><Code2 size={15}/>Markdown</>}
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" title={zh?"关闭":"Close"}><X size={18}/></button>
        </header>

        <div className="memo-layout">
          <pre hidden={!rawView} tabIndex={0} aria-label="Markdown" className="memo-preview">{markdown}</pre>
          <article hidden={rawView} tabIndex={0} className="memo-paper" aria-label={zh ? "简报预览" : "Memo preview"}>
            <div className="memo-imprint"><span>ProofDeck</span><span>{run ? `${run.rubricStage} v${run.rubricVersion}` : (zh ? "原文核对" : "Evidence review")}</span></div>
            <h3 className="memo-company">{data.deal.companyName}</h3>
            {isOfflineHeuristic && <p className="memo-note">{zh ? "离线核对仅检查证据类型和核实情况，未作投资评级。" : "Offline checks reflect evidence types and verification only. No investment rating was assigned."}</p>}
            <div className="memo-facts">
              <div>
                <div className="company-sub">{zh ? "系统建议" : "Verdict"}</div>
                <strong>{verdictLabel(data.deal.suggestedResult, zh, isOfflineHeuristic)}</strong>
              </div>
              <div>
                <div className="company-sub">{showScore ? (zh ? "评分 / 完整度" : "Score / Coverage") : (zh ? "原文引用" : "Citations")}</div>
                <strong className="tabular">
                  {showScore
                    ? `${data.deal.screeningScore?.toFixed(1) ?? "—"} / ${Math.round(data.deal.evidenceCoverage ?? 0)}%`
                    : (zh ? `${data.evidence.filter((e) => !e.disabledAt).length} 条` : `${data.evidence.filter((e) => !e.disabledAt).length} items`)}
                </strong>
              </div>
              <div>
                <div className="company-sub">{zh ? "基金匹配" : "Fund Fit"}</div>
                <strong>{fitLabel(modalFitValue, zh)}</strong>
              </div>
              <div>
                <div className="company-sub">{zh ? "上会完整性" : "IC Readiness"}</div>
                <strong className="tabular">{ddWorkflow ? `${ddWorkflow.icReadiness.completeCount}/9` : "—"}</strong>
              </div>
            </div>

            {ddWorkflow ? (
              <div className="memo-gate" data-gate={ddWorkflow.riskGate.gate}>
                <div className="memo-gate-line">
                  <strong>
                    {zh ? "上会状态　" : "Risk gate · "}
                    {ddWorkflow.riskGate.gate === "blocked"
                      ? zh ? `暂缓（${ddWorkflow.riskGate.openCritical} 项严重风险待处理）` : `Blocked (${ddWorkflow.riskGate.openCritical} open critical)`
                      : ddWorkflow.riskGate.gate === "conditional"
                        ? zh ? `有条件（${ddWorkflow.riskGate.openSignificant} 项未缓释重大风险）` : `Conditional (${ddWorkflow.riskGate.openSignificant} open significant)`
                        : zh ? "通过" : "Clear"}
                  </strong>
                  <span className="company-sub">
                    {zh ? `资料请求清单：共 ${ddWorkflow.requests.length} 项 · 已核实 ${ddWorkflow.requestCounts.verified} · 已收到 ${ddWorkflow.requestCounts.received} · 已发送 ${ddWorkflow.requestCounts.requested} · 未发送 ${ddWorkflow.requestCounts.not_requested}` : `DRL: ${ddWorkflow.requestCounts.verified} verified · ${ddWorkflow.requestCounts.requested} sent · ${ddWorkflow.requestCounts.not_requested} open`}
                  </span>
                </div>
                {excludedCount > 0 && <p>{zh ? `已排除 ${excludedCount} 项历史误报，可在尽调登记册查看复核记录。` : `${excludedCount} historical false positives excluded. Reviews are in the risk register.`}</p>}
                {openRisks.length > 0 ? (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {openRisks.map((r) => (
                      <li key={r.id}><strong>{riskTitle(r, zh)}</strong>{zh ? "（" : " ("}{r.mitigations.length ? (zh ? `已挂 ${r.mitigations.length} 项缓释` : `${r.mitigations.length} mitigations`) : (zh ? "尚无缓释" : "unmitigated")}{zh ? "）" : ")"}</li>
                    ))}
                  </ul>
                ) : null}
                {(ddWorkflow.unregisteredConflicts ?? []).length > 0 ? (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {gateSummary(ddWorkflow, zh).blockers.filter((b) => b.startsWith(zh ? "未登记冲突" : "Unregistered")).map((b) => <li key={b}><strong>{b}</strong></li>)}
                  </ul>
                ) : null}
                <div className="memo-evidence">
                  <h3>{zh ? "判断依据" : "Evidence and judgment"}</h3>
                  {(ddWorkflow.judgment ?? []).length ? (ddWorkflow.judgment ?? []).map((subject) => (
                    <div key={subject.key}>
                      <div><b>{subjectTitle(subject, zh)}{subject.open ? "" : zh ? "（冲突已关闭）" : " (conflict closed)"}</b></div>
                      <ul style={{ margin: "2px 0", paddingLeft: 18 }}>
                        {sourceLines(subject, zh, 90).map((line) => <li key={line}>{line}</li>)}
                        <li><b>{zh ? "人工结论：" : "Analyst: "}</b>{noteSummary(subject.latest, zh)}</li>
                      </ul>
                    </div>
                  )) : <div>{zh ? "当前没有互相矛盾的关键数字。" : "No conflicting key figures."}</div>}
                </div>
              </div>
            ) : null}

            {/* Conflicts & Red Flags */}
            {data.conflicts.length > 0 || data.deal.redFlags.length > 0 ? (
              <div>
                <h3>
                  {zh ? "数据冲突与红旗警示" : "Data Conflicts & Red Flags"}
                </h3>
                <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                  {data.conflicts.map((c) => (
                    <li key={c.id}>
                      <strong>{zh ? metricLabelZh(c.metricKey) : c.metricKey.toUpperCase()}</strong>{zh ? "（" : " ("}{c.periodLabel === "unspecified" ? (zh ? "未注明期间" : "unspecified") : c.periodLabel}{zh ? "）：" : "): "}
                      {c.members.map((m) => m.normalizedValueNumeric != null ? formatFigure(`${m.normalizedValueNumeric} ${m.normalizedUnit ?? ""}`.trim(), zh) : m.claimText.slice(0, 30)).join(" vs ")}
                      {verifiedNote(ddWorkflow, c.id) ? <b>{zh ? ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}；风险闸门未放行` : ` → ${settledFigure(verifiedNote(ddWorkflow, c.id)!, zh)}; gate not cleared`}</b> : null}
                    </li>
                  ))}
                  {data.deal.redFlags.slice(0, 5).map((f) => <li key={f}>{f}</li>)}
                </ul>
              </div>
            ) : null}

            {/* Strengths */}
            {strengths.length > 0 ? (
            <div>
              <h3>{isOfflineHeuristic ? (zh?"证据较充分的条目":"Well-supported criteria") : zh ? "核心亮点 (Top 4)" : "Key Strengths (Top 4)"}</h3>
              <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                {strengths.map((s) => (
                  <li key={s.criterionKey}>
                    <strong>{criterionLabel(s.label, zh)} ({s.rawScore}/4{s.verified ? "" : zh ? "，未核实" : ", unverified"})</strong>：{s.rationale}
                  </li>
                ))}
              </ul>
            </div>
            ) : null}

            {/* Valuation */}
            {currentValuation ? (
              <div>
                <h3>{zh ? "估值体检与要价反推" : "Valuation Sanity Check"}</h3>
                <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                  <li><strong>{groundedTransaction(currentValuation, zh)}</strong></li>
                  <li>{arrLine(currentValuation, zh, { publicFiling: hasPublicFilingModal })}</li>
                  {trialReasons(currentValuation, zh).length ? <li><strong>{zh ? "仅试算，不判断贵贱：" : "Trial only: "}</strong>{trialReasons(currentValuation, zh).join("；")}</li> : null}
                  <li>
                    {groundedRange(currentValuation, zh)}
                  </li>
                  {approvedModel && <li><strong>{approvedModel}</strong></li>}
                </ul>
              </div>
            ) : null}
          </article>

          <aside className="memo-scenario">
            <button type="button" className="memo-review-toggle" aria-expanded={expanded} aria-controls="memo-model" onClick={()=>setExpanded(v=>!v)}>
              <strong>{zh?"稀释与退出推演":"Dilution & exit"}</strong>
              <span>{approvedModel ? (zh?"已纳入":"Included") : (zh?"未纳入":"Excluded")}</span>
              <ChevronDown size={15}/>
            </button>
            <div id="memo-model" hidden={!expanded}>
              {currentValuation && !valuationGrounding(currentValuation, zh).ask && !valuationGrounding(currentValuation, zh).range ? (
                <span role="status" className="muted-copy" style={{ fontSize: 12 }}>
                  {zh
                    ? "当前缺少材料报价与核实收入，本份 IC 简报已自动省略默认估值、稀释与退出回报推演。"
                    : "No grounded ask or verified revenue — default valuation, dilution, and exit math are omitted from this IC memo."}
                </span>
              ) : modelText ? (
                <>
                  <div className="memo-assumptions">
                    {modelText.split(" · ").map((line,i)=><p key={i}>{line}</p>)}
                  </div>
                  <label>
                    <input type="checkbox" checked={includeModel} onChange={(e) => setIncludeModel(e.target.checked)} />
                    <strong>{zh ? "我已复核，纳入本份 IC 简报" : "I have reviewed these results. Include them in this memo."}</strong>
                  </label>
                </>
              ) : <span role="status">{modelUnavailable
                ? (zh ? "无法核对最新稀释情景，简报省略相关结果。重新打开后可重试。" : "Could not reconcile the latest dilution scenario. Reopen the memo to retry.")
                : (zh ? "正在核对稀释情景…" : "Checking the dilution scenario…")}</span>}
            </div>
          </aside>
        </div>
        {notice && <div className="memo-error" role="alert">{notice}</div>}
        <div className="modal-foot">
          <button type="button" className="memo-action" aria-label={zh ? "复制合伙人群简报" : "Copy Partner Brief"} onClick={() => void copyPartnerBrief()}>
            {copiedBrief ? <Check size={15} /> : <MessageSquare size={15} />}
            <span>{copiedBrief ? (zh?"已复制":"Copied") : (zh?"复制合伙人简报":"Copy partner brief")}</span>
            <small>{copiedBrief ? (zh?"已复制":"Copied") : (zh?"复制简报":"Brief")}</small>
          </button>
          <button type="button" className="memo-action" aria-label={zh ? "复制 Markdown" : "Copy Markdown"} onClick={() => void copyMd()}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            <span>{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制 Markdown" : "Copy Markdown")}</span>
            <small>{copied ? (zh?"已复制":"Copied") : (zh?"复制 MD":"Copy MD")}</small>
          </button>
          <button type="button" className="memo-action" aria-label={zh ? "下载 .md 文件" : "Download .md"} onClick={downloadMd}>
            <Download size={15} /><span>{zh ? "下载 .md 文件" : "Download .md"}</span><small>{zh ? "下载 MD" : "Save MD"}</small>
          </button>
          <button type="button" className="btn-primary" onClick={printPdf} aria-label={zh ? "导出 IC 简报 PDF（A4）" : "Export IC memo PDF (A4)"}>
            <Printer size={15} /><span>{zh ? "导出 PDF（A4）" : "Export PDF (A4)"}</span><small>PDF</small>
          </button>
        </div>
      </div>
    </div>
  );
}
