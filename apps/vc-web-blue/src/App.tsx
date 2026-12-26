import { PortfolioSnapshot } from "./components/PortfolioSnapshot";
import { PanelLeft, Landmark, Layers, Menu, X, Settings2, Library, ChevronDown, GitCompare, Globe, Inbox, Keyboard, Plus, Search, Upload, User } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useActor } from "./actor";

import { webTrial } from "../../vc-web/src/case-mode";
import { TrialNotice, TrialExpiry } from "../../vc-web/src/components/WebStart";
import { publicSite, sample } from "./sample";
import { compareDeals, isSample, pipelineCounts, groupOf, type DealScope } from "./pipeline";
import { vcApi, type RuntimeConfigDto, type DashboardDeal, type ProfilePreview } from "./api";
import { CommandPalette } from "./components/CommandPalette";
import { ModuleBoundary } from "./components/ModuleBoundary";
import { DealTriageTable, type SortField } from "./components/DealTriageTable";
import type { ValuationPanelHandle } from "./components/ValuationPanel";
import { SlidingTabContainer } from "./components/MotionPrimitives";

import { ShortcutsModal } from "./components/ShortcutsModal";
import { t, type Locale } from "./i18n";
import { scopeDeal } from "./stage-scope";

const DealWorkspace = lazy(() => import("./components/DealWorkspace").then(m => ({ default: m.DealWorkspace })));
const FundPortfolioSimPanel = lazy(() => import("./components/FundPortfolioSimPanel").then(m => ({ default: m.FundPortfolioSimPanel })));
const MemoryLedger = lazy(() => import("./components/MemoryLedger").then(m => ({ default: m.MemoryLedger })));
const FundSettingsPanel = lazy(() => import("./components/FundSettingsPanel").then(m => ({ default: m.FundSettingsPanel })));
const SiteOverview = lazy(() => import("./components/SiteOverview").then(m => ({ default: m.SiteOverview })));
const PipelineCharts = lazy(() => import("./components/PipelineCharts").then(m => ({ default: m.PipelineCharts })));
const DealCompareView = lazy(() => import("./components/DealCompareView").then(m => ({ default: m.DealCompareView })));
const ChannelIntakeModal = lazy(() => import("./components/ChannelIntakeModal").then(m => ({ default: m.ChannelIntakeModal })));
const ImportModal = lazy(() => import("./components/ImportModal").then(m => ({ default: m.ImportModal })));

/** The profile reader sometimes returns a page marker ("第 1 页", "Page 1") as the company name; fall back to the file name. */
function sanitizePreview(preview: ProfilePreview | null, filename: string): ProfilePreview | null {
  if (!preview) return preview;
  const bad = (v: string | null | undefined) => !v || /^\s*(第\s*\d+\s*页|page\s*\d+|slide\s*\d+|\d+)\s*$/i.test(v);
  if (!bad(preview.name)) return preview;
  const base = filename.replace(/\.[^.]+$/, "").split(/[_\-—–|（(]/)[0].trim();
  return { ...preview, name: base || preview.name };
}


function shortDealName(name:string,zh:boolean,queue:DashboardDeal[]) {
  const short=zh && name.match(/^[\u3400-\u9fff]{3,}(?=\s+[A-Za-z])/u)?.[0];
  return short && queue.filter(d=>d.companyName.startsWith(short)).length===1 ? short : name;
}

type NavSection = "deals" | "portfolio" | "memory" | "settings";
type VerdictFilter = "all" | "priority" | "watch" | "reject" | "unscreened";

function readUrlState() {
  const params = new URLSearchParams(window.location.search);
  const lang = params.get("lang") === "en" ? "en" : "zh";
  const sec = params.get("section");
  const section: NavSection = (!publicSite && sec === "memory") || (!sample && !webTrial && sec === "settings") || sec === "portfolio" ? sec : "deals";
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
  const [allDeals, setDeals] = useState<DashboardDeal[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [scope, setScope] = useState<DealScope>(() => {
    try {
      const saved = localStorage.getItem("proofdeck.dealScope");
      return saved==="owned" || saved==="sample" ? saved : "all";
    } catch { return "all"; }
  });
  const [ascending, setAscending] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeConfigDto|null>(null);
  const [modeRequest,setModeRequest]=useState<{target:"ai"|"local"}|null>(null);
  const [modeFailed, setModeFailed] = useState(false);
  const runtimeVersion = useRef(0);
  const acceptRuntime = useCallback((config:RuntimeConfigDto) => {
    runtimeVersion.current++;
    setRuntime(config);
    setModeFailed(false);
  }, []);
  const readRuntime = useCallback(async () => {
    const version = ++runtimeVersion.current;
    try {
      const cfg = await vcApi.runtimeConfig();
      if (version === runtimeVersion.current) acceptRuntime(cfg);
    } catch {
      if (version === runtimeVersion.current) { setRuntime(null);setModeFailed(true); }
    }
  }, [acceptRuntime]);
  useEffect(() => {
    void readRuntime();
    window.addEventListener("focus", readRuntime);
    return () => window.removeEventListener("focus", readRuntime);
  }, [readRuntime]);
  const sampleCount = useMemo(() => allDeals.filter(isSample).length,[allDeals]);
  const activeScope = !sample && sampleCount ? scope : "all";
  const deals = useMemo(() => activeScope === "all" ? allDeals :
    allDeals.filter(d => isSample(d) === (activeScope === "sample")), [allDeals,activeScope]);
  const [selectedDealId, setSelectedDealId] = useState<string | null>(initial.dealId);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const [filter, setFilter] = useState<VerdictFilter>("all");
  const [query, setQuery] = useState("");
  const [sortField, setSortField] = useState<SortField>("rank");
  const [dragging, setDragging] = useState(false);
  const [readingDeck, setReadingDeck] = useState(false);
  const [importModal, setImportModal] = useState<{ file: File | null; preview: ProfilePreview | null } | null>(null);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [initialDealTab, setInitialDealTab] = useState<"dd" | "brief" | null>(null);
  const valuationPanel = useRef<ValuationPanelHandle>(null);
  const [showOverview, setShowOverview] = useState(() => {
    try { return localStorage.getItem("proofdeck.overview") !== "collapsed"; }
    catch { return true; }
  });
  function toggleOverview() {
    setShowOverview(!showOverview);
    try { localStorage.setItem("proofdeck.overview",showOverview ? "collapsed" : "expanded"); }
    catch { /* Private browsing can disable persistence. */ }
  }
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-backdrop[aria-modal="true"],.modal-backdrop [aria-modal="true"]')) return;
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
    () => (selectedDealId ? allDeals.find((d) => d.id === selectedDealId) ?? null : null),
    [allDeals, selectedDealId]
  );
  const setSelectedDeal = useCallback((deal: DashboardDeal | null) => {
    setSelectedDealId(deal?.id ?? null);
  }, []);

  useEffect(() => {
    const existingTab = new URLSearchParams(window.location.search).get("tab");
    const params = new URLSearchParams();
    if (sample) params.set("sample", sample);
    if (publicSite || locale !== "zh") params.set("lang", locale);
    if (section !== "deals") params.set("section", section);
    if (selectedDealId && section === "deals") {
      params.set("deal", selectedDealId);
      if (existingTab) params.set("tab", existingTab);
    }
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    // /demo is an entry shortcut. Don't reopen the case on refreshing the library.
    const path = publicSite && ["/demo", "/cn", "/en"].includes(window.location.pathname)
      ? locale === "zh" ? "/cn" : "/en"
      : window.location.pathname;
    const nextUrl = path + (params.size ? `?${params}` : "") + window.location.hash;
    window.history.replaceState(null, "", nextUrl);
  }, [locale, section, selectedDealId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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

  const dashboardVersion=useRef(0);
  const loadDeals = useCallback(async () => {
    const version=++dashboardVersion.current;
    try {
      const response = await vcApi.dashboard();
      if (version!==dashboardVersion.current) return;
      const list=response.items.map(d => scopeDeal(sample ? {...d, sample:true} : d));
      setDeals(list);
      setLoaded(true);
      setCompareIds(ids=>ids.filter(id=>list.some(d=>d.id===id)));
      setError(null);
    } catch {
      if (version===dashboardVersion.current) setError(t(locale, "gatewayOffline"));
    }
  }, [locale]);

  useEffect(() => {
    void loadDeals();
  }, [loadDeals]);

  const handleDeckFile = async (file: File) => {
    if (sample || readingDeck) return;
    setReadingDeck(true);
    setError(null);
    try {
      const preview = await vcApi.previewProfile(file);
      setImportModal({ file, preview: sanitizePreview(preview, file.name) });
    } catch {
      setImportModal({ file, preview: null });
    } finally {
      setReadingDeck(false);
    }
  };

  const counts = useMemo(() => pipelineCounts(deals), [deals]);

  function changeScope(next:DealScope) {
    setScope(next);
    setFilter("all");
    setCompareIds([]);
    setQuery("");
    try { localStorage.setItem("proofdeck.dealScope",next); } catch { /* session only */ }
  }

  const visibleDeals = useMemo(() => {
    const q = query.trim().toLowerCase();
    return deals.filter(deal => {
      if (filter !== "all" && groupOf(deal)!==filter) return false;
      return !q || [deal.companyName,deal.sector,deal.geography,deal.stage,deal.roundName,deal.owner]
        .join(" ").toLowerCase().includes(q);
    }).sort((a,b) => compareDeals(a,b,sortField,ascending));
  }, [deals, filter, query, sortField, ascending]);

  const libraryY=useRef(0);
  const atHome=section==="deals" && !selectedDealId && !comparing;
  useLayoutEffect(()=>{
    if(atHome){
      const position=libraryY.current;
      window.scrollTo({top:position,behavior:"instant"});
    } else {
      window.scrollTo({top:0,behavior:"instant"});
    }
    return ()=>{if(atHome) libraryY.current=window.scrollY};
  },[atHome,selectedDealId,section,comparing]);
  const [menuOpen,setMenuOpen]=useState(false);
  const [compact,setCompact]=useState(()=>{
    const preferCompact=window.matchMedia("(min-width:1025px) and (max-width:1179px)").matches;
    try { return (localStorage.getItem("pd.rail")??(preferCompact?"small":"full"))==="small"; } catch { return preferCompact; }
  });
  const menuToggle=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!menuOpen) return;
    const close=(e:KeyboardEvent)=>{
      if(e.key==="Escape"){ setMenuOpen(false);menuToggle.current?.focus({preventScroll:true}); }
    };
    const outside=(e:FocusEvent)=>{if(!(e.target as HTMLElement)?.closest(".desk-nav"))setMenuOpen(false)};
    const media=window.matchMedia("(min-width:1025px)");
    const resized=()=>setMenuOpen(false);
    media.addEventListener("change",resized);
    document.addEventListener("keydown",close);
    document.addEventListener("focusin",outside);
    return ()=>{ media.removeEventListener("change",resized);document.removeEventListener("keydown",close);document.removeEventListener("focusin",outside) };
  },[menuOpen]);
  const navigate = (next: NavSection, id: string | null = null, mode?:"local"|"ai",review=false) => {
    setMenuOpen(false);
    if(review && id===selectedDealId && !comparing && section==="deals"){
      window.dispatchEvent(new Event("proofdeck:review"));
      return;
    }
    if (id && id === selectedDealId && section === "deals" && !comparing) return;
    const change = () => {
      setModeRequest(mode ? {target:mode} : null);
      setSection(next);
      setComparing(false);
      setInitialDealTab(id ? (review ? "dd":"brief") : null);
      setSelectedDealId(id);
    };
    if (document.querySelector('.finance-paper[data-dirty="true"]') &&
        !window.confirm(locale==="zh"?"当前工具有未保存的修改，放弃修改并离开吗？":"Discard unsaved changes to this tool?")) return;
    if (valuationPanel.current) valuationPanel.current.leave(change);
    else change();
  };

  const openImportedDeal = async (id: string) => {
    await loadDeals();
    if (activeScope === "sample") changeScope("all");
    setFilter("all");
    setQuery("");
    navigate("deals", id);
  };

  const zh = locale==="zh";
  const toggleLocale = () => {
    setMenuOpen(false);
    setLocale(current => current === "zh" ? "en" : "zh");
  };
  const activeMode = runtime ? runtime.provider==="local" ? "local" : runtime.hasApiKey ? "ai" : "unknown" : "unknown";
  const modeLabel = activeMode==="local" ? (zh?"离线模式":"Offline") : activeMode==="ai" ? (zh?"AI 模式":"AI mode") :
    modeFailed || runtime ? (zh?"检查模式":"Check mode") : (zh?"读取中…":"Loading…");
  const modeHelp = zh ? "切换离线 / AI 初筛模式" : "Switch between offline and AI screening";
  const reviewQueue=deals.filter(d=>d.openConflicts>0).sort((a,b)=>b.openConflicts-a.openConflicts).slice(0,4);
  const foldLabel=compact?(zh?"展开侧栏":"Expand sidebar"):(zh?"收起侧栏":"Collapse sidebar");
  const includesSamples = activeScope==="all" && sampleCount>0;
  const loading = <div className="empty-state" role="status">{locale === "zh" ? "正在加载…" : "Loading…"}</div>;
  return (
    <div className="shell studio" data-compact={compact} data-menu={menuOpen} lang={locale==="zh"?"zh-CN":"en"}>
      <a href="#main-content" className="skip-link">
        {locale === "zh" ? "跳至主内容" : "Skip to content"}
      </a>
      {menuOpen && <div className="desk-scrim" aria-hidden onClick={()=>setMenuOpen(false)} />}
      <aside className="desk-nav" aria-label={zh?"工作区":"Workspace"}>
        <div className="desk-brand">
          <button type="button" translate="no" aria-label="ProofDeck" onClick={()=>navigate("deals")}>
            <svg width="29" height="30" viewBox="0 0 30 30" aria-hidden>
              <path fill="#174bd6" fillRule="evenodd" d="M3 2H18.5a9.5 9.5 0 1 1 0 19H12l-4 7H3V2Zm8 6v7h7a3.5 3.5 0 1 0 0-7h-7Z"/>
              <path d="M11 28 14 23h9l-3 5z" fill="#81acff"/>
            </svg>
            <b>ProofDeck</b>
          </button>
          <button type="button" className="desk-fold" title={foldLabel} aria-label={foldLabel} onClick={()=>{
            setCompact(!compact);
            try { localStorage.setItem("pd.rail",compact?"full":"small"); } catch { /* transient */ }
          }}><PanelLeft size={16}/></button>
        </div>
        <button type="button" className="desk-search" aria-label={zh?"快速跳转":"Quick jump"} title={zh?"快速跳转 (Ctrl+K)":"Quick jump (Ctrl+K)"} onClick={()=>{ setMenuOpen(false);setCmdkOpen(true) }}>
          <Search size={16}/><span>{zh?"快速跳转":"Quick jump"}</span><kbd>Ctrl K</kbd>
        </button>
        <button type="button" className="desk-menu" ref={menuToggle} aria-expanded={menuOpen} aria-label={zh?"导航菜单":"Navigation menu"} onClick={()=>setMenuOpen(!menuOpen)}>
          {menuOpen?<X size={18}/>:<Menu size={18}/>}
        </button>
        <div className="desk-content">
          <nav className="desk-links" aria-label={zh?"主导航":"Primary"}>
            {([
              ["deals",Layers,t(locale,"navDeals")],
              ["inbox",Inbox,zh?"收件箱":"Inbox"],
              ["portfolio",Landmark,zh?"基金组合模拟":"Portfolio simulator"],
              ["memory",Library,t(locale,"navMemory")],
            ] as const).filter(([key]) => (!sample && !webTrial || key !== "inbox") && (!publicSite || key !== "memory")).map(([key,Icon,label])=>
              <button type="button" key={key} aria-label={label} title={key==="inbox"?(zh?"微信 / 飞书收件箱":"WeChat / Feishu intake"):label}
                aria-current={section===key?"page":undefined}
                onClick={()=>{ if(key==="inbox"){setMenuOpen(false);setIntakeOpen(true)}else navigate(key) }}>
                <Icon size={17}/><span>{label}</span>
              </button>)}
          </nav>
          {reviewQueue.length>0 && <section className="desk-queue">
            <h3>{zh?"待核查":"Open conflicts"}</h3>
            {reviewQueue.map(d=><button key={d.id} type="button" title={d.companyName}
              aria-label={zh?`${d.companyName}，${d.openConflicts} 项冲突待核查`:`${d.companyName}, ${d.openConflicts} open conflict${d.openConflicts===1?"":"s"}`} aria-current={d.id===selectedDealId?"true":undefined}
              onClick={()=>navigate("deals",d.id,undefined,true)}>
              <span>{shortDealName(d.companyName,zh,reviewQueue)}</span><b>{d.openConflicts}</b>
            </button>)}
          </section>}
        </div>
        {!sample && !webTrial && <><button type="button" className="desk-config" aria-label={t(locale,"navSettings")} title={t(locale,"navSettings")}
          aria-current={section==="settings"?"page":undefined} onClick={()=>navigate("settings")}>
          <Settings2 size={17}/><span>{t(locale,"navSettings")}</span>
        </button>
            <div className="pd-mode" role="group" aria-label={modeHelp} title={modeLabel}>
              {(["local","ai"] as const).map(key=>
                <button type="button" key={key} aria-pressed={activeMode===key}
                  title={key==="local" ? (zh?"配置离线初筛":"Configure offline screening") : (zh?"配置 AI 初筛":"Configure AI screening")}
                  onClick={()=>navigate("settings",null,key)}>
                  {key==="local" ? (zh?"离线":"Offline") : "AI"}
                </button>)}
            </div></>}
          <div className="desk-account">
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
                  onClick={() => { if(window.innerWidth>1024)setCompact(false);setActorDraft(actor); setEditingActor(true); }}
                >
                  <User size={16} />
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
                onClick={toggleLocale}
              >
                <Globe size={15} />
                {t(locale, "langToggle")}
              </button>
              <button
                type="button"
                className="lang-btn"
                onClick={() => {setMenuOpen(false);setShortcutsOpen(true)}}
                aria-label={locale === "zh" ? "键盘快捷键" : "Keyboard shortcuts"}
                title={locale === "zh" ? "键盘快捷键 (?)" : "Keyboard shortcuts (?)"}
              >
                <Keyboard size={13} />
                <span>?</span>
              </button>
            </div>
          </div>
      </aside>

      <main id="main-content" className="main">
        {webTrial && <><TrialNotice zh={zh}/><TrialExpiry/></>}
        {publicSite && <div className="site-strip">
          <span>{zh ? "虚构案例 · 刷新后重置" : "Fictional case · Reload to reset"}</span>
          <button type="button" className="site-language" lang={zh ? "en" : "zh-CN"} onClick={toggleLocale}>{zh ? "English" : "中文"}</button>
          <a href="https://github.com/OrangQ7/ProofDeck" target="_blank" rel="noopener noreferrer">{zh ? "下载完整版 ↗" : "Get full version ↗"}</a>
        </div>}
        {sample && !publicSite && <div className="sample-notice">
          <span>{webTrial ? (zh ? "虚构示例 · 请返回工作区导入材料" : "Fictional sample · Return to the workspace to import files.") : zh ? "虚构示例 · 仅本地核查，请返回工作区上传资料或启用 AI" : "Fictional sample · Return to your workspace to upload files or enable AI."}</span>
          <a href={zh ? "/" : "/?lang=en"}>{zh ? "返回工作区" : "Exit sample"}</a>
        </div>}
        <ModuleBoundary zh={zh} view={section + "/" + (selectedDealId??"")}>
        <Suspense fallback={loading}>
          {section === "deals" && comparing && compareIds.length >= 2 ? (
            <DealCompareView
              locale={locale}
              dealIds={compareIds}
              onBack={() => setComparing(false)}
              onOpenDeal={(id) => {
                const target = allDeals.find((d) => d.id === id) ?? null;
                setComparing(false);
                setSelectedDeal(target);
              }}
            />
          ) : section === "deals" && !selectedDeal ? (
            <div
              className="pipeline"
              onDragOver={(e) => {
                if (sample || !e.dataTransfer.types.includes("Files")) return;
                e.preventDefault();
                if (!readingDeck) setDragging(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target) setDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleDeckFile(dropped);
              }}
            >
              <header className="page-head">
                <div className="pd-heading">
                  <h1 className="page-title">{t(locale, "navDeals")}</h1>
                  {!sample && sampleCount>0 && <div className="pd-scope">
                    <select value={activeScope} aria-label={zh?"项目范围":"Deal scope"}
                      onChange={e=>changeScope(e.target.value as DealScope)}>
                      <option value="all">{zh?"全部项目":"All deals"} · {allDeals.length}</option>
                      <option value="owned">{zh?"我的项目":"My deals"} · {allDeals.length-sampleCount}</option>
                      <option value="sample">{zh?"示例项目":"Samples"} · {sampleCount}</option>
                    </select><ChevronDown size={14} aria-hidden="true"/>
                  </div>}
                  {deals.length > 0 && <button type="button" className="overview-toggle"
                    aria-expanded={showOverview} onClick={toggleOverview}>
                    {locale === "zh" ? (showOverview ? "收起概览" : "组合概览") : (showOverview ? "Hide overview" : "Overview")}
                    <ChevronDown size={15} aria-hidden="true"/>
                  </button>}
                  {!showOverview && deals.length>0 && <span className="pd-short">
                    {locale==="zh"?`共 ${counts.all} 个项目 · ${counts.openConflicts} 项冲突待核实`:`${counts.all} deals · ${counts.openConflicts} open conflicts`}
                  </span>}
                </div>
                {publicSite && <div className="site-actions">
                  <a className="btn-secondary" href={"/review?lang="+locale} target="_blank" rel="noopener noreferrer"><Upload size={15}/>{zh ? "核对我的材料" : "Check my files"}</a>
                  {deals[0] && <button type="button" className="btn-primary" onClick={() => navigate("deals", deals[0].id, undefined, true)}>{zh ? "查看收入差异" : "Review ARR gap"} →</button>}
                </div>}
                {!sample && <div className="pipeline-actions">
                  <button type="button" className="btn-secondary"
                    onClick={() => window.location.assign(zh ? "/?sample=cn" : "/?lang=en&sample=uk")}>
                    {zh ? "打开示例" : "Open sample"}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setImportModal({ file: null, preview: null })}
                  >
                    <Plus size={15} />
                    {t(locale, "importBtn")}
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={readingDeck}
                    title={t(locale, "dropHint")}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={15} />
                    {t(locale, readingDeck ? "dropReading" : "dropTitle")}
                  </button>
                </div>}
              </header>

              {showOverview && publicSite && deals[0] ? (
                <Suspense fallback={loading}><SiteOverview id={deals[0].id} zh={zh} open={()=>navigate("deals",deals[0].id,undefined,true)} /></Suspense>
              ) : showOverview && deals.length > 0 ? (
                <section className="overview-tray pd-overview" aria-label={locale === "zh" ? "组合概览" : "Portfolio overview"}>
                  <PortfolioSnapshot locale={locale} counts={counts} filter={filter} onFilter={next=>{setFilter(next);setQuery("");
                      if(window.innerWidth<=760) document.getElementById("deal-grid")?.scrollIntoView({block:"start"});
                    }}
                    includesSamples={includesSamples}/>
                  <Suspense fallback={loading}><PipelineCharts locale={locale} deals={deals} onSelectDeal={d=>{setInitialDealTab(null);setSelectedDeal(d)}} /></Suspense>
                </section>
              ) : null}

              <input
                ref={fileInputRef}
                className="hidden-input"
                type="file"
                accept=".pdf,.pptx,.docx,.xlsx,.csv,.md,.txt"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  e.target.value = "";
                  if (chosen) void handleDeckFile(chosen);
                }}
              />

              {error ? (
                <div className="banner-error">
                  <span>{error}</span>
                  <button type="button" className="btn-secondary" onClick={() => {void loadDeals();void readRuntime()}}>
                    {t(locale, "retry")}
                  </button>
                </div>
              ) : null}

              <div id="deal-grid" className="pd-deal-grid">
              {deals.length > 0 && <div className="toolbar">
                <SlidingTabContainer activeKey={filter} className="filter-tabs" role="tablist">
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
                  {!query ? <kbd className="search-kbd" aria-hidden="true">/</kbd> :
                    <button className="pd-clear" type="button" aria-label={locale==="zh"?"清空搜索":"Clear search"}
                      onClick={()=>{setQuery("");searchInputRef.current?.focus()}}>×</button>}
                </div>
              </div>}

              {!loaded && !error && loading}
              {loaded && selectedDealId && !selectedDeal && !error && <div className="banner-error" role="status">
                {zh?"未找到该项目，可能已移除。":"Deal unavailable. It may have been removed."}
                <button type="button" className="btn-secondary" onClick={()=>navigate("deals")}>{t(locale,"backToDeals")}</button>
              </div>}
              {loaded && deals.length === 0 && !error && (
                <div className="table-wrap">
                  <div className="empty-state">
                    <h3>{activeScope==="owned" ? (zh?"还没有自己的项目":"No personal deals yet") : t(locale, "emptyTitle")}</h3>
                    <p>{t(locale, "emptyBody")}</p>
                  </div>
                </div>
              )}
              {deals.length > 0 && (
                <DealTriageTable
                  locale={locale}
                  deals={visibleDeals}
                  sortField={sortField}
                  selectedIds={compareIds}
                  onToggleSelect={(id) =>
                    setCompareIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length < 4 ? [...cur, id] : cur))
                  }
                  ascending={ascending}
                  onSort={field=>{setAscending(field===sortField ? !ascending : false);setSortField(field)}}
                  onSelectDeal={(deal) => {
                    setInitialDealTab(null);
                    setSelectedDeal(deal);
                  }}
                  onOpenDd={(deal) => {
                    setInitialDealTab("dd");
                    setSelectedDeal(deal);
                  }}
                />
              )}

              </div>

              {compareIds.length > 0 ? (
                <div className="compare-float-bar">
                  <span>
                    {locale === "zh"
                      ? `已选 ${compareIds.length} 家公司（最多 4 家）`
                      : `${compareIds.length} deal(s) selected (max 4)`}
                  </span>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button type="button" className="btn-secondary" onClick={() => setCompareIds([])}>
                      {locale === "zh" ? "清空" : "Clear"}
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={compareIds.length < 2}
                      onClick={() => setComparing(true)}
                    >
                      <GitCompare size={14} />
                      {locale === "zh" ? `对比项目 (${compareIds.length})` : `Compare (${compareIds.length})`}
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
              runtime={runtime} onRuntime={acceptRuntime}
              initialTab={initialDealTab ?? undefined}
              valuationPanel={valuationPanel}
              onBack={() => { setInitialDealTab(null); setSelectedDeal(null); }}
              onMutated={loadDeals}
            />
          ) : section === "portfolio" ? (
            <FundPortfolioSimPanel locale={locale} onBack={() => navigate("deals")} />
          ) : section === "memory" ? (
            <MemoryLedger deals={deals} locale={locale} onBack={() => navigate("deals")} />
          ) : (
            <FundSettingsPanel modeRequest={modeRequest} onRuntime={acceptRuntime} locale={locale} onBack={() => navigate("deals")} />
          )}
        </Suspense>
        </ModuleBoundary>
      </main>

      <Suspense fallback={loading}>
        {intakeOpen ? (
          <ChannelIntakeModal
            locale={locale}
            onClose={() => setIntakeOpen(false)}
            onImportedDeal={openImportedDeal}
          />
        ) : null}

        {importModal ? (
          <ImportModal
            locale={locale}
            runtime={runtime} onRuntime={acceptRuntime}
            file={importModal.file}
            preview={importModal.preview}
            onClose={() => setImportModal(null)}
            onCreated={openImportedDeal}
          />
        ) : null}
      </Suspense>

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
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void handleDeckFile(dropped);
          }}
        >
          <div className="global-drop-card">
            <div className="global-drop-icon" aria-hidden="true">
              <Upload size={26} />
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 6 }}>
              {t(locale, "dropActive")}
            </div>
            <div style={{ fontSize: 13, color: "var(--ink-muted)" }}>
              {t(locale, "dropHint")}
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
        onSelectDeal={deal => navigate("deals", deal.id)}
        onNavigate={navigate}
        onNewDeal={() => setImportModal({ file: null, preview: null })}
        onOpenIntake={() => setIntakeOpen(true)}
        onToggleLocale={toggleLocale}
      />
    </div>
  );
}
