import { ModelStrip } from "./components/ModelStrip";
import { AiReview } from "./components/AiReview";
import type { RuntimeConfigDto } from "./api";
import { webTrial,inDemo } from "./case-mode";
import { TrialNotice } from "./components/WebStart";
import { initialLocale } from "./case-mode";
import { DemoLink, DemoChoice, useDemoChoice } from "./components/DemoCase";
import { BarChart3, BookMarked, Briefcase, GitCompare, Globe, Inbox, Keyboard, Layers, Menu, Plus, Search, Settings, Upload, User, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useActor } from "./actor";

import { ApiRequestError, computeRankingScore, vcApi, type DashboardDeal, type ProfilePreview } from "./api";
import { PipelineMeeting } from "./components/PipelineMeeting";
import { ChannelIntakeModal } from "./components/ChannelIntakeModal";
import { CommandPalette } from "./components/CommandPalette";
import { DealCompareView } from "./components/DealCompareView";
import { BatchScreening } from "./components/BatchScreening";
import { DealTriageTable, type SortField } from "./components/DealTriageTable";
import { DealWorkspace } from "./components/ProjectView";
import { FundSettingsPanel } from "./components/FundSettingsPanel";
import { FundPortfolioSimPanel } from "./components/FundPortfolioSimPanel";
import { confirmPdfVisionIfNeeded } from "./privacy";
import { validateMaterials, incompleteImport, type ImportResult } from "./material-import";
import { ImportModal } from "./components/ImportModal";
import { MemoryLedger } from "./components/MemoryLedger";
import { AnimatedNumber, ScrollProgressBar, SlidingTabContainer, SlidingVerticalNav, SpotlightSurface } from "./components/MotionPrimitives";
import { PipelineCharts } from "./components/PipelineCharts";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { t, type Locale } from "./i18n";
import { dashboardDealView, pendingOrCheckOnly } from "./brief-priorities";

/** The profile reader sometimes returns a page marker ("第 1 页", "Page 1") as the company name; fall back to the file name. */
function sanitizePreview(preview: ProfilePreview | null, filename: string): ProfilePreview | null {
  if (!preview) return preview;
  const bad = (v: string | null | undefined) => !v || /^\s*(第\s*\d+\s*页|page\s*\d+|slide\s*\d+|\d+)\s*$/i.test(v);
  if (!bad(preview.name)) return preview;
  const base = filename.replace(/\.[^.]+$/, "").split(/[_\-—–|（(]/)[0].trim();
  return { ...preview, name: base || preview.name };
}


type NavSection = "deals" | "portfolio" | "memory" | "settings";
type VerdictFilter = "all" | "priority" | "watch" | "reject" | "unscreened";

function readUrlState() {
  const params = new URLSearchParams(window.location.search);
  const lang = initialLocale;
  const sec = params.get("section");
  const section: NavSection = sec === "memory" || sec === "settings" || sec === "portfolio" ? sec : "deals";
  const dealId = params.get("deal") || null;
  return { lang: lang as Locale, section, dealId };
}

export function App() {
  const initial = useMemo(() => readUrlState(), []);
  const [locale, setLocale] = useState<Locale>(initial.lang);
  const [actor, saveActor] = useActor(locale === "zh");
  const [editingActor, setEditingActor] = useState(false);
  const [actorDraft, setActorDraft] = useState(actor);
  const [section, setSection] = useState<NavSection>(initial.section);
  const [deals, setDeals] = useState<DashboardDeal[]>([]);
  const [selectedDealId, setSelectedDealId] = useState<string | null>(initial.dealId);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [screeningBatch, setScreeningBatch] = useState<DashboardDeal[] | null>(null);
  const [comparing, setComparing] = useState(false);
  const [filter, setFilter] = useState<VerdictFilter>("all");
  const [query, setQuery] = useState("");
  const [sortField, setSortField] = useState<SortField>("rank");
  const [dragging, setDragging] = useState(false);
  const [readingDeck, setReadingDeck] = useState(false);
  const [importIssue, setImportIssue] = useState<string | null>(null);
  const issueRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (importIssue) issueRef.current?.focus();
  }, [importIssue]);
  const [receipt, setReceipt] = useState<{ dealId: string; result: ImportResult } | null>(null);
  useEffect(() => {
    if (receipt && receipt.dealId !== selectedDealId) setReceipt(null);
  }, [receipt, selectedDealId]);
  const [batch,setBatch]=useState<{files:File[];rt:RuntimeConfigDto}|null>(null)
  const [importModal, setImportModal] = useState<{ files: File[]; preview: ProfilePreview | null; revision?: string } | null>(null);
  const [meeting, showMeeting] = useState(false);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => { setNavOpen(false); }, [section, selectedDealId]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [initialDealTab, setInitialDealTab] = useState<"brief" | "evidence" | "dd" | "ic" | "valuation" | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [demoHidden, setDemoHidden] = useDemoChoice();
  const [showOverview, setShowOverview] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const firstVisit = loaded && !error && !deals.length && !demoHidden;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector(".import-panel, .batch-screening")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShortcutsOpen(false);
        setCmdkOpen((v) => !v);
        return;
      }
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable) return;
        e.preventDefault();
        setCmdkOpen(false);
        setShortcutsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const selectedDeal = useMemo(
    () => (selectedDealId ? deals.find((d) => d.id === selectedDealId) ?? null : null),
    [deals, selectedDealId]
  );
  const setSelectedDeal = useCallback((deal: DashboardDeal | null) => {
    setSelectedDealId(deal?.id ?? null);
  }, []);

  useEffect(() => {
    const existingTab = new URLSearchParams(window.location.search).get("tab");
    const params = new URLSearchParams();
    params.set("lang", locale);
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en-GB";
    if (section !== "deals") params.set("section", section);
    if (selectedDealId && section === "deals") {
      params.set("deal", selectedDealId);
      if (existingTab) params.set("tab", existingTab);
    }
    const nextUrl = params.toString() ? `?${params.toString()}` : window.location.pathname;
    window.history.replaceState(null, "", nextUrl);
  }, [locale, section, selectedDealId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".import-panel, .batch-screening")) return;
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (section === "deals" && !selectedDealId && !comparing) {
          e.preventDefault();
          searchInputRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, selectedDealId, comparing]);

  const loadDeals = useCallback(async () => {
    try {
      const response = await vcApi.dashboard();
      setDeals(response.items.map(dashboardDealView));
      setLoaded(true);
      setError(null);
    } catch {
      setError(t(locale, "gatewayOffline"));
    }
  }, [locale]);

  useEffect(() => {
    void loadDeals();
  }, [loadDeals]);

  const handleDeckFiles = async (files: File[]) => {
    if (!files.length || readingDeck || importModal || batch) return;
    const zh = locale === "zh";
    const issue = validateMaterials(files, zh);
    setImportIssue(issue);
    if (issue) return;
    const file = files[0];
    setReadingDeck(true);
    try {
      let revision: string | undefined;
      if(!webTrial&&!inDemo){
        const rt=await vcApi.runtimeConfig()
        if (!rt.revision) throw Error("missing_revision");
        revision = rt.revision;
        if(rt.hasApiKey&&rt.provider!=="local"){
          if(files.length>40){setImportIssue(zh?"请每批选择不超过 40 份材料。":"Select up to 40 files per batch.");return}
          setBatch({rt,files});return
        }
      }
      if (!(await confirmPdfVisionIfNeeded(files, locale))) return;
      const preview = await vcApi.previewProfile(file, revision);
      setImportModal({ files, preview: sanitizePreview(preview, file.name), revision });
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "stale_config") { setImportIssue(err.message); return; }
      if (err instanceof ApiRequestError && err.kind === "demo") {
        const demo = new URLSearchParams({ lang: locale });
        if (err.demoCase) demo.set("case", err.demoCase);
        location.assign("/demo?" + demo);
        return;
      }
      const unreadable = err instanceof ApiRequestError && err.status === 422;
      setImportIssue(file.name + (unreadable
        ? zh ? " 无法读取。请检查文件是否损坏，或改用可复制文字的文档。未创建项目。" : " could not be read. Check the file or choose a text-based document. No deal created."
        : zh ? " 预读未完成，请检查本地服务后重试。未创建项目。" : " could not be previewed. Check the local service and retry. No deal created."));
    } finally {
      setReadingDeck(false);
    }
  };

  const counts = useMemo(() => {
    const priority = deals.filter((d) => d.suggestedResult === "proceed" || d.suggestedResult === "watch_requires_review").length;
    const watch = deals.filter((d) => d.suggestedResult === "watch").length;
    const reject = deals.filter((d) => d.suggestedResult === "reject").length;
    const unscreened = deals.filter(pendingOrCheckOnly).length;
    const includesSamples = deals.some((deal) => deal.companyName.includes("核验样本") || deal.model?.includes("回测导入"));
    const screened = deals.filter((d) => d.evidenceCoverage != null && Number.isFinite(d.evidenceCoverage));
    const avgCoverage = screened.length
      ? Math.round(screened.reduce((sum, d) => sum + (d.evidenceCoverage ?? 0), 0) / screened.length)
      : 0;
    const openConflicts = deals.reduce((sum, d) => sum + d.openConflicts, 0);
    return { all: deals.length, priority, watch, reject, unscreened, avgCoverage, coverageCount:screened.length, openConflicts, includesSamples };
  }, [deals]);

  const visibleDeals = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = deals.filter((deal) => {
      if (filter === "priority" && deal.suggestedResult !== "proceed" && deal.suggestedResult !== "watch_requires_review") return false;
      if (filter === "watch" && deal.suggestedResult !== "watch") return false;
      if (filter === "reject" && deal.suggestedResult !== "reject") return false;
      if (filter === "unscreened" && !pendingOrCheckOnly(deal)) return false;
      if (!q) return true;
      return [deal.companyName, deal.sector ?? "", deal.geography ?? "", deal.stage]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
    return [...filtered].sort((a, b) => {
      if (sortField === "rank") return computeRankingScore(b) - computeRankingScore(a);
      if (sortField === "raw") return (b.screeningScore ?? -1) - (a.screeningScore ?? -1);
      if (sortField === "coverage") return (b.evidenceCoverage ?? -1) - (a.evidenceCoverage ?? -1);
      return (b.redFlags.length + b.openConflicts) - (a.redFlags.length + a.openConflicts);
    });
  }, [deals, filter, query, sortField]);

  return (
    <div className="shell">
      <ScrollProgressBar />
      <a href="#main-content" className="skip-link">
        {locale === "zh" ? "跳至主内容" : "Skip to content"}
      </a>
      <aside className="rail" data-deal-nav={selectedDeal && !webTrial && !inDemo ? (navOpen ? "open" : "closed") : undefined}>
        <div className="rail-brand" translate="no">
          <span className="rail-mark" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 20V5h10a5 5 0 010 10H9M9 9v11"/><path d="M13 10l2 2 5-6" stroke="#76eed0"/></svg></span>
          <span>{t(locale, "brand")}</span>
        </div>

        <button
          type="button"
          className="rail-cmdk-btn"
          onClick={() => setCmdkOpen(true)}
          title={locale === "zh" ? "快速搜索项目或命令 (Ctrl+K)" : "Quick jump (Ctrl+K)"}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Search size={13} />
            <span>{locale === "zh" ? "快速跳转" : "Quick jump"}</span>
          </span>
          <kbd className="kbd-pill">Ctrl K</kbd>
        </button>

        {selectedDeal && !webTrial && !inDemo && (
          <button type="button" className="rail-menu-toggle" aria-expanded={navOpen}
            onClick={() => setNavOpen(value => !value)}>
            {navOpen ? <X size={17} /> : <Menu size={17} />}
            {locale === "zh" ? "菜单" : "Menu"}
          </button>
        )}
        <SlidingVerticalNav activeKey={section} className="rail-nav" ariaLabel={locale === "zh" ? "主导航" : "Primary"}>
          <button
            type="button"
            data-active={section === "deals" ? "true" : undefined}
            className={`rail-item ${section === "deals" ? "is-active" : ""}`}
            onClick={() => { setSection("deals"); setInitialDealTab(null); setSelectedDeal(null); setComparing(false); }}
          >
            <Briefcase size={16} />
            {t(locale, "navDeals")}
          </button>
          <button
            type="button"
            data-active={section === "portfolio" ? "true" : undefined}
            className={`rail-item ${section === "portfolio" ? "is-active" : ""}`}
            onClick={() => { setSection("portfolio"); setInitialDealTab(null); setSelectedDeal(null); setComparing(false); }}
          >
            <Layers size={16} />
            {locale === "zh" ? "基金组合模拟" : "Fund Portfolio"}
            <span className="beta-tag">Beta</span>
          </button>
          <button
            type="button"
            data-active={section === "memory" ? "true" : undefined}
            className={`rail-item ${section === "memory" ? "is-active" : ""}`}
            onClick={() => { setSection("memory"); setInitialDealTab(null); setSelectedDeal(null); setComparing(false); }}
          >
            <BookMarked size={16} />
            {t(locale, "navMemory")}
            <span className="beta-tag">Beta</span>
          </button>
          <button
            type="button"
            data-active={section === "settings" ? "true" : undefined}
            className={`rail-item ${section === "settings" ? "is-active" : ""}`}
            onClick={() => { setSection("settings"); setInitialDealTab(null); setSelectedDeal(null); setComparing(false); }}
          >
            <Settings size={16} />
            {t(locale, "navSettings")}
          </button>
        </SlidingVerticalNav>

        <div className="rail-footer" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          {demoHidden ? (
            <button className="demo-restore" type="button" onClick={() => setDemoHidden(false)}>
              {locale === "zh" ? "显示演示入口" : "Show demo link"}
            </button>
          ) : !firstVisit && <DemoLink small zh={locale==="zh"}/>}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 12, color: "var(--ink-secondary)" }}>
            {editingActor ? (
              <form
                style={{ display: "flex", gap: 4, width: "100%" }}
                onSubmit={(e) => {
                  e.preventDefault();
                  saveActor(actorDraft);
                  setEditingActor(false);
                }}
              >
                <input
                  autoFocus
                  value={actorDraft}
                  onChange={(e) => setActorDraft(e.target.value)}
                  onBlur={() => { saveActor(actorDraft); setEditingActor(false); }}
                  placeholder={locale === "zh" ? "操作人名称" : "Your name"}
                  style={{ width: "100%", fontSize: 12, padding: "3px 6px", border: "1px solid var(--border-rule)", borderRadius: 4 }}
                />
              </form>
            ) : (
              <button
                type="button"
                className="lang-btn"
                style={{ width: "100%", justifyContent: "flex-start", gap: 6, overflow: "hidden", textOverflow: "ellipsis" }}
                title={locale === "zh" ? "单人模式当前身份（点击修改，自动带入所有核实/审批表单）" : "Active solo identity (click to edit, auto-filled in all forms)"}
                onClick={() => { setActorDraft(actor); setEditingActor(true); }}
              >
                <User size={13} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {actor}
                </span>
              </button>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <button
              type="button"
              className="lang-btn"
              onClick={() => setLocale((cur) => (cur === "zh" ? "en" : "zh"))}
            >
              <Globe size={13} />
              {t(locale, "langToggle")}
            </button>
            <button
              type="button"
              className="lang-btn"
              onClick={() => setShortcutsOpen(true)}
              title={locale === "zh" ? "键盘快捷键 (?)" : "Keyboard shortcuts (?)"}
            >
              <Keyboard size={13} />
              <span>?</span>
            </button>
          </div>
        </div>
      </aside>

      <main id="main-content" className="main">
        {webTrial && <TrialNotice zh={locale==="zh"}/>}
        {section === "deals" && comparing && compareIds.length >= 2 ? (
          <DealCompareView
            locale={locale}
            dealIds={compareIds}
            onBack={() => setComparing(false)}
            onOpenDeal={(id) => {
              const target = deals.find((d) => d.id === id) ?? null;
              setComparing(false);
              setSelectedDeal(target);
            }}
          />
        ) : section === "deals" && !selectedDeal ? (
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void handleDeckFiles(Array.from(e.dataTransfer.files));
            }}
          >
            <header className="page-head">
              <div>
                <h1 className="page-title">{firstVisit && webTrial ? (locale==="zh" ? "项目尽调" : "Deal review") : t(locale, "navDeals")}</h1>
                <div className="ws-sub tabular">
                  {!loaded ? null : firstVisit ? (locale === "zh" ? "从材料原文到投委会简报。" : "Review source documents and prepare an investment memo.") : locale === "zh"
                    ? `${counts.all} 个在看 · ${counts.priority} 个重点跟进 · ${counts.openConflicts} 项待核实冲突 · 拖入材料可建档或补件`
                    : `${counts.all} deals · ${counts.priority} priority · ${counts.openConflicts} open conflicts · Drop files to create or update a deal`}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {deals.length > 0 && <button type="button" className="btn-secondary" onClick={()=>showMeeting(true)}><BookMarked size={14}/>{locale==="zh"?"项目例会":"Pipeline meeting"}</button>}
                {deals.length >= 2 ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-expanded={showOverview}
                    style={showOverview ? { background: "var(--navy-700)", color: "#ffffff", borderColor: "var(--navy-700)" } : undefined}
                    onClick={() => setShowOverview((v) => !v)}
                  >
                    <BarChart3 size={15} />
                    {locale === "zh" ? (showOverview ? "收起组合概览" : "组合概览") : (showOverview ? "Hide overview" : "Portfolio overview")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIntakeOpen(true)}
                >
                  <Inbox size={15} />
                  {locale === "zh" ? "材料收件箱" : "Document inbox"}
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setImportModal({ files: [], preview: null })}
                >
                  <Plus size={15} />
                  {t(locale, "importBtn")}
                </button>
              </div>
            </header>
            {!webTrial&&!inDemo&&<ModelStrip zh={locale==="zh"} locked={readingDeck||!!batch||!!importModal||intakeOpen} />}

            {deals.length >= 2 && showOverview ? (
              <section className="overview-tray panel-reveal" aria-label={locale === "zh" ? "组合分析概览" : "Portfolio analytics overview"}>
                <div className="overview-tray-head">
                  <div className="overview-tray-title">
                    <span className="overview-tray-bar" aria-hidden="true" />
                    <h2>{locale === "zh" ? "组合分析概览" : "Portfolio Snapshot"}</h2>
                    <span className="overview-tray-tag">{locale === "zh" ? "组合统计" : "ANALYTICS"}</span>
                    <span className="bento-meta">
                      {counts.includesSamples && (locale === "zh" ? "含演示样例 · " : "Includes demo deals · ")}
                      {locale === "zh" ? "单样本赛道仅作分布参考" : "Single-deal sectors are descriptive"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: 12, padding: "4px 12px" }}
                    onClick={() => setShowOverview(false)}
                  >
                    {locale === "zh" ? "收起概览" : "Collapse"}
                  </button>
                </div>

                <div className="kpi-strip stagger-list" aria-label="Pipeline metrics">
                  <SpotlightSurface tone="navy" tilt className="kpi-item is-hero">
                    <span className="kpi-label">{t(locale, "summaryTotal")}</span>
                    <AnimatedNumber value={counts.all} animateOnMount className="kpi-value" />
                    <span className="overview-kpi-foot tabular">
                      {locale === "zh"
                        ? `跟进 ${counts.priority} · 观察 ${counts.watch} · 不匹配或拒绝 ${counts.reject} · 待筛或核对 ${counts.unscreened}`
                        : `Priority ${counts.priority} · Watch ${counts.watch} · Mismatch/reject ${counts.reject} · Pending/check ${counts.unscreened}`}
                    </span>
                  </SpotlightSurface>
                  <div className="kpi-item">
                    <span className="kpi-label">{t(locale, "summaryPriority")}</span>
                    <AnimatedNumber value={counts.priority} animateOnMount className="kpi-value" />
                    <span className="overview-kpi-foot tabular">
                      <span className="status-dot is-ok" aria-hidden="true" />
                      {counts.all > 0
                        ? (locale === "zh" ? `占在看项目 ${Math.round((counts.priority / counts.all) * 100)}%` : `${Math.round((counts.priority / counts.all) * 100)}% of pipeline`)
                        : "—"}
                    </span>
                  </div>
                  <div className="kpi-item">
                    <span className="kpi-label">{t(locale, "summaryAvgCoverage")}</span>
                    {counts.coverageCount ? <AnimatedNumber value={counts.avgCoverage} animateOnMount format={(n) => `${Math.round(n)}%`} className="kpi-value" /> : <span className="kpi-value">—</span>}
                    <div className="overview-kpi-foot">
                      <span>{locale === "zh" ? `已计算 ${counts.coverageCount}/${counts.all} 项` : `${counts.coverageCount}/${counts.all} assessed`}</span>
                      <div className="bento-pulse-track" style={{ flex: 1, height: 5 }}>
                        <div className="bento-pulse-fill" style={{ width: `${Math.min(100, counts.avgCoverage)}%`, background: "var(--navy-700, #14306B)" }} />
                      </div>
                    </div>
                  </div>
                  <div className="kpi-item">
                    <span className="kpi-label">{t(locale, "summaryOpenConflicts")}</span>
                    <AnimatedNumber value={counts.openConflicts} animateOnMount className={`kpi-value ${counts.openConflicts > 0 ? "is-alert" : ""}`} />
                    <span className="overview-kpi-foot">
                      <span className={`status-dot ${counts.openConflicts > 0 ? "is-danger" : "is-ok"}`} aria-hidden="true" />
                      {counts.openConflicts > 0
                        ? (locale === "zh" ? "需人工核实口径" : "Needs human verification")
                        : (locale === "zh" ? "当前无未决冲突" : "No open conflicts")}
                    </span>
                  </div>
                </div>

                {deals.length > 0 ? (
                  <PipelineCharts locale={locale} deals={deals} onSelectDeal={setSelectedDeal} />
                ) : null}
              </section>
            ) : null}

            {firstVisit ? <DemoChoice zh={locale === "zh"} choose={() => fileInputRef.current?.click()} hide={() => setDemoHidden(true)} reading={readingDeck}/> : <div
              role="button"
              tabIndex={0}
              aria-disabled={readingDeck}
              className={`dropbar ${dragging ? "is-dragging" : ""} ${readingDeck ? "is-busy" : ""}`}
              onClick={() => {
                if (!readingDeck) fileInputRef.current?.click();
              }}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !readingDeck) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
            >
              <div className="dropbar-left">
                <div className="dropbar-icon">
                  <Upload size={16} />
                </div>
                <div>
                  <div className="dropbar-title">
                    {readingDeck
                      ? t(locale, "dropReading")
                      : dragging
                        ? t(locale, "dropActive")
                        : t(locale, "dropTitle")}
                  </div>
                  <div className="dropbar-hint">{webTrial?t(locale,"dropHint"):locale==="zh"?"AI 可跨公司分组 · 本地模式一次一个项目 · PDF / PPTX / XLSX / DOCX / CSV / MD / TXT":"AI groups multiple companies. Local handles one deal · PDF, PPTX, XLSX, DOCX, CSV, MD, TXT"}</div>
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary"
                disabled={readingDeck}
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
              >
                {locale === "zh" ? "选择文件" : "Choose file"}
              </button>
            </div>}

            <input
              ref={fileInputRef}
              className="hidden-input"
              type="file"
              multiple
              accept=".pdf,.pptx,.docx,.xlsx,.csv,.md,.txt"
              onChange={(e) => {
                const chosen = Array.from(e.target.files ?? []);
                e.target.value = "";
                void handleDeckFiles(chosen);
              }}
            />

            {importIssue ? (
              <div className="banner-error import-issue" role="alert" tabIndex={-1} ref={issueRef}>
                <span>{importIssue}</span>
                <button type="button" className="btn-secondary" onClick={() => fileInputRef.current?.click()}>{locale === "zh" ? "重新选择" : "Choose again"}</button>
                <button type="button" className="btn-ghost" onClick={() => setImportIssue(null)}>{locale === "zh" ? "关闭" : "Dismiss"}</button>
              </div>
            ) : null}
            {error ? (
              <div className="banner-error">
                <span>{error}</span>
                <button type="button" className="btn-secondary" onClick={() => void loadDeals()}>
                  {t(locale, "retry")}
                </button>
              </div>
            ) : null}

            {loaded && deals.length > 0 && <div className="toolbar">
              <SlidingTabContainer activeKey={filter} variant="pill" className="filter-tabs" role="tablist">
                {(
                  [
                    ["all", "tabAll", counts.all],
                    ["priority", "tabProceed", counts.priority],
                    ["watch", "tabWatch", counts.watch],
                    ["reject", "tabReject", counts.reject],
                    ["unscreened", "tabUnscreened", counts.unscreened],
                  ] as const
                ).map(([key, labelKey, count]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={filter === key}
                    data-active={filter === key ? "true" : undefined}
                    className={`filter-tab ${filter === key ? "is-active" : ""}`}
                    onClick={() => setFilter(key)}
                  >
                    {t(locale, labelKey)}
                    <span className="filter-count tabular">{count}</span>
                  </button>
                ))}
              </SlidingTabContainer>

              <div className="search-box">
                <Search size={14} className="search-icon" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  className="search-input"
                  value={query}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t(locale, "searchPlaceholder")}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t(locale, "searchPlaceholder")}
                />
                {!query ? <kbd className="search-kbd" aria-hidden="true">/</kbd> : null}
              </div>
            </div>}

            {firstVisit || !loaded || (deals.length === 0 && error) ? null : deals.length === 0 ? (
              <div className="table-wrap">
                <div className="empty-state">
                  <h3>{t(locale, "emptyTitle")}</h3>
                  <p>{t(locale, "emptyBody")}</p>
                </div>
              </div>
            ) : (
              <DealTriageTable
                locale={locale}
                deals={visibleDeals}
                sortField={sortField}
                allowCompare={deals.length > 1}
                selectedIds={compareIds}
                onToggleSelect={(id) =>
                  setCompareIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length < 4 ? [...cur, id] : cur))
                }
                onSort={setSortField}
                onSelectDeal={(deal) => {
                  setInitialDealTab(null);
                  setSelectedDeal(deal);
                }}
                onOpenDealTab={(deal, tab) => {
                  setInitialDealTab(tab);
                  setSelectedDeal(deal);
                }}
              />
            )}

            {deals.length > 1 && compareIds.length > 0 ? (
              <div className="compare-float-bar">
                <span>
                  {locale === "zh"
                    ? `已选 ${compareIds.length} 家公司（最多 4 家）`
                    : `${compareIds.length} deal(s) selected (max 4)`}
                </span>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn-secondary" onClick={() => setCompareIds([])}>
                    {locale === "zh" ? "清空" : "Clear"}
                  </button>
                  {!inDemo && compareIds.length >= 2 && (
                    <button type="button" className="btn-secondary" disabled={!!error || readingDeck}
                      onClick={() => setScreeningBatch(compareIds.flatMap(id => deals.filter(d => d.id === id)))}>
                      {locale === "zh" ? "批量初筛" : "Batch screening"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={compareIds.length < 2}
                    onClick={() => setComparing(true)}
                  >
                    <GitCompare size={14} />
                    {locale === "zh" ? `横向 PK 对比 (${compareIds.length})` : `Compare (${compareIds.length})`}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : section === "deals" && selectedDeal ? (
          <DealWorkspace
            key={selectedDeal.id}
            locale={locale}
            dealId={selectedDeal.id}
            initialTab={initialDealTab ?? undefined}
            initialImport={receipt?.dealId === selectedDeal.id ? receipt.result : undefined}
            onBack={() => { setInitialDealTab(null); setSelectedDeal(null); }}
            onMutated={loadDeals}
          />
        ) : section === "portfolio" ? (
          <FundPortfolioSimPanel locale={locale} />
        ) : section === "memory" ? (
          <MemoryLedger locale={locale} />
        ) : (
          <FundSettingsPanel locale={locale} />
        )}
      </main>

      {screeningBatch && <BatchScreening deals={screeningBatch} zh={locale==="zh"}
        onClose={() => setScreeningBatch(null)} onFinished={loadDeals} />}
      {meeting && <PipelineMeeting deals={visibleDeals} zh={locale==="zh"} onClose={()=>showMeeting(false)} />}
      {intakeOpen ? (
        <ChannelIntakeModal onReview={files=>{setIntakeOpen(false);void handleDeckFiles(files)}}
          locale={locale}
          onClose={() => { setIntakeOpen(false); void loadDeals(); }}
          onImportedDeal={async (dealId) => {
            await loadDeals();
            setInitialDealTab("brief");
            setImportIssue(null);
            setSelectedDealId(dealId);
          }}
        />
      ) : null}

      {batch&&<AiReview batch={batch} zh={locale==="zh"} close={()=>setBatch(null)} deals={deals} created={async (dealId,result)=>{
        await loadDeals()
        if(!dealId)return
        setComparing(false);setSection("deals");setImportIssue(null)
        setInitialDealTab(result&&incompleteImport(result)?"evidence":"brief")
        setReceipt(result?{dealId,result}:null);setSelectedDealId(dealId)
      }}/>}
      {importModal ? (
        <ImportModal
          locale={locale}
          files={importModal.files}
          deals={deals}
          preview={importModal.preview}
          revision={importModal.revision}
          onClose={() => setImportModal(null)}
          onCreated={async (dealId, result) => {
            await loadDeals();
            setComparing(false);
            setSection("deals");
            setImportIssue(null);
            setInitialDealTab(result && incompleteImport(result) ? "evidence" : "brief");
            setReceipt(result ? { dealId, result } : null);
            setSelectedDealId(dealId);
          }}
        />
      ) : null}

      {dragging ? (
        <div
          className="global-drop-overlay"
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleDeckFiles(Array.from(e.dataTransfer.files));
          }}
        >
          <div className="global-drop-card">
            <div className="global-drop-icon" aria-hidden="true">
              <Upload size={26} />
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 6 }}>
              {locale === "zh" ? "松手即可解析商业计划书" : "Drop deck to analyze"}
            </div>
            <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
              {locale === "zh" ? "支持 PDF、PPTX、Word、Excel、CSV，自动提取指标与风险" : "Supports PDF, PPTX, DOCX, XLSX, CSV"}
            </div>
          </div>
        </div>
      ) : null}

      <ShortcutsModal open={shortcutsOpen} locale={locale} onClose={() => setShortcutsOpen(false)} />

      <CommandPalette
        open={cmdkOpen}
        locale={locale}
        deals={deals}
        onClose={() => setCmdkOpen(false)}
        onSelectDeal={(deal) => {
          setSection("deals");
          setComparing(false);
          setSelectedDeal(deal);
        }}
        onNavigate={(sec) => {
          setSection(sec);
          setSelectedDeal(null);
          setComparing(false);
        }}
        onNewDeal={() => setImportModal({ files: [], preview: null })}
        onOpenIntake={() => setIntakeOpen(true)}
        onToggleLocale={() => setLocale((cur) => (cur === "zh" ? "en" : "zh"))}
      />
    </div>
  );
}
