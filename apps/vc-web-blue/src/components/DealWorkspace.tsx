import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileSearch,
  FileSpreadsheet,
  Gavel,
  Globe,
  Loader2,
  MessageSquare,
  RefreshCw,
  Upload,
  UserCheck,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import "../styles/blue-workspace.css";
import { useActor } from "../actor";
import { confirmPdfVisionIfNeeded } from "../privacy";
import {
  vcApi,
  type CompanyWorkspace,
  type DdChecklistItemDto,
  type DdWorkflowDto,
  type DealDiagnosticsReportDto,
  type EvidenceItem,
  type MaterialItem,
  type PartnerNote,
  type ValuationOutputDto,
} from "../api";
import { verdictText, type Locale } from "../i18n";
import { DimensionRadar, dimensionLabel } from "./DimensionRadar";
import { CopilotDrawer } from "./CopilotDrawer";
import { EvidenceDrawer } from "./EvidenceDrawer";
import type { ValuationPanelHandle } from "./ValuationPanel";
import { LoadFailure } from "./LoadFailure";
import { ModuleBoundary } from "./ModuleBoundary";
import { NavigationMenu } from "./NavigationMenu";
import { markedFigure } from "./JudgmentPanel";
import { DdWorkflowPanel } from "./DdWorkflowPanel";
import { useReviewNavigation } from "./useReviewNavigation";
import { ProjectBriefSummary } from "./ProjectBriefSummary";
import { RubricMatrixPanel } from "./RubricMatrixPanel";
import { decodeEntities, formatFigure, geoLabel, isPublicFilingTitle, materialMeta, metricLabel, noteTagLabel, sourceLabel, stageLabel } from "../text";
import type { RuntimeConfigDto } from "../api";
import { sample, publicSite } from "../sample";
import { isLocalResult, isSample } from "../pipeline";
import { confirmCurrentMode, runLabel } from "../screening-mode";
import { outsideEarlyTemplate, scopeWorkspace } from "../stage-scope";

const ValuationPanel = lazy(() => import("./ValuationPanel").then((m) => ({ default: m.ValuationPanel })));
const WaterfallDiagnosticsPanel = lazy(() => import("./WaterfallDiagnosticsPanel").then((m) => ({ default: m.WaterfallDiagnosticsPanel })));
const FinancialForensicsPanel = lazy(() => import("./FinancialForensicsPanel").then((m) => ({ default: m.FinancialForensicsPanel })));
const DecisionPortfolioPanel = lazy(() => import("./DecisionPortfolioPanel").then((m) => ({ default: m.DecisionPortfolioPanel })));
const IcMemoModal = lazy(() => import("./IcMemoModal").then((m) => ({ default: m.IcMemoModal })));

// Primary: the four things the user is doing. On demand: calculations opened when a question needs them. Parked: advanced.
type DetailTab = "brief" | "evidence" | "dd" | "ic" | "matrix" | "valuation" | "waterfall" | "forensics" | "strategy";
type ToolTab = "matrix" | "valuation" | "waterfall" | "forensics" | "strategy";

interface DealWorkspaceProps {
  runtime:RuntimeConfigDto|null;
  onRuntime:(rt:RuntimeConfigDto)=>void;
  locale: Locale;
  dealId: string;
  initialTab?: DetailTab;
  valuationPanel: RefObject<ValuationPanelHandle>;
  onBack: () => void;
  onMutated: () => Promise<void>;
}

const DIM_KEYS = [
  "team",
  "problem",
  "market",
  "product",
  "traction",
  "business_gtm",
  "competition_moat",
  "financing_deal",
] as const;

const VALID_TABS: readonly DetailTab[] = ["brief", "evidence", "dd", "ic", "matrix", "valuation", "waterfall", "forensics", "strategy"];
const TAB_TITLES: Record<DetailTab, [string, string]> = {
  brief: ["关键数字", "Key figures"],
  evidence: ["原文", "Sources"],
  dd: ["冲突与补件", "Conflicts & requests"],
  ic: ["IC 简报", "IC memo"],
  matrix: ["初筛依据", "Rubric"],
  valuation: ["估值", "Valuation"],
  waterfall: ["条款与回报", "Waterfall"],
  forensics: ["财务穿透", "Forensics"],
  strategy: ["概率树", "Strategy"],
};

const SHORT_TITLES = {
  brief: ["关键数字", "Figures"],
  evidence: ["原文", "Sources"],
  dd: ["冲突与补件", "Diligence"],
  ic: ["IC 简报", "IC memo"],
};

function readInitialTab(): DetailTab {
  const param = new URLSearchParams(window.location.search).get("tab");
  return param && (VALID_TABS as readonly string[]).includes(param) ? (param as DetailTab) : "brief";
}

export function DealWorkspace({ locale, runtime, onRuntime, dealId, initialTab, valuationPanel, onBack, onMutated }: DealWorkspaceProps) {
  const [data, setData] = useState<CompanyWorkspace | null>(null);
  const [materials, setMaterials] = useState<MaterialItem[]>([]);
  const [tab, setTab] = useState<DetailTab>(() => initialTab ?? readInitialTab());
  const [evidenceMode, setEvidenceMode] = useState<"metrics" | "materials">("metrics");
  const [selectedMetricKey, setSelectedMetricKey] = useState<string>("arr");
  const [metricPulseKey, setMetricPulseKey] = useState<number>(0);
  const [drawerEvidenceId, setDrawerEvidenceId] = useState<string | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [decisionResult, setDecisionResult] = useState<"proceed" | "watch" | "reject" | "">("");
  const [decisionReason, setDecisionReason] = useState("");
  const [promoteMemory, setPromoteMemory] = useState(true);
  const [memoOpen, setMemoOpen] = useState(false);
  const [checklist, setChecklist] = useState<DdChecklistItemDto[]>([]);
  const [notes, setNotes] = useState<PartnerNote[]>([]);
  const [actor] = useActor(locale === "zh");
  const [ownerInput, setOwnerInput] = useState("");
  const ownerEdited = useRef(false);
  const [noteAuthor, setNoteAuthor] = useState(actor);
  useEffect(() => { setNoteAuthor((cur) => cur || actor); }, [actor]);
  const [noteTag, setNoteTag] = useState("founder_read");
  const [noteText, setNoteText] = useState("");
  const [ddBusy, setDdBusy] = useState(false);
  const [ddWorkflow, setDdWorkflow] = useState<DdWorkflowDto | null>(null);
  const [workflowUnavailable, setWorkflowUnavailable] = useState(false);
  const [focusDrlQuery, setFocusDrlQuery] = useState<string | null>(null);
  const [conflictDrlSent, setConflictDrlSent] = useState<Record<string, boolean>>({});
  const [valuationSummary, setValuationSummary] = useState<ValuationOutputDto | null>(null);
  const [diagnosticsSummary, setDiagnosticsSummary] = useState<DealDiagnosticsReportDto | null>(null);
  const [activeRun, setActiveRun] = useState<{ id: string; status: string; model: string; modules: Array<{ id: string; dimensionKey: string; status: string; errorMessage: string | null }> } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const loadVersion = useRef(0);
  const workflowVersion = useRef(0);
  const dealNav = useRef<HTMLElement>(null);
  // The same ink rule follows the active text even across translations, font loads and resizing.
  useLayoutEffect(() => {
    const nav = dealNav.current;
    if (!nav) return;
    const current = nav.querySelector<HTMLElement>('button[aria-current="page"]');
    if (!current) { nav.removeAttribute("data-ink"); return; }
    const measure = () => {
      const a = current.getBoundingClientRect(), n = nav.getBoundingClientRect();
      nav.style.setProperty("--rule-x", `${a.left - n.left + nav.scrollLeft}px`);
      nav.style.setProperty("--rule-top", `${a.top - n.top}px`);
      nav.style.setProperty("--rule-height", `${a.height}px`);
      nav.style.setProperty("--rule-width", `${a.width}px`);
      nav.setAttribute("data-ink","on");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    nav.querySelectorAll(".ws-tab").forEach(button => observer.observe(button));
    return () => observer.disconnect();
  }, [tab, locale, Boolean(data)]);
  const { marker, begin, reviewProps } = useReviewNavigation(dealId, tab, dealNav);
  const [reviewTab,setReviewTab] = useState<"dd"|"ic"|null>(() => tab==="dd"||tab==="ic"?tab:null);
  const switchTab = useCallback((next: DetailTab, focus=false, key?: string) => {
    if (!begin(next, focus, key)) return;
    if(next==="dd"||next==="ic") setReviewTab(next);
    setTab(next);
  }, [begin]);
  useLayoutEffect(() => {
    if(tab!=="dd") setFocusDrlQuery(null);
  },[tab]);
  useEffect(()=>{
    const review=()=>{
      leaveValuation(()=>switchTab("dd",true));
    };
    window.addEventListener("proofdeck:review",review);
    return ()=>window.removeEventListener("proofdeck:review",review);
  },[valuationPanel,switchTab,locale]);
  function leaveValuation(navigate: () => void) {
    if (document.querySelector('.finance-paper[data-dirty="true"]') &&
        !window.confirm(locale==="zh"?"当前工具有未保存的修改，放弃修改并离开吗？":"Discard unsaved changes to this tool?")) return;
    if (valuationPanel.current) valuationPanel.current.leave(navigate);
    else navigate();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open], [aria-modal="true"], [role="menu"]')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable) return;
      const map: Record<string, DetailTab> = { "1": "brief", "2": "evidence", "3": "dd", "4": "ic" };
      const next = map[e.key];
      if (next) {
        e.preventDefault();
        leaveValuation(() => switchTab(next,true));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [valuationPanel, switchTab, locale]);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [moduleErrors, setModuleErrors] = useState<string[]>([]);
  const partialErrors = workflowUnavailable ? [...moduleErrors, locale === "zh" ? "尽调" : "DD workflow"] : moduleErrors;
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // One live snapshot for the brief, DD and IC. A late page refresh cannot overwrite a newer edit.
  const reloadWorkflow = useCallback(async () => {
    const version = ++workflowVersion.current;
    try {
      const next = await vcApi.ddWorkflow(dealId);
      if (version !== workflowVersion.current) return false;
      setDdWorkflow(next);
      setWorkflowUnavailable(false);
      return true;
    } catch {
      if (version === workflowVersion.current) setWorkflowUnavailable(true);
      return false;
    }
  }, [dealId]);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setRefreshing(true);
    setLoadError(null);
    const company = vcApi.companyWorkspace(dealId);
    const modules = Promise.allSettled([
      vcApi.materials(dealId),
      vcApi.screeningRuns(dealId),
      vcApi.ddChecklist(dealId),
      vcApi.notes(dealId),
      vcApi.valuation(dealId),
      vcApi.diagnostics(dealId),
      reloadWorkflow(),
    ] as const);
    try {
      const ws = await company;
      if (version !== loadVersion.current) return;
      setData(scopeWorkspace(ws));
      if (!ownerEdited.current) setOwnerInput(ws.deal.owner ?? "");
      const [mats, runs, dd, noteResult, val, diag, workflow] = await modules;
      if (version !== loadVersion.current) return;
      if (mats.status === "fulfilled") setMaterials(mats.value.items);
      if (runs.status === "fulfilled") {
        setActiveRun(runs.value.items.find((r) => r.status === "queued" || r.status === "running") ?? null);
      }
      if (dd.status === "fulfilled") setChecklist(dd.value.items);
      if (noteResult.status === "fulfilled") setNotes(noteResult.value.items);
      if (val.status === "fulfilled") setValuationSummary(val.value.output);
      if (diag.status === "fulfilled") setDiagnosticsSummary(diag.value);
      const names = locale === "zh"
        ? ["材料", "初筛进度", "外部核查", "笔记", "估值", "条款诊断"]
        : ["Materials", "Screening progress", "External DD", "Notes", "Valuation", "Term diagnostics"];
      const failed = [mats, runs, dd, noteResult, val, diag].flatMap((r, i) => r.status === "rejected" ? [names[i]] : []);
      setModuleErrors(failed);
      if (!failed.length && workflow.status === "fulfilled" && workflow.value) setUpdatedAt(Date.now());
    } catch (error) {
      if (version === loadVersion.current) setLoadError({ error });
    } finally {
      if (version === loadVersion.current) setRefreshing(false);
    }
  }, [dealId, locale, reloadWorkflow]);

  useEffect(() => {
    void load();
    return () => { loadVersion.current += 1; workflowVersion.current += 1; };
  }, [load]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (tab === "brief") params.delete("tab");
    else params.set("tab", tab);
    const nextUrl = params.toString() ? `?${params.toString()}` : window.location.pathname;
    window.history.replaceState(null, "", nextUrl);
  }, [tab]);

  useEffect(() => {
    const company = data?.deal.companyName;
    if (!company) return;
    const tabLabel = TAB_TITLES[tab][locale === "zh" ? 0 : 1];
    document.title = `${company} · ${tabLabel} — ProofDeck`;
    return () => { document.title = "ProofDeck — VC Screening & Due Diligence"; };
  }, [data?.deal.companyName, tab, locale]);

  useEffect(() => {
    if (!activeRun) return;
    const timer = window.setInterval(() => {
      void vcApi.screeningRuns(dealId).then(async (res) => {
        const live = res.items.find((r) => r.status === "queued" || r.status === "running") ?? null;
        setActiveRun(live);
        if (!live) {
          await load();
          await onMutated();
        }
      }).catch(() => undefined);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeRun, dealId, load, onMutated]);

  const latestRun = useMemo(() => {
    if (!data) return null;
    return data.runs.find((r) => r.id === data.deal.latestRunId) ?? data.runs[0] ?? null;
  }, [data]);

  const activeEvidence: EvidenceItem | null = useMemo(() => {
    if (!data || !drawerEvidenceId) return null;
    return data.evidence.find((e) => e.id === drawerEvidenceId) ?? null;
  }, [data, drawerEvidenceId]);

  const runExternalDd = async () => {
    const companyLabel = data?.deal.companyName ?? dealId;
    const confirmed = window.confirm(
      locale === "zh"
        ? `隐私提示：外部交叉验证会把「${companyLabel}」的公司名称与赛道发往 DuckDuckGo / GitHub / Wikipedia 等公开第三方检索接口。确认继续吗？`
        : `Privacy notice: External DD sends "${companyLabel}" and its sector to third-party public search services (DuckDuckGo, GitHub, Wikipedia). Continue?`
    );
    if (!confirmed) return;
    setDdBusy(true);
    setStatusMsg(null);
    try {
      const res = await vcApi.runExternalDd(dealId);
      setChecklist(res.checklist);
      setStatusMsg(
        locale === "zh"
          ? `外部公开尽调完成：抓回 ${res.findings.length} 条公开线索（新增 ${res.created} 条，均为未核实），已更新 DD 清单。请逐条核对是否为本公司。`
          : `External DD complete: ${res.findings.length} public leads retrieved (${res.created} new, all unverified). Check each one is about this company.`
      );
      await load();
      await onMutated();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDdBusy(false);
    }
  };

  const runScreening = async () => {
    if (!canScreen || busy || activeRun) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await confirmCurrentMode(runtime,onRuntime,locale);
      await vcApi.analyzeClaims(dealId);
      const { id } = await vcApi.startScreening(dealId);
      const modules = (await vcApi.screeningRuns(dealId)).items.find((r) => r.id === id)?.modules ?? [];
      setStatusMsg(
        modules.length && modules.every((m) => m.reused)
          ? (locale === "zh" ? "材料和标准未变，已沿用上次初筛结果，未调用 AI。" : "Materials and criteria unchanged. Reused the last screening without an AI call.")
          : (locale === "zh" ? "已提交初筛。" : "Screening submitted.")
      );
      await load();
      await onMutated();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFiles = async (files: File[]) => {
    if (!files.length) return;
    if (!(await confirmPdfVisionIfNeeded(files, locale))) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      let repeated = 0;
      for (const file of files) {
        if ((await vcApi.uploadMaterial(dealId, file)).duplicate) repeated += 1;
      }
      await vcApi.analyzeClaims(dealId);
      setStatusMsg(
        locale === "zh"
          ? (repeated < files.length ? `已上传 ${files.length - repeated} 个文件并更新证据与冲突检测。` : "") + (repeated ? `${repeated} 个文件和已有材料内容相同，没有重复添加。` : "")
          : (repeated < files.length ? `Uploaded ${files.length - repeated} file(s) and updated claims/conflicts. ` : "") + (repeated ? `${repeated} file(s) matched existing materials and were not added again.` : "")
      );
      await load();
      await onMutated();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!latestRun || !decisionResult || !decisionReason.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await vcApi.recordDecision(latestRun.id, {
        result: decisionResult,
        reason: decisionReason.trim(),
        promoteToMemory: promoteMemory,
      });
      setDecisionReason("");
      setDecisionResult("");
      setStatusMsg(locale === "zh" ? "合伙人决策已记录到审计日志。" : "Partner decision recorded.");
      await load();
      await onMutated();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const retryWorkspace = () => { void load(); };
  if (!data && loadError) {
    return <LoadFailure error={loadError.error} locale={locale} retry={retryWorkspace} onBack={onBack} />;
  }
  if (!data) {
    return (
      <div className="skeleton-stack" aria-busy="true" aria-label={locale === "zh" ? "正在加载…" : "Loading…"}>
        <div className="skeleton-bar" style={{ width: "36%", height: 26 }} />
        <div className="skeleton-bar" style={{ width: "62%" }} />
        <div className="skeleton-bar" style={{ width: "100%", height: 180 }} />
      </div>
    );
  }

  const deal = data.deal;
  const local=isLocalResult(deal);
  const checkOnly = deal.suggestedResult === "check_only";
  const sourceCount = data.evidence.filter((item) => !item.publicLead && !item.disabledAt).length;
  const canScreen = !checkOnly && materials.some((file) => file.aiProcessingAllowed && file.processingStatus === "ready");
  const showBasis = Boolean(latestRun || data.conflicts.length || deal.redFlags.length);
  const scoredCriteria = latestRun?.criteria.filter((c) => c.rawScore !== null) ?? [];
  const strengths = [...scoredCriteria]
    .filter((c) => (c.rawScore ?? 0) >= 3)
    .sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0) || (b.weightBps ?? 0) - (a.weightBps ?? 0))
    .slice(0, 3);
  const concerns = [...scoredCriteria]
    .filter((c) => (c.rawScore ?? 0) <= 1)
    .sort((a, b) => (a.rawScore ?? 0) - (b.rawScore ?? 0) || (b.weightBps ?? 0) - (a.weightBps ?? 0))
    .slice(0, 4);

  const followUps = [
    ...data.conflicts.map((c) => {
      const mName = metricLabel(c.metricKey, locale === "zh");
      const pName = c.periodLabel === "unspecified" ? (locale === "zh" ? "未注明期间" : "unspecified period") : c.periodLabel;
      const vals = c.members.map((m) => {
        if (m.normalizedValueNumeric == null) return m.claimText.slice(0, 24);
        const unit = m.normalizedUnit ?? "";
        return formatFigure(`${m.normalizedValueNumeric} ${unit}`.trim(), locale === "zh");
      }).join(" vs ");
      return locale === "zh"
        ? `请核实 ${mName}（${pName}）在不同材料中的口径差异：${vals}`
        : `Clarify conflicting ${mName} (${pName}) figures across materials: ${vals}.`;
    }),
    ...new Set(
      (latestRun?.criteria ?? [])
        .filter((c) => c.rawScore === null)
        .flatMap((c) => c.missingInformation.some((m) => /^[a-z0-9_]+$/.test(m))
          ? [locale === "zh" ? `请提供能说明“${c.label}”的材料` : `Please share material on: ${c.label}`]
          : c.missingInformation)
    ),
  ].slice(0, 8);

  const copyQuestions = async () => {
    if (!followUps.length) return;
    await navigator.clipboard.writeText(followUps.map((q, i) => `${i + 1}. ${q}`).join("\n")).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const citationChip = (evId: string) => {
    const ev = data.evidence.find((item) => item.id === evId);
    if (!ev) return null;
    return (
      <button
        key={evId}
        type="button"
        className="cite-chip"
        onClick={() => setDrawerEvidenceId(evId)}
      >
        <FileSearch size={11} />
        {sourceLabel(ev.materialTitle, ev.locationValue)}
      </button>
    );
  };

  const verdictLabel = local && deal.fundFit==="fail" ? (locale==="zh"?"不符合基金条件":"Outside mandate") : local ? (locale==="zh"?"离线核对":"Local checks") : verdictText(locale, deal.suggestedResult);
  const verdictClass =
    deal.suggestedResult === "proceed" || deal.suggestedResult==="watch_requires_review"
      ? "pill-priority"
      : deal.suggestedResult === "reject"
        ? "pill-reject"
        : deal.suggestedResult === "check_only"
          ? "pill-neutral"
          : deal.suggestedResult
          ? "pill-watch"
          : "pill-neutral";

  return (
    <div className="workspace" data-deal-workspace="" data-page={tab}>
      <div className="ws-topbar">
        <button type="button" className="btn-secondary desk-return" aria-label={locale === "zh" ? "返回项目库" : "Back to Deals"} title={locale === "zh" ? "返回项目库" : "Back to Deals"} onClick={() => leaveValuation(onBack)}>
          <ArrowLeft size={14} />
          {locale === "zh" ? "返回项目库" : "Back to Deals"}
        </button>
        <div className="ws-actions">
          <button type="button" aria-label={locale==="zh"?"项目分析":"Analyze deal"} title={locale==="zh"?"项目分析":"Analyze deal"} className="btn-secondary ws-analyze" aria-expanded={copilotOpen && !activeEvidence} onClick={() => setCopilotOpen((v) => !v)}>
            <MessageSquare size={14} />
            {locale === "zh" ? "项目分析" : "Analyze deal"}
          </button>
          <button
            type="button"
            className="btn-secondary"
            title={locale === "zh" ? "刷新" : "Refresh"}
            aria-label={locale === "zh" ? "刷新" : "Refresh"}
            disabled={busy || refreshing}
            onClick={retryWorkspace}
          >
            <RefreshCw size={14} className={refreshing ? "spin" : undefined} />
          </button>
          {!sample && tab === "brief" && canScreen && !activeRun ? (
            <button type="button" className={latestRun ? "btn-secondary" : "btn-primary"} disabled={busy || refreshing} onClick={() => void runScreening()}>
              {runLabel(runtime,Boolean(latestRun),locale)}
            </button>
          ) : null}
        </div>
      </div>

      {/* Live 8-Dimension Screening Progress Strip */}
      {activeRun ? (
        <section className="live-progress" aria-live="polite">
          <div className="live-progress-head">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
              <Loader2 size={14} className="spin" />
              {locale === "zh"
                ? `正在运行 8 维度初筛 (${activeRun.modules.filter((m) => m.status === "completed").length}/${activeRun.modules.length}) · ${activeRun.model}`
                : `Running 8-dimension screening (${activeRun.modules.filter((m) => m.status === "completed").length}/${activeRun.modules.length}) · ${activeRun.model}`}
            </span>
            <button
              type="button"
              className="btn-danger"
              style={{ padding: "4px 10px", fontSize: 12 }}
              onClick={async () => {
                await vcApi.cancelScreening(activeRun.id);
                await load();
              }}
            >
              <X size={12} />
              {locale === "zh" ? "取消" : "Cancel"}
            </button>
          </div>
          <div className="live-modules-grid">
            {activeRun.modules.map((mod) => (
              <div key={mod.id} className={`live-mod is-${mod.status}`}>
                <i />
                <span>{dimensionLabel(mod.dimensionKey, locale)}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Executive Verdict Header */}
      <header className="ws-hero">
        <div className="ws-hero-left">
          <div className="ws-title-row">
            <h1>{deal.companyName}</h1>
            <div className="ws-indicators">
            {(sample || isSample(deal)) && <span className="pill pill-neutral">{locale==="zh"?"示例项目":"Sample"}</span>}
            {(tab==="brief"||tab==="evidence")&&<span className={`pill ${verdictClass}`}>{verdictLabel}</span>}
            </div>
          </div>
          <div className="ws-sub">
            {[
              (deal.roundName || deal.stage) ? stageLabel(deal.roundName || deal.stage, locale === "zh") : null,
              deal.sector,
              deal.geography ? geoLabel(deal.geography, locale === "zh") : null,
            ].filter(Boolean).map((v) => <span key={v}>{v}</span>)}
          </div>
        </div>
      </header>

      {loadError || partialErrors.length > 0 ? (
        <LoadFailure error={loadError?.error} locale={locale} retry={retryWorkspace} onBack={() => leaveValuation(onBack)} updatedAt={updatedAt} partial={loadError ? undefined : partialErrors} />
      ) : null}
      {statusMsg ? <div className="status-toast" role="status" aria-live="polite">{statusMsg}</div> : null}

      <div className="nav-anchor" ref={marker} aria-hidden="true"/>
      <nav ref={dealNav} className="ws-tabs deal-nav" aria-label={locale === "zh" ? "项目导航" : "Deal navigation"}>
        {(["brief", "evidence", "dd", "ic"] as const).map((key, i) => (
          <button
            key={key}
            type="button"
            aria-current={tab === key ? "page" : undefined}
            aria-keyshortcuts={String(i + 1)}
            className={tab === key ? "ws-tab is-active" : "ws-tab"}
            onClick={() => { leaveValuation(() => switchTab(key)); }}
          >
            <span className="deal-label"><span className="ws-shortcut">{i + 1}</span> {TAB_TITLES[key][locale === "zh" ? 0 : 1]}{key === "evidence" ? ` · ${sourceCount}` : ""}</span>
            <span className="deal-label-short">{SHORT_TITLES[key][locale === "zh" ? 0 : 1]}</span>
          </button>
        ))}
        <NavigationMenu<ToolTab>
          compact
          label={locale === "zh" ? "分析工具" : "Tools"}
          current={tab}
          onSelect={key => { if (key !== tab) leaveValuation(() => switchTab(key)); }}
          items={toolItems(locale, latestRun?.criteria.length ?? 0, diagnosticsSummary)}
          hint={locale === "zh" ? "含默认假设的结果仅供试算。" : "Results using defaults are illustrative."}
        />
      </nav>

      {/* TAB 1: ONE-PAGE BRIEF */}
      {tab === "brief" ? (
        <>
        <ProjectBriefSummary
          data={data}
          workflow={ddWorkflow}
          valuation={valuationSummary}
          diagnostics={diagnosticsSummary}
          locale={locale}
          workflowUnavailable={Boolean(loadError || workflowUnavailable)}
          hasMaterials={materials.length > 0 || sourceCount > 0}
          isOffline={local}
          onOpenSources={() => { setEvidenceMode("materials"); switchTab("evidence"); }}
          onOpenDd={(requestKey) => { setFocusDrlQuery(requestKey ?? null); switchTab("dd"); }}
          onOpenValuation={() => switchTab("valuation")}
          onOpenMetric={(metricKey) => {
            setSelectedMetricKey(metricKey);
            setEvidenceMode("metrics");
            setMetricPulseKey((k) => k + 1);
            switchTab("evidence");
          }}
        />
        {showBasis && <details className="brief-basis">
          <summary>{latestRun
            ? (locale === "zh" ? "评分依据与访谈问题" : "Screening rationale & interview questions")
            : (locale === "zh" ? "核对明细与追问" : "Checks & follow-up questions")}</summary>
        <div className={latestRun ? "brief-layout" : "brief-col"}>
          {latestRun ? <div className="brief-col">
            <section className="panel">
              <div className="panel-head">
                <h2>{local ? (locale==="zh"?"八维度证据强度":"Evidence by dimension") : (locale === "zh" ? "八维度能力画像" : "8-Dimension Profile")}</h2>
                <span>{latestRun.rubricStage} v{latestRun.rubricVersion}</span>
              </div>
              <DimensionRadar locale={locale} criteria={latestRun.criteria} />
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{local ? (locale==="zh"?"证据较充分的条目":"Well-supported criteria") : (locale === "zh" ? "核心支持理由（Top 3）" : "Key Strengths (Top 3)")}</h2>
              </div>
              {strengths.length ? (
                <div className="insight-list">
                  {strengths.map((item) => (
                    <article key={item.criterionKey} className="insight-item">
                      <div className="insight-head">
                        <strong>{item.label}</strong>
                        <span className="score-tag is-strong tabular">{item.rawScore}/4</span>{item.rawScore !== null && !item.verified ? <span className="badge-unverified" title={locale === "zh" ? "该分数只依据创始人提供的材料，尚无已核实来源" : "This score rests only on founder-supplied material"}>{locale === "zh" ? "未核实" : "Unverified"}</span> : null}
                      </div>
                      <p>{item.rationale}</p>
                      <div className="cite-row">{item.evidenceIds.slice(0, 2).map(citationChip)}</div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="muted-copy">{locale === "zh" ? "暂无 ≥ 3 分的高分项。" : "No criteria scored 3 or higher."}</p>
              )}
            </section>
          </div> : null}
          <div className="brief-col">
            {data.conflicts.length > 0 ? (
              <section className="panel panel-alert">
                <div className="panel-head">
                  <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--reject-fg)" }}>
                    <AlertTriangle size={15} />
                    {locale === "zh" ? `数据冲突对照 (${data.conflicts.length})` : `Data Conflicts (${data.conflicts.length})`}
                  </h2>
                </div>
                <div className="conflict-stack">
                  {data.conflicts.map((conflict) => {
                    const metricZhMap: Record<string, string> = {
                      customer_count: "客户数量",
                      arr: "ARR",
                      mrr: "MRR",
                      revenue: "收入",
                      gross_margin: "毛利率",
                      nrr: "净留存率 (NRR)",
                    };
                    const kindZhMap: Record<string, string> = {
                      value_mismatch: "数值不一致",
                      period_mismatch: "期间口径差异",
                      unit_mismatch: "单位不一致",
                    };
                    const metricDisplay = locale === "zh"
                      ? (metricZhMap[conflict.metricKey.toLowerCase()] ?? conflict.metricKey.toUpperCase())
                      : conflict.metricKey.toUpperCase();
                    const periodDisplay = conflict.periodLabel === "unspecified"
                      ? (locale === "zh" ? "未注明期间" : "Unspecified period")
                      : conflict.periodLabel;
                    const kindDisplay = locale === "zh"
                      ? (kindZhMap[conflict.conflictKind] ?? conflict.conflictKind)
                      : conflict.conflictKind.replace(/_/g, " ");
                    const existingDrl = ddWorkflow?.requests.find((r) => r.itemKey === `conflict:${conflict.id}`)
                      ?? ddWorkflow?.requests.find((r) => `${r.itemKey} ${r.titleZh} ${r.titleEn}`.toLowerCase().includes(conflict.metricKey.toLowerCase()));
                    const hasDrl = Boolean(existingDrl || conflictDrlSent[conflict.id]);

                    return (
                    <div key={conflict.id} className="conflict-card">
                      <div className="conflict-title">
                        <strong>{metricDisplay} · {periodDisplay}</strong>
                        <span>{kindDisplay}</span>
                      </div>
                      <div className="conflict-diff-grid">
                        {conflict.members.map((m) => {
                          const rawQuote = m.evidence[0]?.quotedText ?? m.claimText;
                          const shortQuote = rawQuote.length > 110 ? `${rawQuote.slice(0, 110)}…` : rawQuote;
                          const formattedVal = m.normalizedValueNumeric != null
                            ? formatFigure(`${m.normalizedValueNumeric} ${m.normalizedUnit ?? ""}`.trim(), locale === "zh")
                            : m.claimText.slice(0, 40);
                          return (
                          <div key={m.id} className="conflict-side">
                            <div className="conflict-val tabular">
                              {formattedVal}
                            </div>
                            <p>{shortQuote}</p>
                            {m.evidence[0] ? citationChip(m.evidence[0].id) : null}
                          </div>
                          );
                        })}
                      </div>
                      <div style={{ marginTop: 8, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--border-rule)", paddingTop: 8 }}>
                        <span className="company-sub" style={{ fontSize: 12 }}>
                          {hasDrl
                            ? (locale === "zh" ? "该冲突已关联 DRL 资料请求，点击直接定位核实。" : "Linked to an existing DRL request — jump straight to verify.")
                            : (locale === "zh" ? "闭环动作：核对原文口径后，直接发给创始人补件。" : "Workflow: verify citations, then request primary breakdown in DRL.")}
                        </span>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          {!publicSite && <button
                            type="button"
                            className="btn-secondary"
                            style={{ fontSize: 12, padding: "4px 8px" }}
                            title={locale === "zh" ? "例如抽取错误（把百分比读成客户数）或不同年度。需写明理由，会留审计记录，可撤销。" : "E.g. a misread figure or different years. A reason is required, audited, and can be undone."}
                            onClick={async () => {
                              const reason = window.prompt(
                                locale === "zh" ? `为什么 ${metricDisplay} 这条冲突是误报？（必填，会进入审计记录）` : `Why is this ${metricDisplay} conflict a false positive? (required, audited)`,
                              );
                              if (!reason?.trim()) return;
                              await vcApi.dismissConflict(conflict.id, reason.trim());
                              await load();
                            }}
                          >
                            {locale === "zh" ? "判为误报" : "Mark false positive"}
                          </button>}
                          {!hasDrl ? (
                            <button
                              type="button"
                              className="btn-secondary"
                              style={{ fontSize: 12, padding: "4px 8px" }}
                              onClick={async () => {
                                const created = await vcApi.ddAddRequest(dealId, {
                                  conflictId: conflict.id,
                                  line: "financial",
                                  priority: "P0",
                                  title:
                                    locale === "zh"
                                      ? `请提供 ${metricDisplay}（${periodDisplay}）口径说明及原始明细（合同/账单/收入拆解）`
                                      : `Provide ${metricDisplay} (${periodDisplay}) definition & primary breakdown`,
                                  purpose:
                                    locale === "zh"
                                      ? `解决材料间 ${metricDisplay} 冲突（${kindDisplay}），核实后同步更新风险登记册与 IC 简报。`
                                      : `Resolve ${metricDisplay} conflict (${kindDisplay}) and update risk register & IC memo.`,
                                });
                                setConflictDrlSent((prev) => ({ ...prev, [conflict.id]: true }));
                                await reloadWorkflow();
                                setFocusDrlQuery(created.itemKey);
                                switchTab("dd");
                              }}
                            >
                              {locale === "zh" ? "一键生成 DRL 补件请求" : "Generate DRL Request"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-primary"
                              style={{ fontSize: 12, padding: "4px 8px" }}
                              onClick={() => {
                                setFocusDrlQuery(existingDrl?.itemKey ?? conflict.metricKey);
                                switchTab("dd");
                              }}
                            >
                              {locale === "zh" ? "去补件清单核实" : "Go to linked request"}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {deal.redFlags.length || concerns.length ? <section className="panel">
              <div className="panel-head">
                <h2>{locale === "zh" ? "风险与低分警示" : "Red Flags & Low Scores"}</h2>
              </div>
              {deal.redFlags.length > 0 ? (
                <ul className="flag-list">
                  {deal.redFlags.slice(0, 5).map((flag) => (
                    <li key={flag}>{flag}</li>
                  ))}
                </ul>
              ) : null}
              {concerns.length > 0 ? (
                <div className="insight-list" style={{ marginTop: deal.redFlags.length ? 12 : 0 }}>
                  {concerns.map((item) => (
                    <article key={item.criterionKey} className="insight-item">
                      <div className="insight-head">
                        <strong>{item.label}</strong>
                        <span className="score-tag is-weak tabular">{item.rawScore}/4</span>{item.rawScore !== null && !item.verified ? <span className="badge-unverified" title={locale === "zh" ? "该分数只依据创始人提供的材料，尚无已核实来源" : "This score rests only on founder-supplied material"}>{locale === "zh" ? "未核实" : "Unverified"}</span> : null}
                      </div>
                      <p>{item.rationale}</p>
                      <div className="cite-row">{item.evidenceIds.slice(0, 1).map(citationChip)}</div>
                    </article>
                  ))}
                </div>
              ) : null}
            </section> : null}

            {followUps.length > 0 ? <section className="panel">
              <div className="panel-head">
                <h2>
                  {locale === "zh"
                    ? `${outsideEarlyTemplate(deal) ? "尽调核对追问清单" : "创始人访谈追问清单"} (${followUps.length})`
                    : `${outsideEarlyTemplate(deal) ? "Diligence Verification Questions" : "Founder interview questions"} (${followUps.length})`}
                </h2>
                <button type="button" className="btn-secondary" onClick={() => void copyQuestions()}>
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? (locale === "zh" ? "已复制" : "Copied") : (locale === "zh" ? "复制清单" : "Copy list")}
                </button>
              </div>
              <ol className="question-list">
                {followUps.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ol>
            </section> : null}
          </div>
        </div>
        </details>}
        </>
      ) : null}

      {/* TAB 2: 8-DIMENSION RUBRIC MATRIX */}
      {tab === "matrix" && latestRun ? (
        <RubricMatrixPanel
          locale={locale}
          run={latestRun}
          evidenceMap={new Map(data.evidence.map((e) => [e.id, e]))}
          onOpenEvidence={(id) => setDrawerEvidenceId(id)}
          runText={runLabel(runtime,true,locale)} onRunScreening={sample ? undefined : () => void runScreening()}
          busy={busy || !canScreen || Boolean(activeRun)}
        />
      ) : null}
      {tab === "matrix" && !latestRun && !refreshing ? (
        <p className="muted-copy">{locale === "zh" ? "本项目暂无适用的初筛评分。" : "No applicable screening score for this deal."}</p>
      ) : null}

      {/* TAB 2: EVIDENCE VERIFICATION (By Metric vs By Material) */}
      {tab === "evidence" ? (() => {
        const primaryEvidence = data.evidence.filter((e) => !e.publicLead && !e.disabledAt);
        const outOfEarly = outsideEarlyTemplate(deal);
        const rawGroups: Array<{ key: string; labelZh: string; labelEn: string; items: EvidenceItem[] }> = [
          { key: "arr", labelZh: outOfEarly ? "营业收入与规模" : "ARR / 营收规模", labelEn: outOfEarly ? "Revenue & Scale" : "ARR & Revenue", items: primaryEvidence.filter((e) => /\bARR\b|\bMRR\b|年化|营收|收入|revenue/i.test(e.quotedText)) },
          { key: "retention", labelZh: "留存率 / 流失率", labelEn: "NRR & Churn", items: primaryEvidence.filter((e) => /\bNRR\b|留存|流失|churn|retention|续费/i.test(e.quotedText)) },
          { key: "customers", labelZh: "客户数与客单价", labelEn: "Customers & ACV", items: primaryEvidence.filter((e) => /客户|customer|client|\bACV\b|付费|签约/i.test(e.quotedText)) },
          { key: "margin", labelZh: "毛利率与盈利", labelEn: "Margins & EBITDA", items: primaryEvidence.filter((e) => /毛利|margin|\bEBITDA\b|净利|成本|亏损/i.test(e.quotedText)) },
          { key: "funding", labelZh: "估值、融资与现金", labelEn: "Valuation & Cash", items: primaryEvidence.filter((e) => /估值|融资|现金|跑道|pre-?money|valuation|burn|runway|轮/i.test(e.quotedText)) },
        ];
        const metricGroups = rawGroups.filter((g) => !outOfEarly || g.items.length > 0 || g.key !== "retention");
        const matchedIds = new Set(metricGroups.flatMap((g) => g.items.map((i) => i.id)));
        metricGroups.push({
          key: "other",
          labelZh: "团队、产品与其他",
          labelEn: "Team, Product & Other",
          items: primaryEvidence.filter((e) => !matchedIds.has(e.id)),
        });
        const activeGroup = metricGroups.find((g) => g.key === selectedMetricKey) ?? metricGroups[0];
        const verifiedIn=(items:EvidenceItem[])=>items.filter(i=>i.evidenceType==="verified_fact" || i.evidenceType==="external_evidence").length;
        // A single BP paragraph can contain ARR and customers. Match the selected measure before marking its value.
        const metricKeys:Record<string,string[]>={
          arr:["revenue","arr","mrr"],customers:["customer_count","acv"],retention:["nrr","net_revenue_retention","churn"],
          margin:["gross_margin","ebitda"],funding:["cash_balance","pre_money","runway"]
        };
        const highlights=new Map<string,Set<string>>();
        if(!workflowUnavailable)for(const subject of ddWorkflow?.judgment??[]){
          if(!subject.open||!metricKeys[activeGroup?.key]?.includes(subject.metricKey?.toLowerCase()??""))continue;
          for(const source of subject.sources){
            if(!source.evidenceId||source.value==null)continue;
            const values=highlights.get(source.evidenceId)??new Set<string>();
            values.add(String(source.value));
            highlights.set(source.evidenceId,values);
          }
        }
        return (
          <>
            <div className="source-toolbar">
              <h2><i aria-hidden="true">02</i>{locale==="zh"?"原文核实":"Source review"}</h2>
              <div className="ws-tabs" role="tablist" style={{ margin: 0 }}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={evidenceMode === "metrics"}
                  className={`ws-tab ${evidenceMode === "metrics" ? "is-active" : ""}`}
                  onClick={() => setEvidenceMode("metrics")}
                >
                  {locale === "zh" ? "按指标核实" : "Verify by metric"}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={evidenceMode === "materials"}
                  className={`ws-tab ${evidenceMode === "materials" ? "is-active" : ""}`}
                  onClick={() => setEvidenceMode("materials")}
                >
                  {locale === "zh" ? `按材料阅读 (${materials.length})` : `By material (${materials.length})`}
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || Boolean(sample)}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <Upload size={14} />
                  {locale === "zh" ? "上传材料" : "Upload files"}
                </button>
              </div>
              <input
                ref={uploadInputRef}
                className="hidden-input"
                type="file"
                multiple
                accept=".pdf,.pptx,.docx,.xlsx,.csv,.md,.txt"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void handleUploadFiles(files);
                }}
              />
            </div>

            {evidenceMode === "metrics" ? (
              <div className="brief-layout evidence-layout panel-reveal">
                <section className="panel metrics-index">
                  <div className="panel-head" style={{ marginBottom: 10 }}>
                    <h2>{locale === "zh" ? "按指标查原文" : "Metrics to verify"}</h2>
                  </div>
                  <select className="metric-select" value={activeGroup.key}
                    onChange={event=>setSelectedMetricKey(event.target.value)}
                    aria-label={locale==="zh"?"按指标查原文":"Metrics to verify"}>
                    {metricGroups.map(g=>{
                      const count=verifiedIn(g.items);
                      return <option key={g.key} value={g.key}>{locale==="zh"
                        ? `${g.labelZh}　已核实 ${count}/${g.items.length}`
                        : `${g.labelEn} · ${count}/${g.items.length} verified`}</option>
                    })}
                  </select>
                  <div className="metric-choices" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {metricGroups.map((g) => {
                      const verifiedCnt=verifiedIn(g.items);
                      const isActive = g.key === activeGroup.key;
                      return (
                        <button
                          key={g.key}
                          type="button"
                          onClick={() => setSelectedMetricKey(g.key)}
                          className="ws-metric-choice"
                          aria-pressed={isActive}
                        >
                          <span>{locale === "zh" ? g.labelZh : g.labelEn}</span>
                          <span className="tabular">
                            {verifiedCnt}/{g.items.length}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section key={`${activeGroup.key}-${metricPulseKey}`} className={`panel ${metricPulseKey > 0 ? "focus-pulse" : ""}`}>
                  <div className="panel-head">
                    <h2>{locale === "zh" ? `${activeGroup.labelZh} · 原文出处 (${activeGroup.items.length})` : `${activeGroup.labelEn} · Sources (${activeGroup.items.length})`}</h2>
                    <span className="muted-copy" style={{ fontSize: 12 }}>
                      {locale === "zh" ? "点击条目查看原文" : "Click any item to inspect & verify"}
                    </span>
                  </div>
                  {activeGroup.items.length === 0 ? (
                    <div className="empty-state" style={{ padding: "28px 16px" }}>
                      <h3>{locale === "zh" ? "未找到该指标的原文" : "No quotes found for this metric"}</h3>
                      <p>{locale === "zh" ? "可在「冲突与补件」整理补件清单。" : "Prepare a request under Conflicts & requests."}</p>
                    </div>
                  ) : (
                    <div className="ev-list stagger-list">
                      {activeGroup.items.map((ev) => {
                        const matches=highlights.get(ev.id);
                        const text=decodeEntities(ev.quotedText);
                        const excerpt=text.slice(0,180);
                        const isVerified = ev.evidenceType === "verified_fact" || ev.evidenceType === "external_evidence";
                        const isPublicFiling = !isVerified && isPublicFilingTitle(ev.materialTitle);
                        return (
                          <button
                            key={ev.id}
                            type="button"
                            className="ev-row"
                            onClick={() => setDrawerEvidenceId(ev.id)}
                          >
                            <div className="ev-row-meta">
                              <span>{sourceLabel(ev.materialTitle, ev.locationValue,locale==="zh")}</span>
                              <span className={`pill ${isVerified || isPublicFiling ? "pill-proceed" : "pill-neutral"}`} style={{ fontSize: 12 }}>
                                {isVerified
                                  ? (locale === "zh" ? "已核实" : "Verified")
                                  : isPublicFiling
                                    ? (locale === "zh" ? "公开披露" : "Public filing")
                                    : (locale === "zh" ? "创始人自述" : "Founder stated")}
                              </span>
                            </div>
                            <p>{matches?.size===1 ? markedFigure(excerpt,[...matches][0]):excerpt}{text.length > 180 ? "…" : ""}</p>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              <div className="brief-layout panel-reveal">
                <section className="panel">
                  <div className="panel-head">
                    <h2>{locale === "zh" ? "原始材料库" : "Uploaded Materials"}</h2>
                  </div>

                  <div className="mat-list">
                    {materials.map((m) => (
                      <div key={m.id} className="mat-row">
                        <div className="mat-info">
                          <FileSpreadsheet size={16} color="var(--accent-cobalt)" />
                          <div>
                            <strong>{m.title}</strong>
                            <div className="company-sub">
                              {materialMeta(m.currentVersion, m.materialType, m.processingStatus, locale === "zh")}
                            </div>
                          </div>
                        </div>
                        {publicSite ? <a className="btn-secondary" href={"/cases/" + encodeURIComponent(m.title)} target="_blank" rel="noopener noreferrer">PDF ↗</a> :
                        <label className="mat-toggle" title={locale === "zh" ? "允许该文件参与后续离线核对和 AI 初筛" : "Include in local checks and AI screening"}>
                          <input
                            type="checkbox"
                            checked={m.aiProcessingAllowed}
                            onChange={async (e) => {
                              await vcApi.updateMaterialRights(m.id, {
                                rightsClass: m.rightsClass,
                                aiProcessingAllowed: e.target.checked,
                                storageAllowed: m.storageAllowed,
                                reason: "Updated in web materials tab",
                              });
                              await load();
                            }}
                          />
                          {locale === "zh" ? "纳入初筛" : "Use for screening"}
                        </label>}
                      </div>
                    ))}
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <h2>{locale === "zh" ? `全部项目材料原文 (${primaryEvidence.length})` : `Project Material Quotes (${primaryEvidence.length})`}</h2>
                  </div>
                  <div className="ev-list">
                    {primaryEvidence.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        className="ev-row"
                        onClick={() => setDrawerEvidenceId(ev.id)}
                      >
                        <div className="ev-row-meta">
                          <span>{sourceLabel(ev.materialTitle, ev.locationValue,locale==="zh")}</span>
                          {ev.disabledAt ? <span className="pill pill-reject">{locale === "zh" ? "已禁用" : "Disabled"}</span> : null}
                        </div>
                        <p>{decodeEntities(ev.quotedText).slice(0, 140)}{ev.quotedText.length > 140 ? "…" : ""}</p>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            )}
          </>
        );
      })() : null}

      {/* EXTERNAL PUBLIC LEADS (Unverified until human confirmation) */}
      {tab === "evidence" ? (
        <div className="brief-layout" style={{ marginTop: 16 }}>
          <section className="panel">
            <div className="panel-head">
              <h2>{locale === "zh" ? "待评估公开线索（未核实）" : "Public Web Leads (Unverified)"}</h2>
              <button type="button" className="btn-secondary" disabled={ddBusy || Boolean(sample) || Boolean(import.meta.env?.PD_WEB)} onClick={() => void runExternalDd()}>
                {ddBusy ? <Loader2 size={14} className="spin" /> : <Globe size={14} />}
                {ddBusy ? (locale === "zh" ? "检索公开线索…" : "Searching…") : (locale === "zh" ? "查找公开来源" : "Find public sources")}
              </button>
            </div>
            {data.evidence.filter((e) => e.publicLead).length === 0 ? (
              <div className="empty-state" style={{ padding: "32px 16px" }}>
                <h3>{locale === "zh" ? "尚未采集公开线索" : "No public leads collected yet"}</h3>
                <p>
                  {locale === "zh"
                    ? "点击「查找公开来源」，检索官网、竞品格局、GitHub 与公开报道，作为待核实的公开线索保存。搜索结果可能属于同名公司，未经人工核实前不会参与评分。"
                    : "Search public web, competitor and GitHub leads with source URLs. Results may concern a same-named company and are never treated as verified facts until reviewed."}
                </p>
              </div>
            ) : (
              <div className="ev-list">
                {data.evidence
                  .filter((e) => e.publicLead)
                  .map((ev) => (
                    <article key={ev.id} className="ev-row" style={{ cursor: "default" }}>
                      <div className="ev-row-meta">
                        <span className="pill pill-watch" style={{ fontSize: 12 }}>
                          {locale === "zh" ? "公开线索（未核实）" : "Public lead (unverified)"}
                        </span>
                        {ev.locationValue.startsWith("http") ? (
                          <a
                            href={ev.locationValue}
                            target="_blank"
                            rel="noreferrer"
                            style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--accent-cobalt)", textDecoration: "none" }}
                          >
                            {new URL(ev.locationValue).hostname}
                            <ExternalLink size={11} />
                          </a>
                        ) : (
                          <span>{ev.locationValue}</span>
                        )}
                      </div>
                      <p style={{ margin: "6px 0 8px", color: "var(--ink-primary)" }}>{decodeEntities(ev.quotedText)}</p>
                      <button type="button" className="cite-chip" onClick={() => setDrawerEvidenceId(ev.id)}>
                        <FileSearch size={11} />
                        {locale === "zh" ? "在原文抽屉中查看 / 核实" : "Inspect in drawer"}
                      </button>
                    </article>
                  ))}
              </div>
            )}
          </section>

          <details className="panel" style={{ padding: "12px 18px" }}>
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13, color: "var(--ink-muted)" }}>
              {locale === "zh" ? `机构尽调覆盖清单（${checklist.filter((c) => c.status === "covered").length}/${checklist.length} 项已覆盖 · 仅供核对）` : `Institutional DD coverage checklist (${checklist.filter((c) => c.status === "covered").length}/${checklist.length} covered)`}
            </summary>
          <section className="panel">
            <div className="panel-head">
              <h2>{locale === "zh" ? "机构尽调清单" : "Institutional DD Checklist"}</h2>
              <span className="tabular">
                {checklist.filter((c) => c.status === "covered").length}/{checklist.length}{" "}
                {locale === "zh" ? "项已覆盖" : "covered"}
              </span>
            </div>
            <div className="table-wrap" style={{ marginTop: 0 }}>
              <table className="triage-table">
                <thead>
                  <tr>
                    <th style={{ width: 64 }}>{locale === "zh" ? "优先级" : "Prio"}</th>
                    <th>{locale === "zh" ? "尽调项" : "Item"}</th>
                    <th style={{ width: 92 }}>{locale === "zh" ? "状态" : "Status"}</th>
                  </tr>
                </thead>
                <tbody>
                  {checklist.map((item) => {
                    const wsZh: Record<string, string> = {
                      financial: "财务",
                      commercial: "商业",
                      technology: "技术",
                      team: "团队",
                      legal: "法律",
                    };
                    const itemZh: Record<string, string> = {
                      "fin-qoe": "收入质量与经常性/一次性拆解",
                      "fin-burn": "月度现金消耗、现金跑道与资本效率",
                      "com-retention": "客户分月留存（NRR / 流失率）与集中度",
                      "com-competition": "独立竞争格局定位与市场对标",
                      "tech-arch": outsideEarlyTemplate(deal) ? "BOM 成本、量产良率与供应链风险" : "技术架构、模型/数据壁垒与交付稳定性",
                      "team-bg": "创始人与市场匹配度及核心高管背调",
                      "legal-ip": "知识产权归属、公司架构与监管合规",
                      "ext-verify": "外部公开报道与竞品交叉核验",
                    };
                    const noteZh = item.id === "ext-verify"
                      ? (item.status === "covered" ? "已采集公开线索（未核实），引用前需逐条对照一手来源确认。" : "可在「待评估公开线索」中查找公开来源。")
                      : item.status === "red_flag"
                        ? "材料间存在数据冲突，需核对原始合同或账目。"
                        : item.status === "covered"
                          ? "当前材料已有提及，上会前建议补充一手凭证核实。"
                          : "当前资料室未覆盖，建议加入补件清单。";
                    return (
                    <tr key={item.id}>
                      <td>
                        <span className={`pill ${item.priority === "P0" ? "pill-reject" : "pill-neutral"}`}>
                          {item.priority}
                        </span>
                      </td>
                      <td>
                        <strong style={{ fontSize: 13 }}>{locale === "zh" ? (itemZh[item.id] ?? item.item) : item.item}</strong>
                        <div className="company-sub">
                          {locale === "zh" ? `${wsZh[item.workstream] ?? item.workstream} · ${noteZh}` : `${item.workstream.toUpperCase()} · ${item.note}`}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`pill ${
                            item.status === "covered"
                              ? "pill-proceed"
                              : item.status === "red_flag"
                                ? "pill-reject"
                                : "pill-watch"
                          }`}
                        >
                          {item.status === "covered"
                            ? locale === "zh" ? "已覆盖" : "Covered"
                            : item.status === "red_flag"
                              ? locale === "zh" ? "红旗冲突" : "Red Flag"
                              : locale === "zh" ? "待补料" : "Missing"}
                        </span>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          </details>
        </div>
      ) : null}

      {reviewTab && <div className="review-mount" hidden={tab!=="dd"&&tab!=="ic"} {...reviewProps}>
        <DdWorkflowPanel
          key={dealId}
          dealId={dealId}
          locale={locale}
          view={reviewTab}
          workflow={ddWorkflow}
          workflowUnavailable={workflowUnavailable}
          reloadWorkflow={reloadWorkflow}
          focusDrlQuery={focusDrlQuery}
          onOpenTool={(tool) => switchTab(tool)}
          onOpenSources={() => { setEvidenceMode("materials"); switchTab("evidence"); }}
          onOpenDd={(key?: string) => switchTab("dd", false, key)}
          onOpenIc={(key?: string) => switchTab("ic", false, key)}
          screen={verdictLabel}
          mandate={checkOnly ? "checks" : deal.fundFit==="fail" ? "outside" : "standard"}
          inspectEvidence={id => {
            if (data.evidence.some(row => row.id === id)) { setDrawerEvidenceId(id); return true; }
            return false;
          }}
          onExport={(latestRun || sourceCount > 0) && !workflowUnavailable ? () => setMemoOpen(true) : undefined}
        />
      </div>}

      {tab === "ic" ? (
        <details id="ic-discussion" className="proof-discussion">
          <summary>{locale==="zh"?"决策与讨论":"Decision & discussion"}<span>{locale==="zh"?`${notes.length} 条笔记`:`${notes.length} notes`}</span></summary>
          <div className="brief-layout ic-discussion">
          <div className="brief-col">
            <section className="panel">
              <div className="panel-head">
                <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <UserCheck size={15} />
                  {locale === "zh" ? "项目负责人" : "Deal Owner"}
                </h2>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  value={ownerInput}
                  disabled={busy}
                  onChange={(e) => { ownerEdited.current = true; setOwnerInput(e.target.value); }}
                  placeholder={locale === "zh" ? "例如：Alex (Partner) / 张三" : "e.g. Alex (Partner)"}
                  style={{ flex: 1, padding: "8px 10px", border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await vcApi.updateOwner(dealId, ownerInput.trim() || null);
                      ownerEdited.current = false;
                      setStatusMsg(locale === "zh" ? "项目负责人已更新。" : "Deal owner updated.");
                      await load();
                      await onMutated();
                    } catch (err) {
                      setStatusMsg(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {locale === "zh" ? "保存" : "Save"}
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Gavel size={15} />
                  {locale === "zh" ? "记录合伙人最终决策" : "Record Partner Decision"}
                </h2>
              </div>
              {publicSite ? <p className="muted-copy">{locale === "zh" ? "示例不会保存正式决策，可在下方试写讨论笔记。" : "Use the notes below to explore a decision. Official approvals are available in the full workspace."}</p> : checkOnly ? (
                <p className="muted-copy">{locale === "zh" ? "仅核对项目不使用初筛决策表。" : "The screening decision form does not apply to check-only deals."}</p>
              ) : !latestRun ? (
                <p className="muted-copy">{locale === "zh" ? "请先完成一次初筛。" : "Complete a screening run first."}</p>
              ) : (
                <form onSubmit={(e) => void submitDecision(e)} className="decision-form">
                  <div className="decision-options">
                    {(
                      [
                        ["proceed", locale === "zh" ? "推进" : "Proceed"],
                        ["watch", locale === "zh" ? "观察" : "Watch"],
                        ["reject", locale === "zh" ? "拒绝" : "Reject"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`decision-opt ${decisionResult === val ? `is-${val}` : ""}`}
                        onClick={() => setDecisionResult(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="form-field" style={{ marginTop: 14 }}>
                    <label>{locale === "zh" ? "核心判断理由（必填，写入审计日志）" : "Decision rationale (required, audited)"}</label>
                    <textarea
                      rows={3}
                      value={decisionReason}
                      onChange={(e) => setDecisionReason(e.target.value)}
                      placeholder={locale === "zh" ? "例如：客户留存和工业落地壁垒强，安排下周合伙人终面。" : "Which findings support your decision?"}
                      required
                    />
                  </div>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={promoteMemory}
                      onChange={(e) => setPromoteMemory(e.target.checked)}
                    />
                    {locale === "zh" ? "同步生成「机构记忆候选」，供后续相似项目参考" : "Create candidate Institutional Memory for future similar deals"}
                  </label>

                  <div style={{ marginTop: 16 }}>
                    <button type="submit" className="btn-primary" disabled={busy || !decisionResult || !decisionReason.trim()}>
                      {locale === "zh" ? (decisionResult ? "保存合伙人决策" : "请先选择决策结论") : (decisionResult ? "Save partner decision" : "Select a decision first")}
                    </button>
                  </div>
                </form>
              )}
            </section>
          </div>

          <section className="panel">
            <div className="panel-head">
              <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <MessageSquare size={15} />
                {locale === "zh" ? `合伙人笔记与讨论 (${notes.length})` : `Founder Read & IC Notes (${notes.length})`}
              </h2>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!noteText.trim()) return;
                setBusy(true);
                try {
                  await vcApi.addNote(dealId, { author: noteAuthor.trim() || "GP", text: noteText.trim(), tag: noteTag });
                  setNoteText(current => current === noteText ? "" : current);
                  await load();
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
                }
              }}
              style={{ marginBottom: 16 }}
            >
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
                <input
                  value={noteAuthor}
                  onChange={(e) => setNoteAuthor(e.target.value)}
                  placeholder={locale === "zh" ? "记录人（如 GP / Associate）" : "Author"}
                  style={{ padding: "7px 10px", border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
                />
                <select
                  value={noteTag}
                  onChange={(e) => setNoteTag(e.target.value)}
                  style={{ padding: "7px 10px", border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)", background: "#fff" }}
                >
                  <option value="founder_read">{locale === "zh" ? "看人 / 创始人印象" : "Founder Read"}</option>
                  <option value="reference">{locale === "zh" ? "背调 / 客户反馈" : "Reference Check"}</option>
                  <option value="ic_debate">{locale === "zh" ? "IC 争议点" : "IC Debate"}</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder={locale === "zh" ? "记录 BP 里写不出的东西：创始人学习速度、面对质疑的坦诚度、客户背调原话…" : "Capture what the deck can't show: founder grit, reference quotes, IC pushback…"}
                style={{ width: "100%", padding: 10, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
              />
              <div style={{ marginTop: 8, display: "flex", justifyContent: "flex-end" }}>
                <button type="submit" className="btn-primary" disabled={busy || !noteText.trim()}>
                  {locale === "zh" ? "发布笔记" : "Post note"}
                </button>
              </div>
            </form>

            {notes.length === 0 ? (
              <p className="muted-copy">{locale === "zh" ? "还没有团队看人笔记。建议初见创始人后 10 分钟内记下真实体感。" : "No partner notes yet."}</p>
            ) : (
              <div className="insight-list">
                {notes.map((n) => (
                  <article key={n.id} className="insight-item">
                    <div className="insight-head">
                      <strong>{n.author}</strong>
                      <span className="pill pill-neutral" style={{ fontSize: 12 }}>{noteTagLabel(n.tag, locale === "zh")}</span>
                    </div>
                    <p style={{ color: "var(--ink-primary)" }}>{n.text}</p>
                    <div className="company-sub">{new Date(n.createdAt).toLocaleString()}</div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
        </details>
      ) : null}

      <ModuleBoundary zh={locale==="zh"} view={tab}>
      <Suspense fallback={<div className="panel" style={{ padding: 24, color: "var(--ink-secondary)" }}>{locale === "zh" ? "正在加载工具模块…" : "Loading module…"}</div>}>
        {tab === "strategy" ? <DecisionPortfolioPanel dealId={dealId} locale={locale} /> : null}

        {tab === "valuation" ? (
          <ValuationPanel ref={valuationPanel} dealId={dealId} locale={locale} version={data} onBack={() => leaveValuation(onBack)} onInspectEvidence={setDrawerEvidenceId} onUpdated={(out) => setValuationSummary(out)} onOpenDd={() => leaveValuation(() => switchTab("dd"))} onMaterialsChanged={() => void load()} />
        ) : null}

        {tab === "waterfall" ? (
          <WaterfallDiagnosticsPanel
            onOpenReview={() => switchTab("dd")}
            judgments={workflowUnavailable ? undefined : ddWorkflow?.judgment}
            dealId={dealId}
            locale={locale}
            onBack={onBack}
            evidence={data.evidence}
            onOpenValuation={() => switchTab("valuation")}
            onInspectEvidence={(evId) => setDrawerEvidenceId(evId)}
            onDiagnosticsLoaded={(d) => setDiagnosticsSummary(d)}
          />
        ) : null}

        {tab === "forensics" ? (
          <FinancialForensicsPanel dealId={dealId} locale={locale} onBack={onBack}
            onOpenValuation={()=>switchTab("valuation")}
            onOpenSources={()=>{setEvidenceMode("materials");switchTab("evidence")}} />
        ) : null}

        {memoOpen && ddWorkflow && (latestRun || sourceCount > 0) ? (
          <IcMemoModal
            ddWorkflow={ddWorkflow}
            locale={locale}
            data={data}
            run={latestRun ?? null}
            valuation={valuationSummary}
            diagnostics={diagnosticsSummary}
            onClose={() => setMemoOpen(false)}
          />
        ) : null}
      </Suspense>
      </ModuleBoundary>

      <EvidenceDrawer
        locale={locale}
        item={activeEvidence}
        onClose={() => setDrawerEvidenceId(null)}
        onUpdated={async () => {
          await load();
          await onMutated();
        }}
      />

      <CopilotDrawer
        key={deal.id + ":" + materials.map(m => m.id + "/" + m.currentVersion + "/" + m.aiProcessingAllowed).join(",")}
        open={copilotOpen && !activeEvidence}
        onEvidence={setDrawerEvidenceId}
        evidence={data.evidence}
        locale={locale}
        dealIds={[deal.id]}
        companyNames={[deal.companyName]}
        onClose={() => setCopilotOpen(false)}
        onApplied={async () => {
          await load();
          await onMutated();
        }}
      />
    </div>
  );
}

// Outside the demo path (upload → key figures & sources → conflicts → requests → IC memo).
// Still reachable, but labelled Beta: their outputs are not treated as conclusions.
function toolItems(locale: Locale, criteriaCount: number, diagnostics: DealDiagnosticsReportDto | null) {
  const zh = locale === "zh";
  const alerts = diagnostics ? diagnostics.summaryCounts.termSheetCritical + diagnostics.summaryCounts.impossibleCount : 0;
  const items: { key: ToolTab; label: string; note?: string }[] = [];
  if (criteriaCount) items.push({
    key: "matrix", label: zh ? "初筛依据" : "Screening basis",
    note: zh ? `${criteriaCount} 项` : `${criteriaCount} criteria`,
  });
  items.push(
    { key: "valuation", label: zh ? "估值与敏感性" : "Valuation & sensitivity" },
    { key: "forensics", label: zh ? "财务穿透" : "Financial forensics" },
    { key: "waterfall", label: zh ? "条款与回报" : "Terms & returns", note: alerts ? (zh ? `${alerts} 项待核查` : `${alerts} to review`) : undefined },
    { key: "strategy", label: zh ? "概率树与决策偏差" : "Probability tree & bias check" },
  );
  return items;
}
