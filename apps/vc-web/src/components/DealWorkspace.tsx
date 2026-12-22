import { ModelStrip } from "./ModelStrip";
import { screeningDisplay, type ScreeningMode } from "../screening-display";
import { metricEvidence } from "../metric-evidence";
import {AiReview,SavedReviews} from "./AiReview";
import type {RuntimeConfigDto} from "../api";
import { inDemo, financeDocument, ukDemo, webTrial } from "../case-mode";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileDown,
  FileSearch,
  FileSpreadsheet,
  Gavel,
  Globe,
  Loader2,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Upload,
  UserCheck,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useActor } from "../actor";
import { importMaterials, importMessage, incompleteImport, validateMaterials, type ImportResult } from "../material-import";
import { confirmPdfVisionIfNeeded } from "../privacy";
import {
  ApiRequestError,
  computeRankingScore,
  convictionTier,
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
import type { Locale } from "../i18n";
import { DimensionRadar, dimensionLabel } from "./DimensionRadar";
import { CopilotDrawer } from "./CopilotDrawer";
import { RecurringRevenue } from "./RecurringRevenue";
import { EvidenceList } from "./EvidenceList";
import { EvidenceDrawer } from "./EvidenceDrawer";
import type { ValuationPanelHandle } from "./ValuationPanel";
import { isUnavailableDemoCase, LoadFailure } from "./LoadFailure";
import { SlidingTabContainer } from "./MotionPrimitives";
import { DdWorkflowPanel } from "./DdWorkflowPanel";
import { ProjectBriefSummary } from "./ProjectBriefSummary";
import { RubricMatrixPanel } from "./RubricMatrixPanel";
import { criterionLabel, formatNativeMoney, decodeEntities, formatFigure, geoLabel, materialMeta, metricLabel, noteTagLabel, sourceLabel, stageLabel } from "../text";
import { conflictSummary } from "../judgment-display";
import { outsideEarlyTemplate } from "../stage-scope";
import { dashboardDealView, isOfflineScreen } from "../brief-priorities";
import { chequeGrounded } from "../transaction-display";

const ValuationPanel = lazy(() => import("./ValuationPanel").then((m) => ({ default: m.ValuationPanel })));
const WaterfallDiagnosticsPanel = lazy(() => import("./WaterfallDiagnosticsPanel").then((m) => ({ default: m.WaterfallDiagnosticsPanel })));
const FinancialForensicsPanel = lazy(() => import("./FinancialForensicsPanel").then((m) => ({ default: m.FinancialForensicsPanel })));
const DecisionPortfolioPanel = lazy(() => import("./DecisionPortfolioPanel").then((m) => ({ default: m.DecisionPortfolioPanel })));
const IcMemoModal = lazy(() => import("./IcMemoModal").then((m) => ({ default: m.IcMemoModal })));

// Primary: the four things the user is doing. On demand: calculations opened when a question needs them. Parked: advanced.
type DetailTab = "brief" | "evidence" | "dd" | "ic" | "matrix" | "valuation" | "waterfall" | "forensics" | "strategy";
type ToolTab = "matrix" | "valuation" | "waterfall" | "forensics" | "strategy";

interface DealWorkspaceProps {
  locale: Locale;
  dealId: string;
  initialTab?: DetailTab;
  initialImport?: ImportResult;
  onBack: () => void;
  onReopenDemo?: () => void;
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
  brief: ["简报", "Brief"],
  evidence: ["证据", "Evidence"],
  dd: ["尽调", "Due diligence"],
  ic: ["上会", "IC"],
  matrix: ["初筛依据", "Rubric"],
  valuation: ["估值", "Valuation"],
  waterfall: ["条款与回报", "Waterfall"],
  forensics: ["财务穿透", "Forensics"],
  strategy: ["概率决策树", "Decision tree"],
};

function readInitialTab(): DetailTab {
  const param = new URLSearchParams(window.location.search).get("tab");
  return param && (VALID_TABS as readonly string[]).includes(param) ? (param as DetailTab) : "brief";
}

// Compare the original, independently sourced values. Only compare amounts
// for the same period and unit, without choosing a winner or estimating FX.
function demoArr(data: CompanyWorkspace) {
  const diff=data.conflicts.find(c=>c.metricKey==="arr" && c.periodLabel==="2026-11");
  if(!diff)return null;
  const term=(name:string)=>diff.members.find(m=>m.normalizedUnit===(ukDemo?"GBP/year":"USD/year")
    && m.normalizedValueNumeric!=null && m.evidence[0]?.materialTitle===name);
  const founder=term(ukDemo?"Brackenfield-Seed.pdf":"Chengchuan-Seed.pdf");
  const finance=term(financeDocument);
  if(!founder||!finance)return null;
  const gap=Math.abs(founder.normalizedValueNumeric!-finance.normalizedValueNumeric!);
  const exact=(n:number)=>(ukDemo?"£":"$")+n.toLocaleString("en-GB");
  return {founder,finance,gap,exact,delta:exact(gap)};
}

function ArrComparison({ data, inspect, zh }: { zh:boolean; data: CompanyWorkspace; inspect: (id: string)=>void }) {
  const comparison=demoArr(data);
  if(!comparison)return null;
  const {founder,finance,gap,exact}=comparison;
  return <section className="uk-compare" aria-label={zh?"11 月 ARR 口径核对":"November ARR reconciliation"}>
    {[founder,finance].map((m,i) => <button key={m.id} type="button" onClick={()=>inspect(m.evidence[0]!.id)}>
      <span>{zh ? (i?"已匹配签约合同":"创始人年化口径") : i ? "Matched to contracts" : "Founder’s annualised figure"}</span>
      <strong>{exact(m.normalizedValueNumeric!)}</strong>
      <small>{zh ? (i?"财务说明":"路演材料") : i ? "Finance note" : "Seed deck"} · p.{m.evidence[0]!.locationValue} ↗</small>
    </button>)}
    <div><span>{zh?"11 月待核差额":"November ARR to reconcile"}</span><strong>{exact(gap)}</strong>
    <small>{zh?"上会前逐户核对合同编号。":"Request missing contract references before committee review."}</small></div>
  </section>;
}

export function DealWorkspace({ locale, dealId, initialTab, initialImport, onBack, onReopenDemo, onMutated }: DealWorkspaceProps) {
  const [data, setData] = useState<CompanyWorkspace | null>(null);
  const [materials, setMaterials] = useState<MaterialItem[]>([]);
  const [tab, setTab] = useState<DetailTab>(() => initialTab ?? readInitialTab());
  const [evidenceMode, setEvidenceMode] = useState<"metrics" | "materials">(initialImport && incompleteImport(initialImport) ? "materials" : "metrics");
  const [selectedMetricKey, setSelectedMetricKey] = useState<string>("arr");
  const [metricPulseKey, setMetricPulseKey] = useState<number>(0);
  const [drawerEvidenceId, setDrawerEvidenceId] = useState<string | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [shownMode, setShownMode] = useState<ScreeningMode>();
  const shownRevision = shownMode?.revision;
  const modePending = !webTrial && !inDemo && !shownRevision;
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(initialImport);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [decisionResult, setDecisionResult] = useState<"proceed" | "watch" | "reject" | "">("");
  const [decisionReason, setDecisionReason] = useState("");
  const [promoteMemory, setPromoteMemory] = useState(false);
  const [question,setQuestion] = useState<string|null>(null);
  const [savedQuestion,setSavedQuestion] = useState<string|null>(null);
  const [questionReady,setQuestionReady] = useState(false);
  const [savingQuestion,setSavingQuestion] = useState(false);
  const [questionError,setQuestionError] = useState(false);
  const [newerDraft,setNewerDraft] = useState<{draft:string|null}|null>(null);
  const [questionRetry,retryQuestion] = useState(0);
  useEffect(()=>{
    let current=true;
    setQuestion(null); setSavedQuestion(null); setQuestionReady(false); setQuestionError(false); setNewerDraft(null);
    vcApi.followup(dealId).then(({draft})=>{
      if(current){setQuestion(draft);setSavedQuestion(draft);setQuestionReady(true)}
    }).catch(()=>{if(current)setQuestionError(true)});
    return ()=>{current=false};
  },[dealId,questionRetry]);
  const [memoOpen, setMemoOpen] = useState(false);
  const [checklist, setChecklist] = useState<DdChecklistItemDto[]>([]);
  const [notes, setNotes] = useState<PartnerNote[]>([]);
  const [actor] = useActor(locale === "zh");
  const [ownerInput, setOwnerInput] = useState("");
  const [noteAuthor, setNoteAuthor] = useState(actor);
  useEffect(() => { setNoteAuthor(actor); }, [actor]);
  const [noteTag, setNoteTag] = useState("founder_read");
  const [noteText, setNoteText] = useState("");
  const [ddBusy, setDdBusy] = useState(false);
  const [ddWorkflow, setDdWorkflow] = useState<DdWorkflowDto | null>(null);
  const [focusDrlQuery, setFocusDrlQuery] = useState<string | null>(null);
  const [conflictDrlSent, setConflictDrlSent] = useState<Record<string, boolean>>({});
  const [valuationSummary, setValuationSummary] = useState<ValuationOutputDto | null>(null);
  const [diagnosticsSummary, setDiagnosticsSummary] = useState<DealDiagnosticsReportDto | null>(null);
  const [staleProgress, setStaleProgress] = useState(false);
  const [blockedRun,setBlockedRun]=useState<{deal:string;changed:boolean}|null>(null);
  const [activeRun, setActiveRun] = useState<{ id: string; status: string; model: string; modules: Array<{ id: string; dimensionKey: string; status: string; errorMessage: string | null }> } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const loadVersion = useRef(0);
  const loading = useRef<AbortController | null>(null);
  const valuationPanel = useRef<ValuationPanelHandle>(null);
  function leaveValuation(navigate: () => void) {
    if (valuationPanel.current) valuationPanel.current.leave(navigate);
    else navigate();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable) return;
      const map: Record<string, DetailTab> = { "1": "brief", "2": "evidence", "3": "dd", "4": "ic" };
      const next = map[e.key];
      if (next) {
        e.preventDefault();
        if (valuationPanel.current) valuationPanel.current.leave(() => setTab(next));
        else setTab(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [savingRights, setSavingRights] = useState<string | null>(null);
  const [partialErrors, setPartialErrors] = useState<string[]>([]);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const incompleteReview = Boolean(loadError) || partialErrors.length > 0;

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setRefreshing(true);
    setLoadError(null);
    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    try {
      const view = await vcApi.overview(dealId, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (version !== loadVersion.current) return;
      const ws = view.workspace;
      setData({ ...ws, deal: dashboardDealView(ws.deal) });
      setOwnerInput(ws.deal.owner ?? "");
      setMaterials(view.materials?.items ?? []);
      const runs = view["screening-runs"]?.items ?? [];
      const newest = runs[0];
      const blocked = newest?.modules.find(m => ["vc_screening_evidence_changed","vc_screening_business_mismatch"].includes(m.errorCode??""));
      setBlockedRun(newest?.status==="failed" && blocked ? {deal:dealId,changed:blocked.errorCode==="vc_screening_evidence_changed"} : null);
      setActiveRun(runs.find(r => r.status === "queued" || r.status === "running") ?? null);
      setChecklist(view["dd-checklist"]?.items ?? []);
      setNotes(view.notes?.items ?? []);
      setValuationSummary(view.valuation?.output ?? null);
      setDiagnosticsSummary(view.diagnostics);
      setDdWorkflow(view["dd-workflow"]);
      const names: Record<string, [string, string]> = {
        materials: ["材料", "Materials"], "screening-runs": ["初筛进度", "Screening progress"],
        "dd-checklist": ["外部核查", "External DD"], notes: ["笔记", "Notes"],
        valuation: ["估值", "Valuation"], diagnostics: ["条款诊断", "Term diagnostics"],
        "dd-workflow": ["尽调", "DD workflow"],
      };
      const failed = view.failed.map(key => names[key]?.[locale === "zh" ? 0 : 1] ?? key);
      setPartialErrors(failed);
      if (!failed.length) setUpdatedAt(Date.now());
    } catch (error) {
      if (version === loadVersion.current) setLoadError({ error });
    } finally {
      if (version === loadVersion.current) setRefreshing(false);
    }
  }, [dealId, locale]);

  useEffect(() => {
    void load();
    return () => { loadVersion.current += 1; loading.current?.abort(); };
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
    const runId = activeRun?.id;
    setStaleProgress(false);
    if (!runId) return;
    let live = true;
    let timer: number;
    const poll = async () => {
      try {
        // Wait for each response before scheduling another. The full run history
        // and all other workspace panels only need refreshing when this run ends.
        const run = await vcApi.screeningRun(runId);
        if (!live) return;
        if (run.id !== runId || run.dealId !== dealId) throw new Error("Unexpected run");
        setStaleProgress(false);
        if (run.status === "queued" || run.status === "running") {
          setActiveRun(run);
          timer = window.setTimeout(poll, 1200);
          return;
        }
        setActiveRun(null);
        await Promise.all([load(),onMutated()]);
      } catch {
        if (!live) return;
        setStaleProgress(true);
        timer = window.setTimeout(poll, 4000);
      }
    };
    timer = window.setTimeout(poll, 1200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [activeRun?.id, dealId, load, onMutated, locale]);

  const latestRun = useMemo(() => {
    if (!data || blockedRun?.deal===dealId) return null;
    return data.runs.find((r) => r.id === data.deal.latestRunId && r.status === "completed") ?? null;
  }, [data,blockedRun,dealId]);

  // A decision applies to the exact result that the operator reviewed.
  useEffect(() => {
    setDecisionResult("");
    setPromoteMemory(false);
    setDecisionReason("");
    setMemoOpen(false);
  }, [dealId, latestRun?.id, actor]);

  const activeEvidence: EvidenceItem | null = useMemo(() => {
    if (!data || !drawerEvidenceId) return null;
    return data.evidence.find((e) => e.id === drawerEvidenceId) ?? null;
  }, [data, drawerEvidenceId]);

  useEffect(()=>{
    const url=new URL(location.href);
    if(!ukDemo||url.searchParams.get("source")!=="nov")return;
    const point=data?.mrrHistory?.find(p=>p.period==="2026-11");
    if(!point)return;
    setDrawerEvidenceId(point.evidenceId);
    url.searchParams.delete("source");
    history.replaceState(null,"",url)
  },[data]);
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
      setTab("evidence");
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
    if (modePending || busy || activeRun || (data && outsideEarlyTemplate(data.deal))) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await vcApi.analyzeClaims(dealId);
      const { id } = await vcApi.startScreening(dealId, shownRevision ? {revision: shownRevision} : undefined);
      const { modules } = await vcApi.screeningRun(id);
      setStatusMsg(
        modules.length && modules.every((m) => m.reused)
          ? (locale === "zh" ? "初筛用到的材料和评分标准都没变，沿用上次的初筛结果，没有再调用 AI。人工核实结论以「上会」页为准。" : "The materials and rubric used for screening did not change, so the last result was kept. No AI call was made. See IC for analyst conclusions.")
          : null
      );
      await load();
      await onMutated();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addFinanceNote = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await vcApi.addDemoFinance(dealId);
      await load();
      setSelectedMetricKey("arr");
      setEvidenceMode("metrics");
      setMetricPulseKey(k => k + 1);
      setTab("evidence");
    } catch {
      setStatusMsg(locale === "zh" ? webTrial?"无法加入财务说明，请重新打开演示。":"无法添加财务说明。请检查服务状态，或点击顶部「打开独立离线案例」。" : "Reload the demo and try adding the note again.");
    } finally { setBusy(false); }
  };

  const [batch,setBatch]=useState<{rt:RuntimeConfigDto;files:File[];replaceFailedId?:string}|null>(null)
  const handleUploadFiles = async (files: File[], replaceFailedId?: string, reviewed?:string) => {
    if (!files.length || busy) return;
    const issue = validateMaterials(files, locale === "zh");
    setReceipt(undefined);
    setStatusMsg(null);
    if (issue) { setStatusMsg(issue); return; }
    setBusy(true);
    try {
      let revision: string | undefined;
      if(!webTrial&&!inDemo){
        const rt=await vcApi.runtimeConfig()
        if (!rt.revision) throw Error("missing_revision");
        revision = rt.revision;
        if(reviewed&&rt.revision!==reviewed){setStatusMsg(locale==="zh"?"配置已更改，请重试。":"Settings changed. Try again.");return}
        if(!reviewed&&rt.hasApiKey&&rt.provider!=="local"){
          if(files.length>40){setStatusMsg(locale==="zh"?"每批最多 40 份。":"Choose up to 40 files.");return}
          setBatch({rt,files,replaceFailedId});return
        }
      }
      if (!reviewed&&!(await confirmPdfVisionIfNeeded(files, locale))) return;
      const result = await importMaterials(vcApi, dealId, files, false, undefined, replaceFailedId, revision);
      setReceipt(result);
      if (incompleteImport(result)) setEvidenceMode("materials");
      await load();
      await onMutated();
    } catch {
      setStatusMsg(locale === "zh" ? "请刷新页面核对材料库。" : "Refresh to check the material library.");
    } finally {
      setBusy(false);
    }
  };

  const submitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || activeRun || refreshing || incompleteReview || !latestRun || !decisionResult || !decisionReason.trim()) return;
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
      setPromoteMemory(false);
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
  if (loadError && (!data || (onReopenDemo && isUnavailableDemoCase(loadError.error)))) {
    return <LoadFailure error={loadError.error} locale={locale} retry={retryWorkspace} onBack={onBack} onReopenDemo={onReopenDemo} />;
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

  const zh = locale === "zh";
  const hasFinance = inDemo && materials.some(m=>m.title===financeDocument);
  const novemberPoint = data.mrrHistory?.find(p=>p.period==="2026-11");
  const comparison = hasFinance ? demoArr(data) : null;
  const gapOpen = !!comparison;
  const defaultDraft = comparison ? (zh
    ? "请按客户列明 11 月尚未匹配的 "+comparison.delta+" 年化订阅收入，并提供对应的合同编号及续签记录。"
    : "Could you reconcile the "+comparison.delta+" November ARR gap by account and share the signed renewals?") : "";
  const editedDraft = question ?? defaultDraft;
  const previewQuestion = async () => {
    if (!questionReady || savingQuestion || newerDraft) return;
    setSavingQuestion(true);
    try {
      const {draft}=await vcApi.saveFollowup(dealId,editedDraft.trim(),savedQuestion);
      setQuestion(draft);setSavedQuestion(draft);setQuestionError(false);setMemoOpen(true);
    } catch (error) {
      if(error instanceof ApiRequestError && error.code==="vc_followup_stale"){
        try {
          setNewerDraft(await vcApi.followup(dealId));
          setQuestionError(false);
        } catch {setQuestionError(true)}
      } else setQuestionError(true);
    } finally {setSavingQuestion(false)}
  };
  const deal = data.deal;
  const rank = computeRankingScore(deal);
  const primaryEvidence = data.evidence.filter((e) => !e.publicLead && !e.disabledAt);
  const failedFiles = materials.filter(m => m.processingStatus === "failed");
  const primaryFileCount = new Set(primaryEvidence.map((item) => item.materialId)).size;
  const screening = screeningDisplay(shownMode, latestRun, zh);
  const evidenceOnly = !latestRun || screening.offlineResult || deal.screeningScore == null || deal.suggestedResult === "check_only";
  const scoredCriteria = evidenceOnly ? [] : latestRun.criteria.filter((c) => c.rawScore !== null);
  const strengths = [...scoredCriteria]
    .filter((c) => (c.rawScore ?? 0) >= 3)
    .sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0) || (b.weightBps ?? 0) - (a.weightBps ?? 0))
    .slice(0, 3);
  const concerns = [...scoredCriteria]
    .filter((c) => (c.rawScore ?? 0) <= 1)
    .sort((a, b) => (a.rawScore ?? 0) - (b.rawScore ?? 0) || (b.weightBps ?? 0) - (a.weightBps ?? 0))
    .slice(0, 4);

  const followUps = [
    ...(savedQuestion ? [savedQuestion] : []),
    ...data.conflicts.map((c) => {
      const mName = metricLabel(c.metricKey, locale === "zh");
      const pName = c.periodLabel === "unspecified" ? (locale === "zh" ? "未注明期间" : "unspecified period") : c.periodLabel;
      const vals = conflictSummary(c, locale === "zh", false, locale === "zh" ? " 与 " : " vs ");
      return locale === "zh"
        ? `请核实 ${mName}（${pName}）在不同材料中的口径差异：${vals}`
        : `Clarify conflicting ${mName} (${pName}) figures across materials: ${vals}.`;
    }),
    ...new Set(
      (outsideEarlyTemplate(deal) ? [] : latestRun?.criteria ?? [])
        .filter((c) => c.rawScore === null)
        .flatMap((c) => c.missingInformation.some((m) => /^[a-z0-9_]+$/.test(m) || (!zh && /[\u3400-\u9fff]/.test(m)))
          ? [locale === "zh" ? `请提供能说明“${criterionLabel(c.label, true)}”的材料` : `Please share supporting materials for ${criterionLabel(c.label,false)}.`]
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

  const verdictLabel =
    deal.suggestedResult === "proceed"
      ? locale === "zh" ? "推进" : "Proceed"
      : deal.suggestedResult === "watch_requires_review"
        ? locale === "zh" ? "待复核" : "Review"
        : deal.suggestedResult === "watch"
          ? locale === "zh" ? "观察" : "Watch"
          : deal.suggestedResult === "reject"
            ? isOfflineScreen(deal.model) ? (locale === "zh" ? "基金条件不匹配" : "Mandate mismatch") : locale === "zh" ? "拒绝" : "Reject"
            : deal.suggestedResult === "check_only"
              ? locale === "zh" ? "仅抽取与核对" : "Evidence review"
              : locale === "zh" ? "待初筛" : "Pending";

  const verdictClass =
    deal.suggestedResult === "proceed"
      ? "pill-proceed"
      : deal.suggestedResult === "reject"
        ? "pill-reject"
        : deal.suggestedResult === "check_only"
          ? "pill-neutral"
          : deal.suggestedResult
          ? "pill-watch"
          : "pill-neutral";

  return (
    <div className={"workspace"+(gapOpen&&tab==="evidence"?" has-gap":"")} data-personal-deal={!webTrial && !inDemo ? "true" : undefined}>
      {!webTrial&&!inDemo&&<ModelStrip zh={zh} locked={busy||!!activeRun||!!batch||ddBusy} onMode={setShownMode}/>}
      <div className="ws-topbar">
        <button type="button" className="btn-secondary" onClick={() => leaveValuation(onBack)}>
          <ArrowLeft size={14} />
          {locale === "zh" ? "返回项目库" : "Back to Deals"}
        </button>
        <div className="ws-actions">
          <button type="button" className="btn-secondary" onClick={() => setCopilotOpen((v) => !v)}>
            <MessageSquare size={14} />
            {locale === "zh" ? "项目分析" : "Analyze deal"}
          </button>
          {!webTrial && !inDemo && <button type="button" className="btn-secondary" disabled={ddBusy} onClick={() => void runExternalDd()}>
            {ddBusy ? <Loader2 size={14} className="spin" /> : <Globe size={14} />}
            {ddBusy ? (locale === "zh" ? "检索公开线索…" : "Searching web…") : (locale === "zh" ? "查找公开来源" : "Find public sources")}
          </button>}
          {(
            <button type="button" className="btn-secondary" disabled={!questionReady || savingQuestion || (!latestRun && data.evidence.length === 0)} title={latestRun || data.evidence.length > 0 ? undefined : locale === "zh" ? "请先上传材料或运行初筛" : "Upload materials or run screening first"} onClick={() => question!==null && question!==savedQuestion ? void previewQuestion() : setMemoOpen(true)}>
              <FileDown size={14} />
              {locale === "zh" ? "导出 IC 简报" : "Export IC Memo"}
            </button>
          )}
          <button type="button" className="btn-secondary" disabled={busy || refreshing} onClick={retryWorkspace}>
            <RefreshCw size={14} />
            {locale === "zh" ? "刷新" : "Refresh"}
          </button>
          {!inDemo && <button type="button" className="btn-primary" disabled={modePending || busy || Boolean(activeRun) || outsideEarlyTemplate(deal)} title={outsideEarlyTemplate(deal) ? (locale === "zh" ? "这个项目不套早期评分模板：可以抽数、看原文和做补件，不跑评分" : "Outside the early-stage templates: extract, read sources and request documents; no scoring") : undefined} onClick={() => void runScreening()}>
            {activeRun ? <Loader2 size={14} className="spin" /> : shownMode && shownMode.provider !== "local" ? <Sparkles size={14} /> : <FileSearch size={14} />}
            {activeRun ? (zh ? "初筛中…" : "Screening…") : outsideEarlyTemplate(deal) ? (zh ? "不适用初筛" : "Outside scope") : screening.action}
          </button>}
        </div>
      </div>

      {blockedRun?.deal===dealId && !activeRun && <p role="alert" className="copilot-error">
        {blockedRun.changed
          ? (locale==="zh" ? "初筛期间材料发生变化，已暂停评分。请核对最新材料后重新初筛。" : "Evidence changed during screening. Scoring was paused. Check the updated material before screening again.")
          : (locale==="zh" ? "初筛结论与材料的业务口径不符，本次未生成评分。请先核对原文。" : "Screening statements conflict with the source. No new score was issued. Review the original evidence.")}
      </p>}

      {/* Live 8-Dimension Screening Progress Strip */}
      {activeRun ? (
        <section className="live-progress" aria-live="polite">
          <div className="live-progress-head">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
              <Loader2 size={14} className="spin" />
              {locale === "zh"
                ? `正在运行 8 维度初筛 (${activeRun.modules.filter((m) => m.status === "completed").length}/${activeRun.modules.length})`
                : `Running 8-dimension screening (${activeRun.modules.filter((m) => m.status === "completed").length}/${activeRun.modules.length})`}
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
          {staleProgress && <p role="status">{locale === "zh"
            ? "进度暂时无法更新，正在重试。无需重复提交。"
            : "Progress is temporarily unavailable. Retrying the status check."}</p>}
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
            <span className={`pill ${verdictClass}`}>{verdictLabel}</span>
            {!evidenceOnly && (deal.spikes?.length ?? 0) > 0 ? (
              <span className="pill pill-spike">
                {locale === "zh"
                  ? `${deal.spikes!.length} 项相对优势`
                  : `${deal.spikes!.length} Key Strength${deal.spikes!.length > 1 ? "s" : ""}`}
              </span>
            ) : null}
          </div>
          <div className="ws-sub">
            {[
              (deal.roundName || deal.stage) ? stageLabel(deal.roundName || deal.stage, locale === "zh") : null,
              deal.sector,
              deal.geography ? geoLabel(deal.geography, locale === "zh") : null,
            ].filter(Boolean).map((v) => <span key={v}>{v}</span>)}
            {valuationSummary && chequeGrounded(valuationSummary) ? (
              <span>
                {locale === "zh" ? "本基金拟投 " : "Proposed cheque "}
                {formatNativeMoney(valuationSummary.investmentAmount * 1e6, valuationSummary.currency, locale === "zh")}
              </span>
            ) : null}
          </div>
          {!inDemo && screening.source && !outsideEarlyTemplate(deal) && (
            <p className="ws-reason" role="status" style={{ overflowWrap: "anywhere" }}>
              <strong>{zh ? "当前结果来自" : "Result from "}{screening.source}</strong>
              {activeRun ? (zh ? " · 新结果完成后更新" : " · Update in progress")
                : screening.note ? " · " + screening.note : null}
            </p>
          )}
          {deal.suggestionReason && <p className="ws-reason">{deal.suggestionReason}</p>}
        </div>

        {tab !== "brief" ? (
          <div className="ws-hero-metrics">
            {evidenceOnly ? (
              <>
                <div>
                  <span>{locale === "zh" ? "原文来源" : "Source files"}</span>
                  <strong className="tabular">{primaryFileCount}</strong>
                </div>
                <div>
                  <span>{locale === "zh" ? "原文片段" : "Excerpts"}</span>
                  <strong className="tabular">{primaryEvidence.length}</strong>
                </div>
              </>
            ) : (
              <>
                <div>
                  <span>{locale === "zh" ? "综合评级" : "Tier"}</span>
                  <strong className="tabular">{convictionTier(deal.screeningScore).tier}</strong>
                </div>
                <div>
                  <span>{locale === "zh" ? "排序指数" : "Rank"}</span>
                  <strong className={`tabular ${rank < 0 ? "is-neg" : ""}`}>
                    {deal.screeningScore === null ? "—" : Math.round(rank)}
                  </strong>
                </div>
              </>
            )}
            <div>
              <span>{locale === "zh" ? "引用覆盖率" : "Citation coverage"}</span>
              <strong className="tabular">{deal.evidenceCoverage === null ? "—" : `${Math.round(deal.evidenceCoverage)}%`}</strong>
            </div>
            {!evidenceOnly && deal.scoredCoverage != null && <div>
              <span>{zh ? "可评分权重" : "Scored weight"}</span>
              <strong className="tabular">{Math.round(deal.scoredCoverage)}%</strong>
            </div>}
            <div>
              <span>{locale === "zh" ? "基金匹配" : "Fit"}</span>
              <strong className={deal.fundFit === "fail" ? "is-neg" : ""}>
                {deal.fundFit === "pass"
                  ? locale === "zh" ? "匹配" : "Pass"
                  : deal.fundFit === "fail"
                    ? locale === "zh" ? "不匹配" : "Mismatch"
                    : deal.fundFit === "out_of_scope"
                      ? locale === "zh" ? "不套早期模板" : "Outside template"
                      : locale === "zh" ? "未确认" : "Unconfirmed"}
              </strong>
            </div>
          </div>
        ) : null}
      </header>

      {loadError || partialErrors.length > 0 ? (
        <LoadFailure error={loadError?.error} locale={locale} retry={retryWorkspace} onBack={onBack} updatedAt={updatedAt} partial={loadError ? undefined : partialErrors} />
      ) : null}
      {failedFiles.length > 0 && !receipt?.unreadable.length && (
        <div className="banner-error import-issue" role="alert">
          <span>{locale === "zh" ? "有 " + failedFiles.length + " 份材料解析失败，核对结果不完整。" : "Unreadable files: " + failedFiles.length + ". Review is incomplete."}</span>
          <button type="button" className="btn-secondary" onClick={() => leaveValuation(() => { setEvidenceMode("materials"); setTab("evidence"); })}>
            {locale === "zh" ? "查看失败材料" : "Review failed files"}
          </button>
        </div>
      )}
      {batch&&<AiReview key={dealId} batch={batch} zh={locale==="zh"} close={()=>setBatch(null)} target={deal} attach={files=>handleUploadFiles(files,batch.replaceFailedId,batch.rt.revision)}/>}
      {!!data.importReviews?.length&&<SavedReviews items={data.importReviews} zh={locale==="zh"}/>}
      {receipt && (
        <div className={incompleteImport(receipt) ? "banner-error import-issue" : "status-toast import-issue"} role={incompleteImport(receipt) ? "alert" : "status"}>
          <span>{importMessage(receipt, locale === "zh")}</span>
          <button type="button" className="icon-btn" aria-label={locale === "zh" ? "关闭导入提示" : "Dismiss import message"} onClick={() => setReceipt(undefined)}>×</button>
        </div>
      )}
      {statusMsg ? <div className="status-toast" role="status" aria-live="polite">{statusMsg}</div> : null}

      {/* Workspace Sub-Navigation with Spring-Physics Sliding Indicator */}
      <SlidingTabContainer activeKey={tab} variant="underline" className="ws-tabs" role="tablist" style={{ flexWrap: "wrap", overflow: "visible", alignItems: "center" }}>
        {(
          [
            ["brief", locale === "zh" ? "1 关键数字" : "1 Key figures"],
            ["evidence", locale === "zh" ? `2 原文 · ${primaryEvidence.length} 个片段` : `2 Sources · ${primaryEvidence.length} ${primaryEvidence.length === 1 ? "excerpt" : "excerpts"}`],
            ["dd", locale === "zh" ? "3 冲突与补件" : "3 Conflicts & requests"],
            ["ic", locale === "zh" ? "4 IC 简报" : "4 IC memo"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            data-active={tab === key ? "true" : undefined}
            className={`ws-tab ${tab === key ? "is-active" : ""}`}
            style={{ whiteSpace: "nowrap", flexShrink: 0 }}
            onClick={() => { if (key !== tab) leaveValuation(() => setTab(key)); }}
          >
            {label}
          </button>
        ))}
        <ToolsMenu locale={locale} active={(["matrix", "valuation", "waterfall", "forensics", "strategy"] as const).find((t) => t === tab) ?? null}
          termsAlert={diagnosticsSummary ? diagnosticsSummary.summaryCounts.termSheetCritical + diagnosticsSummary.summaryCounts.impossibleCount + (diagnosticsSummary.summaryCounts.reconcileCount ?? 0) : 0}
          criteriaCount={outsideEarlyTemplate(deal) ? 0 : latestRun?.criteria.length ?? 0}
          onOpen={(t) => { if (t !== tab) leaveValuation(() => setTab(t)); }} />
      </SlidingTabContainer>

      {inDemo && (tab === "brief" || tab === "evidence") && (
        hasFinance ? <>
          <ArrComparison data={data} zh={zh} inspect={setDrawerEvidenceId}/>
          <section className="demo-path" aria-label={zh ? "核对收入" : "Review revenue"}>
            <p>{gapOpen
              ? (zh ? "财务说明只计入能匹配合同的订阅。请按客户核对差额，回款情况仍待确认。" : "Finance matched only subscriptions with contract references. Reconcile the remaining accounts and check receipts separately.")
              : (zh ? "已加入财务说明。请核对两份材料及补件记录。" : "Finance note added. Check both documents and the outstanding requests.")}</p>
            <button type="button" className="btn-secondary" onClick={()=>setTab("dd")}>{zh?"查看补件":"Review requests"}</button>
          </section>
        </> : <section className="demo-path" aria-label={zh?"案例操作":"Demo actions"}>
          <p>{zh?"先核对 11 月的月度经常性收入，再加入财务说明，对比两份材料的年化口径。":"Check November MRR in the deck, then add the finance note to compare the two ARR figures."}</p>
          {novemberPoint && <button type="button" className="btn-secondary" onClick={()=>setDrawerEvidenceId(novemberPoint.evidenceId)}>{zh?"查看第 2 页":"View deck · p.2"}</button>}
          <button type="button" className="btn-primary" disabled={busy || refreshing} onClick={()=>void addFinanceNote()}>{zh?"加入财务说明":"Add finance note"}</button>
        </section>
      )}
      {(tab === "dd" || tab === "ic" || (gapOpen && tab === "evidence")) && (
        <section className="followup">
          <label htmlFor="founder-question">{zh?"给创始人的补件追问":"Follow-up for the founder"} <small>{zh?"草稿 · 不会发送":"Draft · Nothing is sent"}</small></label>
          <textarea id="founder-question" value={editedDraft} rows={2} maxLength={2000} disabled={!questionReady || savingQuestion}
            placeholder={zh?"写下尚待核实的问题…":"What do you still need to verify?"} onChange={e=>setQuestion(e.target.value)}/>
          {newerDraft ? <div className="question-update" role="alert">
            <strong>{zh?"另一窗口已修改追问。你的文字仍在上方。":"Another window changed this question. Your draft is still above."}</strong>
            <p>{newerDraft.draft || (zh?"最新版本已清空追问。":"The latest draft is empty.")}</p>
            <div><button className="btn-secondary" onClick={()=>{
              setQuestion(newerDraft.draft);setSavedQuestion(newerDraft.draft);setNewerDraft(null);
            }}>{zh?"采用最新版本":"Use latest draft"}</button>
            <button className="btn-secondary" onClick={()=>{
              setSavedQuestion(newerDraft.draft);setNewerDraft(null);
            }}>{zh?"继续编辑我的版本":"Keep editing my draft"}</button></div>
          </div> : <div><span role="status">{questionError ? (zh?"追问读取或保存失败，请重试。":"Could not read or save. Please retry.") :
            savedQuestion===editedDraft && editedDraft ? (zh?"已保存到该项目":"Saved to this deal") :
            (zh?"保存后会写入简报。":"Save to include this question in the memo.")}</span>
            {questionError&&!questionReady ? <button className="btn-secondary" onClick={()=>retryQuestion(n=>n+1)}>{zh?"重新读取":"Retry"}</button> :
            <button className="btn-primary" disabled={!questionReady||savingQuestion||(!editedDraft.trim()&&!savedQuestion)} onClick={previewQuestion}>
              {savingQuestion?"…":zh?"保存并预览简报":"Save & preview memo"}</button>}</div>}
        </section>)}
      {/* TAB 1: ONE-PAGE BRIEF */}
      {tab === "brief" ? (
        <>
        <RecurringRevenue points={data.mrrHistory} zh={locale === "zh"} onInspect={setDrawerEvidenceId} />
        <ProjectBriefSummary
          data={data}
          workflow={ddWorkflow}
          valuation={valuationSummary}
          diagnostics={diagnosticsSummary}
          locale={locale}
          verdict={verdictLabel}
          onOpenDd={(requestKey) => { setFocusDrlQuery(requestKey ?? null); setTab("dd"); }}
          onRequestCheck={!inDemo && !webTrial ? async check => {
            const item = await vcApi.ddAddRequest(dealId, { line:check.line, reviewKey:check.itemKey,
              title:zh ? check.askZh : check.askEn });
            await load();
            return item.itemKey;
          } : undefined}
          onOpenValuation={() => setTab("valuation")}
          onInspect={setDrawerEvidenceId}
          onOpenMetric={(metricKey) => {
            setSelectedMetricKey(metricKey);
            setEvidenceMode("metrics");
            setMetricPulseKey((k) => k + 1);
            setTab("evidence");
          }}
        />
        <details>
        <summary style={{ cursor: "pointer", marginBottom: 12 }}>{evidenceOnly
          ? (locale === "zh" ? "展开材料差异与核实问题" : "View discrepancies and follow-up questions")
          : (locale === "zh" ? "展开评分依据、原文冲突与访谈问题" : "Show score evidence, conflicts and interview questions")}</summary>
        <div className="brief-layout" style={evidenceOnly ? { gridTemplateColumns: "1fr" } : undefined}>
          {/* Left: 8-Dimension Radar + Strengths */}
          {!evidenceOnly && <div className="brief-col">
            {latestRun ? (
              <section className="panel">
                <div className="panel-head">
                  <h2>{locale === "zh" ? "八维度能力画像" : "8-Dimension Profile"}</h2>
                  <span>{latestRun.rubricStage} v{latestRun.rubricVersion}</span>
                </div>
                <DimensionRadar locale={locale} criteria={latestRun.criteria} />
              </section>
            ) : null}

            <section className="panel">
              <div className="panel-head">
                <h2>{locale === "zh" ? "核心支持理由（Top 3）" : "Key Strengths (Top 3)"}</h2>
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
          </div>}

          {/* Right: Conflicts + Red Flags + Killer Questions */}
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
                        <span className="company-sub" style={{ fontSize: 11 }}>
                          {hasDrl
                            ? (locale === "zh" ? "该冲突已关联 DRL 资料请求，点击直接定位核实。" : "Linked to an existing DRL request — jump straight to verify.")
                            : (locale === "zh" ? "闭环动作：核对原文口径后，直接发给创始人补件。" : "Workflow: verify citations, then request primary breakdown in DRL.")}
                        </span>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ fontSize: 11, padding: "4px 8px" }}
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
                          </button>
                          {!hasDrl ? (
                            <button
                              type="button"
                              className="btn-secondary"
                              style={{ fontSize: 11, padding: "4px 8px" }}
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
                                const wf = await vcApi.ddWorkflow(dealId).catch(() => null);
                                if (wf) setDdWorkflow(wf);
                                setFocusDrlQuery(created.itemKey);
                                setTab("dd");
                              }}
                            >
                              {locale === "zh" ? "一键生成 DRL 补件请求" : "Generate DRL Request"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-primary"
                              style={{ fontSize: 11, padding: "4px 8px" }}
                              onClick={() => {
                                setFocusDrlQuery(existingDrl?.itemKey ?? conflict.metricKey);
                                setTab("dd");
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

            {(!evidenceOnly || deal.redFlags.length > 0) && <section className="panel">
              <div className="panel-head">
                <h2>{evidenceOnly ? (locale === "zh" ? "待核实风险" : "Risks to review")
                  : (locale === "zh" ? "风险与低分警示" : "Red flags and low scores")}</h2>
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
              ) : deal.redFlags.length === 0 && deal.openConflicts > 0 ? (
                <p className="muted-copy">{locale === "zh" ? `评分里没有低分项，但有 ${deal.openConflicts} 项材料冲突未解决，见“最可能改变判断的问题”。` : `No low scores, but ${deal.openConflicts} conflict(s) remain open.`}</p>
              ) : deal.redFlags.length === 0 ? (
                <p className="muted-copy">{locale === "zh" ? "暂未发现低分项或显著红旗。" : "No red flags or low scores detected."}</p>
              ) : null}
            </section>}

            <section className="panel">
              <div className="panel-head">
                <h2>
                  {locale === "zh"
                    ? `${outsideEarlyTemplate(deal) ? "尽调核对追问清单" : "创始人访谈追问清单"} (${followUps.length})`
                    : `${outsideEarlyTemplate(deal) ? "Diligence Verification Questions" : "Founder interview questions"} (${followUps.length})`}
                </h2>
                {followUps.length > 0 ? (
                  <button type="button" className="btn-secondary" onClick={() => void copyQuestions()}>
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? (locale === "zh" ? "已复制" : "Copied") : (locale === "zh" ? "复制清单" : "Copy list")}
                  </button>
                ) : null}
              </div>
              {followUps.length > 0 ? (
                <ol className="question-list">
                  {followUps.map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ol>
              ) : (
                <p className="muted-copy">{locale === "zh" ? "暂无自动生成的待补问题，请结合原文复核。" : "No follow-up questions generated. Review the sources before deciding."}</p>
              )}
            </section>
          </div>
        </div>
        </details>
        </>
      ) : null}

      {/* TAB 2: 8-DIMENSION RUBRIC MATRIX */}
      {tab === "matrix" && evidenceOnly ? (
        <section className="panel">
          <div className="panel-head">
            <h2>{locale === "zh" ? "初筛材料与原文" : "Screening evidence"}</h2>
            <button type="button" className="btn-secondary" onClick={() => setTab("evidence")}>
              {locale === "zh" ? "核对全部原文" : "Review all evidence"}
            </button>
          </div>
          {outsideEarlyTemplate(deal) || !latestRun?.criteria.length ? (
            <p className="muted-copy">{outsideEarlyTemplate(deal)
              ? (locale === "zh" ? "本项目不适用早期评分模板，请按指标核对原文。" : "Check the evidence by metric. The early-stage template does not apply.")
              : (locale === "zh" ? "尚无已完成的初筛。" : "No completed screening.")}</p>
          ) : (
            <div className="insight-list">
              {latestRun.criteria.map((item) => {
                const sources = item.evidenceIds.filter((id) => primaryEvidence.some((e) => e.id === id));
                return <article className="insight-item" key={item.criterionKey}>
                  <div className="insight-head">
                    <strong>{criterionLabel(item.label, locale === "zh")}</strong>
                    <span className="muted-copy">{sources.length
                      ? (locale === "zh" ? `${sources.length} 条相关原文，待核实` : `${sources.length} ${sources.length === 1 ? "excerpt" : "excerpts"} to review`)
                      : (locale === "zh" ? "待补充材料" : "Evidence needed")}</span>
                  </div>
                  <div className="cite-row">{sources.map(citationChip)}</div>
                </article>;
              })}
            </div>
          )}
        </section>
      ) : null}
      {tab === "matrix" && !evidenceOnly && latestRun ? (
        <RubricMatrixPanel
          locale={locale}
          run={latestRun}
          evidenceMap={new Map(data.evidence.map((e) => [e.id, e]))}
          onOpenEvidence={(id) => setDrawerEvidenceId(id)}
        />
      ) : null}

      {/* TAB 2: EVIDENCE VERIFICATION (By Metric vs By Material) */}
      {tab === "evidence" ? (() => {
        const outOfEarly = outsideEarlyTemplate(deal);
        const rawGroups: Array<{ key: string; labelZh: string; labelEn: string; items: EvidenceItem[] }> = [
          { key: "arr", labelZh: outOfEarly ? "营业收入与规模" : "ARR / 营收规模", labelEn: outOfEarly ? "Revenue & Scale" : "ARR & Revenue", items: metricEvidence(data, primaryEvidence, "arr", valuationSummary?.arrBasis?.evidenceId) },
          { key: "retention", labelZh: "留存率 / 流失率", labelEn: "NRR & Churn", items: primaryEvidence.filter((e) => /\bNRR\b|留存|流失|churn|retention|续费/i.test(e.quotedText)) },
          { key: "customers", labelZh: "客户数与客单价", labelEn: "Customers & ACV", items: primaryEvidence.filter((e) => /客户|customer|client|\bACV\b|付费|签约/i.test(e.quotedText)) },
          { key: "margin", labelZh: "毛利率与盈利", labelEn: "Margins & EBITDA", items: metricEvidence(data, primaryEvidence, "margin") },
          { key: "funding", labelZh: "估值、融资与现金", labelEn: "Valuation & Cash", items: metricEvidence(data, primaryEvidence, "funding") },
        ];
        const metricGroups = rawGroups.filter((g) => !outOfEarly || g.items.length > 0 || g.key === "arr" || g.key === "margin" || g.key === "funding");
        const matchedIds = new Set(metricGroups.flatMap((g) => g.items.map((i) => i.id)));
        metricGroups.push({
          key: "other",
          labelZh: "团队、产品与其他",
          labelEn: "Team, Product & Other",
          items: primaryEvidence.filter((e) => !matchedIds.has(e.id)),
        });
        const activeGroup = metricGroups.find((g) => g.key === selectedMetricKey) ?? metricGroups[0];
        return (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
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
                  className="btn-secondary"
                  style={{ fontSize: 12.5, padding: "6px 12px" }}
                  onClick={() => setTab("brief")}
                >
                  <ArrowLeft size={13} />
                  {locale === "zh" ? "返回简报" : "Back to brief"}
                </button>
                {!inDemo && <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <Upload size={14} />
                  {locale === "zh" ? "上传补充材料" : "Upload files"}
                </button>}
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
              <div className="brief-layout panel-reveal" style={{ gridTemplateColumns: "minmax(220px, 280px) minmax(0, 1fr)" }}>
                <section className="panel" style={{ padding: "14px 16px" }}>
                  <div className="panel-head" style={{ marginBottom: 10 }}>
                    <h2>{locale === "zh" ? "核心核实指标" : "Metrics to verify"}</h2>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {metricGroups.map((g) => {
                      const verifiedCnt = g.items.filter((i) => i.evidenceType === "verified_fact" && !i.disabledAt && !i.publicLead).length;
                      const isActive = g.key === activeGroup.key;
                      return (
                        <button
                          key={g.key}
                          type="button"
                          onClick={() => setSelectedMetricKey(g.key)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            width: "100%",
                            padding: "10px 12px",
                            borderRadius: 10,
                            border: "none",
                            textAlign: "left",
                            background: isActive ? "var(--ink-primary)" : "var(--bg-subtle)",
                            color: isActive ? "#ffffff" : "var(--ink-primary)",
                            fontSize: 13,
                            fontWeight: isActive ? 600 : 500,
                          }}
                        >
                          <span>{locale === "zh" ? g.labelZh : g.labelEn}</span>
                          <span className="tabular" style={{ fontSize: 11.5, opacity: isActive ? 0.85 : 0.7 }}>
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
                      {locale === "zh" ? "点击任意条目打开原文抽屉并标记核实状态" : "Click any item to inspect & verify"}
                    </span>
                  </div>
                  {activeGroup.items.length === 0 ? (
                    <div className="empty-state" style={{ padding: "28px 16px" }}>
                      <h3>{locale === "zh" ? "当前材料未提及该指标" : "No quotes found for this metric"}</h3>
                      <p>{locale === "zh" ? "可在「尽调」页向创始人发出对应补件请求。" : "Request supporting documents in the Diligence tab."}</p>
                    </div>
                  ) : (
                    <EvidenceList key={activeGroup.key} items={activeGroup.items} zh={locale === "zh"} onInspect={setDrawerEvidenceId} />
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
                              {m.processingStatus === "failed" && !inDemo && (
                                <label className="btn-secondary import-replace">
                                  {locale === "zh" ? "上传修正版" : "Upload corrected file"}
                                  <input type="file" disabled={busy} aria-label={(locale === "zh" ? "上传修正版 " : "Replace ") + m.title}
                                    accept=".pdf,.pptx,.docx,.xlsx,.csv,.md,.txt" onChange={e => {
                                      const file = e.target.files?.[0];
                                      e.target.value = "";
                                      if (file) void handleUploadFiles([file], m.id);
                                    }} />
                                </label>
                              )}
                            </div>
                          </div>
                        </div>
                        <label className="mat-toggle" title={locale === "zh" ? "控制该文件是否参与后续初筛解析" : "Allow this document in future screening"}>
                          <input
                            type="checkbox"
                            checked={m.aiProcessingAllowed}
                            disabled={savingRights !== null}
                            onChange={async (e) => {
                              setSavingRights(m.id);
                              try {
                                await vcApi.updateMaterialRights(m.id, {
                                  rightsClass: m.rightsClass,
                                  aiProcessingAllowed: e.target.checked,
                                  storageAllowed: m.storageAllowed,
                                  reason: "Updated in web materials tab",
                                });
                                await load();
                              } catch {
                                setStatusMsg(locale === "zh" ? "未能确认材料权限变更，请刷新后核对。" : "Could not confirm permission change. Refresh to verify.");
                              } finally { setSavingRights(null); }
                            }}
                          />
                          {locale === "zh" ? "参与 AI 解析" : "AI parsing"}
                        </label>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <h2>{locale === "zh" ? `全部项目材料原文 (${primaryEvidence.length})` : `Project Material Quotes (${primaryEvidence.length})`}</h2>
                  </div>
                  <EvidenceList key={dealId} items={primaryEvidence} zh={locale === "zh"} onInspect={setDrawerEvidenceId} />
                </section>
              </div>
            )}
          </>
        );
      })() : null}

      {/* EXTERNAL PUBLIC LEADS (Unverified until human confirmation) */}
      {!inDemo && tab === "evidence" ? (
        <div className="brief-layout" style={{ marginTop: 16 }}>
          {!webTrial && (<section className="panel">
            <div className="panel-head">
              <h2>{locale === "zh" ? "待评估公开线索（未核实）" : "Public Web Leads (Unverified)"}</h2>
              <button type="button" className="btn-secondary" disabled={ddBusy} onClick={() => void runExternalDd()}>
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
                        <span className="pill pill-watch" style={{ fontSize: 11 }}>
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
          </section>)}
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
                      ? (item.status === "covered" ? "已采集公开线索（未核实），引用前需逐条对照一手来源确认。" : "可点击顶部「查找公开来源」补充独立公开线索。")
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

      {/* TAB 3: MATERIALS & EVIDENCE */}
      {tab === "ic" ? (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, margin: "0 0 12px", flexWrap: "wrap" }}>
            <span className="muted-copy" style={{ fontSize: 12.5 }}>{ddWorkflow
              ? (locale === "zh" ? "已载入本项目的风险登记、判断依据与补件状态。" : "Risk register, decision evidence and document status loaded.")
              : (locale === "zh" ? "尽调记录尚未载入，风险状态待确认。" : "Diligence records unavailable. Risk status pending.")}</span>
            {latestRun || data.evidence.some(e => !e.disabledAt && !e.publicLead) ? (
              <button type="button" disabled={!questionReady || savingQuestion} className="btn-secondary" onClick={() => question!==null && question!==savedQuestion ? void previewQuestion() : setMemoOpen(true)}>
                <FileDown size={14} />
                {locale === "zh" ? "导出 IC 简报" : "Export IC Memo"}
              </button>
            ) : null}
          </div>
          <DdWorkflowPanel dealId={dealId} locale={locale} view="ic" onLoaded={setDdWorkflow} />
        </>
      ) : null}

      {tab === "ic" ? (
        <div className="brief-layout">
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
                  onChange={(e) => setOwnerInput(e.target.value)}
                  placeholder={locale === "zh" ? "例如：Alex (Partner) / 张三" : "e.g. Alex (Partner)"}
                  style={{ flex: 1, padding: "8px 10px", border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await vcApi.updateOwner(dealId, ownerInput.trim() || null);
                    setStatusMsg(locale === "zh" ? "项目负责人已更新。" : "Deal owner updated.");
                    await load();
                    await onMutated();
                    setBusy(false);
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
              {!latestRun ? (
                <p className="muted-copy">{locale === "zh" ? "请先完成一次初筛，再记录人工决策。" : "Complete a screening run first."}</p>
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
                        aria-pressed={decisionResult === val}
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
                      placeholder={locale === "zh" ? "例如：客户留存和工业落地壁垒强，安排下周合伙人终面。" : "Explain why you agree or override the AI suggestion…"}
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
                    <button type="submit" className="btn-primary" disabled={busy || refreshing || incompleteReview || Boolean(activeRun) || !decisionResult || !decisionReason.trim()}>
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
                {locale === "zh" ? `合伙人看人笔记 & IC 讨论 (${notes.length})` : `Founder Read & IC Notes (${notes.length})`}
              </h2>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy || !noteText.trim()) return;
                setBusy(true);
                setStatusMsg(null);
                try {
                  await vcApi.addNote(dealId, { author: noteAuthor.trim() || actor, text: noteText.trim(), tag: noteTag });
                  setNoteText("");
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
                  placeholder={actor}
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
                      <span className="pill pill-neutral" style={{ fontSize: 11 }}>{noteTagLabel(n.tag, locale === "zh")}</span>
                    </div>
                    <p style={{ color: "var(--ink-primary)" }}>{n.text}</p>
                    <div className="company-sub">{new Date(n.createdAt).toLocaleString()}</div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : null}

      {tab === "dd" ? <DdWorkflowPanel dealId={dealId} locale={locale} focusDrlQuery={focusDrlQuery} onLoaded={setDdWorkflow} onOpenTool={(t) => setTab(t)} /> : null}

      <Suspense fallback={<div className="panel" style={{ padding: 24, color: "var(--ink-secondary)" }}>{locale === "zh" ? "正在加载工具模块…" : "Loading module…"}</div>}>
        {tab === "strategy" ? <DecisionPortfolioPanel points={data.mrrHistory} dealId={dealId} locale={locale} /> : null}

        {tab === "valuation" ? (
          <ValuationPanel ref={valuationPanel} dealId={dealId} locale={locale} version={data} onBack={() => leaveValuation(onBack)} onInspectEvidence={setDrawerEvidenceId} onUpdated={(out) => setValuationSummary(out)} onOpenDd={() => leaveValuation(() => setTab("dd"))} onMaterialsChanged={() => void load()} />
        ) : null}

        {tab === "waterfall" ? (
          <WaterfallDiagnosticsPanel
            dealId={dealId}
            locale={locale}
            onBack={onBack}
            evidence={data.evidence}
            onOpenValuation={() => setTab("valuation")}
            onInspectEvidence={(evId) => setDrawerEvidenceId(evId)}
            onDiagnosticsLoaded={(d) => setDiagnosticsSummary(d)}
          />
        ) : null}

        {tab === "forensics" ? (
          <FinancialForensicsPanel dealId={dealId} locale={locale} onBack={onBack} />
        ) : null}

        {memoOpen && (latestRun || data.evidence.length > 0) ? (
          <IcMemoModal
            followup={savedQuestion ?? ""}
            locale={locale}
            data={data}
            run={latestRun ?? null}
            onClose={() => setMemoOpen(false)}
          />
        ) : null}
      </Suspense>
      <EvidenceDrawer
        key={activeEvidence?.id ?? "closed"}
        locale={locale}
        item={activeEvidence}
        onClose={() => setDrawerEvidenceId(null)}
        onUpdated={async (revised) => {
          const previousId = activeEvidence?.id;
          if (revised) {
            // Revisions create a new row. Never leave the drawer pointing at the superseded row.
            setData(current => current && current.deal.id === dealId ? {
              ...current, evidence: current.evidence.map(e => e.id === previousId ? revised : e),
            } : current);
          }
          setDrawerEvidenceId(id => id === previousId ? revised?.id ?? null : id);
          await load();
          await onMutated();
        }}
      />

      <CopilotDrawer
        key={JSON.stringify([deal.id, materials.map(m => [m.id, m.currentVersion, m.aiProcessingAllowed])])}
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
const TOOL_GROUPS: Array<{ tier: "on_demand" | "parked"; items: ToolTab[] }> = [
  { tier: "on_demand", items: ["matrix", "valuation", "forensics", "waterfall"] },
  { tier: "parked", items: ["strategy"] },
];

/** On-demand calculations and parked tools: reachable in one click, but not competing with the daily workflow. */
function ToolsMenu({ locale, active, onOpen, termsAlert, criteriaCount }: { locale: string; active: ToolTab | null; onOpen: (t: ToolTab) => void; termsAlert: number; criteriaCount: number }) {
  const zh = locale === "zh";
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!open)return;
    const button=ref.current?.querySelector("button");
    const menu=ref.current?.querySelector<HTMLElement>('[role="menu"]');
    if(!menu||!button)return;
    const position=()=>{
      const rect=button.getBoundingClientRect();
      const h=menu.offsetHeight;
      menu.style.left=Math.max(12,Math.min(rect.left,innerWidth-menu.offsetWidth-14))+"px";
      menu.style.top=Math.max(8,Math.min(rect.bottom+h+12>innerHeight ? rect.top-h-10 : rect.bottom,innerHeight-h-14))+"px";
    };
    position();
    window.addEventListener("scroll",position,true);
    window.addEventListener("resize",position);
    return ()=>{window.removeEventListener("scroll",position,true);window.removeEventListener("resize",position)};
  },[open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const label = (t: ToolTab): [string, string] => {
    switch (t) {
      case "valuation": return [zh ? "估值与敏感性" : "Valuation & sensitivity", zh ? "当前假设与最影响结果的一两项；四套估值法点开再看" : "Current assumptions and the top drivers"];
      case "waterfall": return [zh ? `条款与回报${termsAlert ? `（${termsAlert}）` : ""}` : "Terms & returns", zh ? "有真实条款或要推演时再看：瀑布、SAFE、稀释" : "Waterfall, SAFE, dilution"];
      case "forensics": return [zh ? "财务穿透" : "Financial forensics", zh ? "ARR 质量、现金流、集中度" : "ARR quality, cash flow, concentration"];
      case "strategy": return [zh ? "决策树与 IC 复核" : "Decision tree & IC review", zh ? "核查收入变动、试算情景及复核假设" : "Compare probability and return assumptions"];
      case "matrix": return [criteriaCount ? (zh ? `初筛依据（${criteriaCount} 项）` : `Screening basis (${criteriaCount})`)
        : (zh ? "初筛依据" : "Screening basis"), zh ? "逐项核对材料与出处" : "Review supporting sources"];
    }
  };
  return (
    <div ref={ref} style={{ position: "relative", flexShrink: 0, marginLeft: 4 }} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" className={`ws-tab ${active ? "is-active" : ""}`} aria-haspopup="menu" aria-expanded={open} style={{ whiteSpace: "nowrap" }} onClick={() => setOpen((v) => !v)}>
        {active ? `${zh ? "Beta 工具" : "Beta tools"} · ${label(active)[0]}` : (zh ? "Beta 工具" : "Beta tools")} ▾
      </button>
      {open ? (
        <div role="menu" style={{ position: "fixed", zIndex: 20, marginTop: 4, background: "#fff", border: "1px solid var(--border-strong)", borderRadius: 8, boxShadow: "0 8px 24px rgba(16,24,40,.14)", padding: 6, minWidth: 280 }}>
          {TOOL_GROUPS.map((g) => (
            <div key={g.tier}>
              {g.tier === "on_demand" ? (
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", padding: "6px 8px 6px", borderBottom: "1px solid var(--border-rule)", marginBottom: 4, maxWidth: 300 }}>
                  {zh ? "请先核对数据来源。试算结果仅供讨论，需经人工复核。" : "Review the source data. Scenario results require human review."}
                </div>
              ) : null}
              <div style={{ fontSize: 11, color: "var(--ink-muted)", padding: "6px 8px 2px" }}>{g.tier === "on_demand" ? (zh ? "分析（Beta）" : "Analysis (Beta)") : (zh ? "进阶推演（Beta）" : "Advanced (Beta)")}</div>
              {g.items.map((t) => (
                <button key={t} type="button" role="menuitem" onClick={() => { setOpen(false); onOpen(t); }}
                  style={{ display: "block", width: "100%", textAlign: "left", border: 0, background: active === t ? "var(--accent-cobalt-soft)" : "transparent", padding: "6px 8px", borderRadius: 6 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{label(t)[0]}</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{label(t)[1]}</div>
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
