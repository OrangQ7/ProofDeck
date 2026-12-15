import { AlertTriangle, Check, CheckCircle2, Plus, ShieldCheck, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { vcApi, type MemoryItem } from "../api";
import type { Locale } from "../i18n";

const TYPE_META: Record<MemoryItem["memoryType"], { zh: string; en: string }> = {
  fund: { zh: "基金长期规则", en: "Fund Rule" },
  decision: { zh: "历史人工决策", en: "Decision" },
  evidence: { zh: "已核实证据", en: "Evidence" },
  deal_history: { zh: "筛选轨迹", en: "Deal History" },
};

const STATUS_META: Record<MemoryItem["status"], { zh: string; en: string; cls: string }> = {
  candidate: { zh: "候选", en: "Candidate", cls: "pill-watch" },
  reviewed: { zh: "已复核", en: "Reviewed", cls: "pill-neutral" },
  approved: { zh: "已批准生效", en: "Approved", cls: "pill-proceed" },
  rejected: { zh: "已拒绝", en: "Rejected", cls: "pill-reject" },
  superseded: { zh: "已替代", en: "Superseded", cls: "pill-neutral" },
};

const VERDICT_MAP: Record<string, { zh: string; en: string }> = {
  proceed: { zh: "建议推进", en: "Proceed" },
  watch_requires_review: { zh: "复核后决定", en: "Review required" },
  watch: { zh: "观察补料", en: "Watch" },
  reject: { zh: "建议放弃", en: "Pass" },
};

function formatMemoryContent(raw: string, locale: Locale): { summary: string; audit: string | null } {
  const zh = locale === "zh";
  const hasInternal = /Run\s+[a-f0-9-]{8,}|watch_requires_review|Score\s+\d+|Coverage\s+\d+%/i.test(raw);
  if (!hasInternal) return { summary: raw, audit: null };
  const score = raw.match(/Score\s+(\d+(?:\.\d+)?)/i)?.[1];
  const cov = raw.match(/Coverage\s+(\d+(?:\.\d+)?%)/i)?.[1];
  const verdictKey = raw.match(/\b(watch_requires_review|proceed|watch|reject)\b/i)?.[1]?.toLowerCase();
  const verdictText = verdictKey && VERDICT_MAP[verdictKey] ? VERDICT_MAP[verdictKey][locale] : null;
  const parts: string[] = [];
  if (verdictText) parts.push(zh ? `模型建议：${verdictText}` : `Model call: ${verdictText}`);
  if (score) parts.push(zh ? `初筛评分 ${score}` : `Score ${score}`);
  if (cov) parts.push(zh ? `引用覆盖 ${cov}` : `Citation coverage ${cov}`);
  const summary = parts.length > 0
    ? parts.join(" · ")
    : raw.replace(/Run\s+[a-f0-9-]{8,}\s*[·:|-]?\s*/gi, "").trim();
  return { summary, audit: raw };
}

export function MemoryLedger({ locale }: { locale: Locale }) {
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [memoryScope, setMemoryScope] = useState<"rules" | "history">("rules");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [creating, setCreating] = useState(false);
  const [content, setContent] = useState("");
  const [sector, setSector] = useState("");
  const [stage, setStage] = useState("");
  const [reason, setReason] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await vcApi.memories();
    setItems(res.items);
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
  }), [scopedItems]);

  const visible = useMemo(
    () => (statusFilter === "all" ? scopedItems : scopedItems.filter((i) => i.status === statusFilter)),
    [scopedItems, statusFilter]
  );

  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    setBusyId("new");
    setMsg(null);
    try {
      await vcApi.createMemory({
        memoryType: "fund",
        content: content.trim(),
        reason: reason.trim() || "Added fund rule in web ledger",
        ...(stage.trim() ? { stage: stage.trim() } : {}),
        ...(sector.trim() ? { sector: sector.trim() } : {}),
      });
      setContent("");
      setSector("");
      setStage("");
      setReason("");
      setCreating(false);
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

  return (
    <div>
      <header className="page-head">
        <div>
          <h1 className="page-title">{locale === "zh" ? "受控机构记忆" : "Institutional Memory"}</h1>
          <div className="ws-sub">
            {locale === "zh"
              ? "只有经「候选 → 复核 → 批准」的记忆才会进入未来 AI 评分上下文；禁止 AI 自动写入长期记忆。"
              : "Only human-reviewed and approved memories enter future AI screening context."}
          </div>
        </div>
        <button type="button" className="btn-primary" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => setCreating((v) => !v)}>
          <Plus size={15} />
          {locale === "zh" ? "新增基金规则" : "Add fund rule"}
        </button>
      </header>

      <section className="kpi-strip">
        <div className="kpi-item">
          <span className="kpi-label">{locale === "zh" ? "已批准生效" : "Approved"}</span>
          <span className="kpi-value tabular" style={{ color: "var(--proceed-fg)" }}>{counts.approved}</span>
        </div>
        <div className="kpi-item">
          <span className="kpi-label">{locale === "zh" ? "待复核候选" : "Candidates"}</span>
          <span className="kpi-value tabular">{counts.candidate}</span>
        </div>
        <div className="kpi-item">
          <span className="kpi-label">{locale === "zh" ? "待最终批准" : "Reviewed"}</span>
          <span className="kpi-value tabular">{counts.reviewed}</span>
        </div>
        <div className="kpi-item">
          <span className="kpi-label">{locale === "zh" ? "已拒绝" : "Rejected"}</span>
          <span className="kpi-value tabular">{counts.rejected}</span>
        </div>
      </section>

      {msg ? <div className="status-toast">{msg}</div> : null}

      {creating ? (
        <form onSubmit={(e) => void submitNew(e)} className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>{locale === "zh" ? "新增基金长期投研规则" : "New Fund Investment Rule"}</h2>
          </div>
          <div className="form-grid" style={{ marginTop: 0 }}>
            <div className="form-field full">
              <label>{locale === "zh" ? "规则内容（必填）" : "Rule content (required)"}</label>
              <textarea
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={locale === "zh" ? "例如：B2B AI 软件项目若毛利率低于 60%，通常隐含大量一次性外包定制，商业模式最高不超过 2/4。" : "e.g. Enterprise AI deals with gross margin below 60% require services-revenue scrutiny."}
                required
                style={{ padding: 10, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
              />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "适用阶段（留空=全部）" : "Stage scope (optional)"}</label>
              <input value={stage} onChange={(e) => setStage(e.target.value)} placeholder="Seed / Series A" />
            </div>
            <div className="form-field">
              <label>{locale === "zh" ? "适用赛道（留空=全部）" : "Sector scope (optional)"}</label>
              <input value={sector} onChange={(e) => setSector(e.target.value)} placeholder="B2B AI" />
            </div>
            <div className="form-field full">
              <label>{locale === "zh" ? "沉淀理由" : "Rationale"}</label>
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={locale === "zh" ? "例如：投委会复盘 2025 年失败案例总结" : "IC retrospective finding"} />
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

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 14, flexWrap: "wrap" }}>
        <div className="ws-tabs" role="tablist" style={{ margin: 0 }}>
          <button
            type="button"
            role="tab"
            aria-selected={memoryScope === "rules"}
            className={`ws-tab ${memoryScope === "rules" ? "is-active" : ""}`}
            onClick={() => { setMemoryScope("rules"); setStatusFilter("all"); }}
          >
            {locale === "zh" ? `可复用经验与规则 (${scopeCounts.rules})` : `Reusable Rules (${scopeCounts.rules})`}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={memoryScope === "history"}
            className={`ws-tab ${memoryScope === "history" ? "is-active" : ""}`}
            onClick={() => { setMemoryScope("history"); setStatusFilter("all"); }}
          >
            {locale === "zh" ? `自动初筛运行轨迹 (${scopeCounts.history})` : `Screening Logs (${scopeCounts.history})`}
          </button>
        </div>
        <span className="muted-copy" style={{ fontSize: 12 }}>
          {memoryScope === "rules"
            ? (locale === "zh" ? "沉淀基金投资规则、行业经验与历史人工决策" : "Fund rules, sector lessons & partner decisions")
            : (locale === "zh" ? "系统自动初筛留痕（仅供回溯参考，不建议直接批准为长期规则）" : "Automated screening run history for audit reference")}
        </span>
      </div>

      <div className="toolbar">
        <div className="filter-tabs">
          {(
            [
              ["all", locale === "zh" ? "全部" : "All", counts.all],
              ["approved", locale === "zh" ? "已批准生效" : "Approved", counts.approved],
              ["candidate", locale === "zh" ? "候选" : "Candidate", counts.candidate],
              ["reviewed", locale === "zh" ? "已复核" : "Reviewed", counts.reviewed],
              ["rejected", locale === "zh" ? "已拒绝" : "Rejected", counts.rejected],
            ] as const
          ).map(([key, label, cnt]) => (
            <button
              key={key}
              type="button"
              className={`filter-tab ${statusFilter === key ? "is-active" : ""}`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
              <span className="filter-count tabular">{cnt}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="mem-list">
        {visible.length === 0 ? (
          <div className="table-wrap">
            <div className="empty-state">
              <h3>
                {memoryScope === "rules"
                  ? (locale === "zh" ? "尚未沉淀可复用的基金规则" : "No reusable fund rules yet")
                  : (locale === "zh" ? "暂无该状态的运行轨迹" : "No screening logs in this status")}
              </h3>
              {memoryScope === "rules" ? (
                <p>
                  {locale === "zh"
                    ? "点击右上角「新增基金规则」，沉淀例如“工业 SaaS 留存率核实需按客户收入明细”这类可复用经验；自动初筛轨迹已归入右侧「自动初筛运行轨迹」标签。"
                    : "Click \"Add fund rule\" to capture reusable institutional lessons. Automated screening runs are separated under Screening Logs."}
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          visible.map((item) => {
            const st = STATUS_META[item.status];
            return (
              <article key={item.id} className="panel mem-card">
                <div className="mem-card-top">
                  <div className="mem-badges">
                    <span className={`pill ${st.cls}`}>{st[locale]}</span>
                    <span className="pill pill-neutral">{TYPE_META[item.memoryType][locale]}</span>
                    {item.companyName ? <span className="mem-scope">{item.companyName}</span> : null}
                    {item.stage ? <span className="mem-scope">{item.stage}</span> : null}
                    {item.sector ? <span className="mem-scope">{item.sector}</span> : null}
                  </div>
                  <div className="mem-validity">
                    {item.sourceValid ? (
                      <span style={{ color: "var(--proceed-fg)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <ShieldCheck size={13} />
                        {locale === "zh" ? "来源有效" : "Valid"}
                      </span>
                    ) : (
                      <span style={{ color: "var(--reject-fg)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <AlertTriangle size={13} />
                        {item.sourceIssue || (locale === "zh" ? "来源失效" : "Source invalid")}
                      </span>
                    )}
                  </div>
                </div>

                {(() => {
                  const formatted = formatMemoryContent(item.content, locale);
                  return (
                    <>
                      <p className="mem-content">{formatted.summary}</p>
                      {formatted.audit ? (
                        <details style={{ marginBottom: 10, fontSize: 12, color: "var(--ink-muted)" }}>
                          <summary style={{ cursor: "pointer" }}>{locale === "zh" ? "审计详情（运行编号与原始记录）" : "Audit details (run ID & raw record)"}</summary>
                          <div style={{ marginTop: 4, fontFamily: "var(--font-mono)", fontSize: 11.5, wordBreak: "break-all" }}>{formatted.audit}</div>
                        </details>
                      ) : null}
                    </>
                  );
                })()}

                <div className="mem-card-foot">
                  <span className="company-sub">
                    {item.createdBy === "screening-agent" ? (locale === "zh" ? "自动初筛引擎" : "Screening engine") : item.createdBy} · {new Date(item.createdAt).toLocaleString()}
                  </span>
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
                        {locale === "zh" ? "批准生效" : "Approve"}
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
