import { AlertTriangle, Check, CheckCircle2, Plus, ShieldCheck, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { vcApi, type DashboardDeal, type MemoryItem } from "../api";
import type { Locale } from "../i18n";
import { memoryDisplay } from "../memory-display";
import "../styles/memory-ledger.css";
import { LoadFailure } from "./LoadFailure";

const TYPE_META: Record<MemoryItem["memoryType"], { zh: string; en: string }> = {
  fund: { zh: "基金长期规则", en: "Fund Rule" },
  decision: { zh: "历史人工决策", en: "Decision" },
  evidence: { zh: "已核实证据", en: "Evidence" },
  deal_history: { zh: "筛选轨迹", en: "Deal History" },
};

const STATUS_META: Record<MemoryItem["status"], { zh: string; en: string; cls: string }> = {
  candidate: { zh: "候选", en: "Candidate", cls: "pill-watch" },
  reviewed: { zh: "已复核", en: "Reviewed", cls: "pill-neutral" },
  approved: { zh: "已批准", en: "Approved", cls: "pill-proceed" },
  rejected: { zh: "已拒绝", en: "Rejected", cls: "pill-reject" },
  superseded: { zh: "已替代", en: "Superseded", cls: "pill-neutral" },
};

export function MemoryLedger({ locale, onBack, deals }: { locale: Locale; onBack: () => void; deals: DashboardDeal[] }) {
  const dealsById = useMemo(() => new Map(deals.map(deal => [deal.id, deal])), [deals]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [chosenScope, setMemoryScope] = useState<"rules" | "history" | null>(null);
  const memoryScope = chosenScope ?? (items.length > 0 && items.every(i => i.memoryType === "deal_history") ? "history" : "rules");
  const newRuleRef = useRef<string | null>(null);
  const zh = locale === "zh";
  const timestamp = useMemo(() => new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", {
    year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit",hour12:false
  }),[zh]);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [creating, setCreating] = useState(false);
  const [content, setContent] = useState("");
  const [sector, setSector] = useState("");
  const [stage, setStage] = useState("");
  const [reason, setReason] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await vcApi.memories();
      setItems(res.items);
      setLoaded(true);
    } catch (error) {
      setLoadError(error);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const scopedItems = useMemo(
    () =>
      items.filter((i) =>
        memoryScope === "rules" ? i.memoryType !== "deal_history" : i.memoryType === "deal_history"
      ),
    [items, memoryScope]
  );

  const scopeCounts = useMemo(
    () => ({
      rules: items.filter((i) => i.memoryType !== "deal_history").length,
      history: items.filter((i) => i.memoryType === "deal_history").length,
    }),
    [items]
  );

  const counts = useMemo(() => ({
    all: scopedItems.length,
    approved: scopedItems.filter((i) => i.status === "approved").length,
    candidate: scopedItems.filter((i) => i.status === "candidate").length,
    reviewed: scopedItems.filter((i) => i.status === "reviewed").length,
    rejected: scopedItems.filter((i) => i.status === "rejected").length,
    superseded: scopedItems.filter((i) => i.status === "superseded").length,
  }), [scopedItems]);

  const visible = useMemo(
    () => (statusFilter === "all" ? scopedItems : scopedItems.filter((i) => i.status === statusFilter)),
    [scopedItems, statusFilter]
  );

  useEffect(() => {
    const id = newRuleRef.current;
    if (!id || memoryScope !== "rules") return;
    const row = document.getElementById("ledger-"+id);
    if (row) {
      row.focus({ preventScroll:true });
      row.scrollIntoView({ block:"nearest" });
      newRuleRef.current = null;
    }
  }, [visible, memoryScope]);

  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    setBusyId("new");
    setMsg(null);
    try {
      const created = await vcApi.createMemory({
        memoryType: "fund",
        content: content.trim(),
        reason: reason.trim() || "Added fund rule in web ledger",
        ...(stage.trim() ? { stage: stage.trim() } : {}),
        ...(sector.trim() ? { sector: sector.trim() } : {}),
      });
      newRuleRef.current = created.id;
      setItems(prev => [created,...prev.filter(i => i.id !== created.id)]);
      setContent("");
      setSector("");
      setStage("");
      setReason("");
      setCreating(false);
      setMemoryScope("rules");
      setStatusFilter("all");
      setMsg(locale === "zh" ? "已创建候选记忆，请完成「复核 → 批准」使其在后续筛选生效。" : "Candidate rule created. Review and approve to activate.");
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const act = async (id: string, action: "review" | "approve" | "reject" | "archive") => {
    setBusyId(id);
    setMsg(null);
    try {
      await vcApi.reviewMemory(id, action, `Partner ${action} in web ledger`);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  if (loadError) return <LoadFailure locale={locale} error={loadError} retry={load} onBack={onBack} />;
  if (!loaded) return <div role="status">{locale === "zh" ? "正在加载…" : "Loading…"}</div>;

  return (
    <div className="fund-page memory-page ink-ledger">
      <header className="page-head">
        <div>
          <h1 className="page-title">{locale === "zh" ? "机构记忆" : "Institutional Memory"}</h1>
          <div className="ws-sub">
            {memoryScope === "rules"
              ? (locale === "zh" ? "基金规则和人工决策须经复核、批准，才可用于后续初筛。" : "Only reviewed and approved rules and decisions can inform future screening.")
              : (locale === "zh" ? "初筛记录只供回溯，批准后也不会用于评分。" : "Screening logs are for audit only. Approval does not affect scoring.")}
          </div>
        </div>
        <button type="button" className="btn-primary" style={{ whiteSpace: "nowrap", flexShrink: 0 }} aria-expanded={creating} onClick={() => setCreating((v) => !v)}>
          <Plus size={15} />
          {locale === "zh" ? "新增基金规则" : "Add fund rule"}
        </button>
      </header>

      {msg ? <div className="status-toast" role="status">{msg}</div> : null}

      {creating ? (
        <form onSubmit={(e) => void submitNew(e)} className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>{locale === "zh" ? "新增基金长期投研规则" : "New Fund Investment Rule"}</h2>
          </div>
          <div className="form-grid" style={{ marginTop: 0 }}>
            <div className="form-field full">
              <label htmlFor="ledger-content">{locale === "zh" ? "规则内容（必填）" : "Rule content (required)"}</label>
              <textarea
                rows={3}
                id="ledger-content" value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={locale === "zh" ? "例如：B2B AI 软件项目若毛利率低于 60%，通常隐含大量一次性外包定制，商业模式最高不超过 2/4。" : "e.g. Enterprise AI deals with gross margin below 60% require services-revenue scrutiny."}
                required
                style={{ padding: 10, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
              />
            </div>
            <div className="form-field">
              <label htmlFor="ledger-stage">{locale === "zh" ? "适用阶段（留空=全部）" : "Stage scope (optional)"}</label>
              <input id="ledger-stage" value={stage} onChange={(e) => setStage(e.target.value)} placeholder="Seed / Series A" />
            </div>
            <div className="form-field">
              <label htmlFor="ledger-sector">{locale === "zh" ? "适用赛道（留空=全部）" : "Sector scope (optional)"}</label>
              <input id="ledger-sector" value={sector} onChange={(e) => setSector(e.target.value)} placeholder="B2B AI" />
            </div>
            <div className="form-field full">
              <label htmlFor="ledger-reason">{locale === "zh" ? "沉淀理由" : "Rationale"}</label>
              <input id="ledger-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={locale === "zh" ? "例如：投委会复盘 2025 年失败案例总结" : "IC retrospective finding"} />
            </div>
          </div>
          <div style={{ marginTop: 14, display: "flex", gap: 8 }}>
            <button type="submit" className="btn-primary" disabled={busyId === "new" || !content.trim()}>
              {locale === "zh" ? "创建为候选记忆" : "Create candidate"}
            </button>
            <button type="button" className="btn-secondary" onClick={() => setCreating(false)}>
              {locale === "zh" ? "取消" : "Cancel"}
            </button>
          </div>
        </form>
      ) : null}

      <div className="ledger-nav">
        <div className="ws-tabs" role="tablist" aria-label={zh?"记忆分类":"Memory type"}>
          {(["rules","history"] as const).map(scope=>{
            const title=scope==="rules" ? (zh?"投研规则":"Reusable rules") : (zh?"初筛记录":"Screening logs");
            const active=memoryScope===scope;
            return <button key={scope} type="button" role="tab" id={"tab-"+scope} aria-controls="ledger-items"
              aria-selected={active} tabIndex={active?0:-1} className={"ws-tab"+(active?" is-active":"")}
              onClick={()=>{setMemoryScope(scope);setStatusFilter("all")}}
              onKeyDown={e=>{
                if (!["ArrowRight","ArrowLeft","Home","End"].includes(e.key)) return;
                e.preventDefault();
                const next=e.key==="Home"?"rules":e.key==="End"?"history":scope==="rules"?"history":"rules";
                setMemoryScope(next);setStatusFilter("all");document.getElementById("tab-"+next)?.focus();
              }}>
              {title} <span>{scopeCounts[scope]}</span>
            </button>;
          })}
        </div>
      {scopedItems.length > 0 && <div className="toolbar">
        <div className="filter-tabs">
          {(
            [
              ["all", locale === "zh" ? "全部" : "All", counts.all],
              ["approved", locale === "zh" ? "已批准" : "Approved", counts.approved],
              ["candidate", locale === "zh" ? "候选" : "Candidate", counts.candidate],
              ["reviewed", locale === "zh" ? "已复核" : "Reviewed", counts.reviewed],
              ["rejected", locale === "zh" ? "已拒绝" : "Rejected", counts.rejected],
              ["superseded", STATUS_META.superseded[locale], counts.superseded],
            ] as const
          ).filter(([key,,cnt]) => key !== "superseded" || cnt > 0 || statusFilter === key).map(([key, label, cnt]) => (
            <button
              key={key}
              type="button"
              className={`filter-tab ${statusFilter === key ? "is-active" : ""}`}
              aria-pressed={statusFilter === key}
              onClick={() => setStatusFilter(key)}
            >
              {label}
              <span className="filter-count tabular">{cnt}</span>
            </button>
          ))}
        </div>
      </div>}

      </div>
      <div id="ledger-items" className="mem-list" role="tabpanel" aria-labelledby={"tab-"+memoryScope} key={memoryScope}>
        {visible.length === 0 ? (
          <div className="table-wrap">
            <div className="empty-state">
              <h3>
                {scopedItems.length > 0
                  ? (locale === "zh" ? "当前筛选条件下没有记录" : "No entries match this filter")
                  : memoryScope === "rules"
                    ? (locale === "zh" ? "暂无投研规则" : "No reusable rules yet")
                    : (locale === "zh" ? "暂无初筛记录" : "No screening logs yet")}
              </h3>
              {memoryScope === "rules" && !scopedItems.length && (
                <p>{locale === "zh" ? "可新增基金规则，例如要求核对客户续费明细。" : "Add a fund rule, such as checking renewals against customer invoices."}</p>
              )}
              {!creating && memoryScope==="rules" && !scopedItems.length &&
                <button type="button" className="btn-secondary" onClick={()=>setCreating(true)}>{zh?"创建第一条规则":"Create the first rule"}</button>}
              {scopedItems.length>0 && <button type="button" className="btn-secondary" onClick={()=>setStatusFilter("all")}>{zh?"查看全部":"Show all"}</button>}
            </div>
          </div>
        ) : (
          visible.map((item) => {
            const st = STATUS_META[item.status];
            const createdAt = new Date(item.createdAt);
            const deal = item.dealId ? dealsById.get(item.dealId) : undefined;
            const formatted = memoryDisplay(item, deal, locale);
            const company = item.companyName || deal?.companyName;
            const scope = [company && item.memoryType!=="deal_history" ? TYPE_META[item.memoryType][locale] : null,item.stage,item.sector].filter(Boolean).join(" · ");
            return (
              <article key={item.id} id={"ledger-"+item.id} className="mem-card" tabIndex={-1}>
                <div className="ledger-project">
                  <h3>{company || TYPE_META[item.memoryType][locale]}</h3>
                  {scope && <span>{scope}</span>}
                  <time dateTime={item.createdAt}>{Number.isFinite(createdAt.getTime()) ? timestamp.format(createdAt) : "—"}</time>
                </div>
                <div className="ledger-copy">
                  <p className="mem-content">{item.memoryType==="deal_history" ? formatted.summary.replace(/^(历史初筛|Past screening) · /,"") : formatted.summary}</p>
                  <div className="ledger-origin">
                    <span>{item.createdBy === "screening-agent" ? (zh ? "自动初筛" : "Screening engine") : item.createdBy}</span>
                    {item.sourceValid ? <span><ShieldCheck size={13}/>{zh?"来源有效":"Valid source"}</span> :
                      <span className="ledger-invalid"><AlertTriangle size={13}/>{item.sourceIssue || (zh?"来源失效":"Source invalid")}</span>}
                  </div>
                  {formatted.audit && <details>
                    <summary>{zh?"审计详情":"Audit details"}</summary>
                    <div>{formatted.audit}</div>
                  </details>}
                </div>
                <div className="ledger-review">
                  <span className={"pill "+st.cls}>{st[locale]}</span>
                  <div className="mem-actions">
                    {item.status === "candidate" ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busyId === item.id}
                        onClick={() => void act(item.id, "review")}
                      >
                        <Check size={13} />
                        {locale === "zh" ? "复核通过" : "Mark reviewed"}
                      </button>
                    ) : null}
                    {item.status === "reviewed" ? (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busyId === item.id || !item.sourceValid}
                        onClick={() => void act(item.id, "approve")}
                      >
                        <CheckCircle2 size={13} />
                        {locale === "zh" ? "批准" : "Approve"}
                      </button>
                    ) : null}
                    {item.status !== "rejected" && item.status !== "superseded" ? (
                      <button
                        type="button"
                        className="btn-danger"
                        disabled={busyId === item.id}
                        onClick={() => void act(item.id, "reject")}
                      >
                        <XCircle size={13} />
                        {locale === "zh" ? "拒绝" : "Reject"}
                      </button>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
