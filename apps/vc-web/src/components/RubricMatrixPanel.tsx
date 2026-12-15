import { AlertCircle, CheckCircle2, FileText, Info, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";

import type { EvidenceItem, WorkspaceCriterion, WorkspaceRun } from "../api";
import type { Locale } from "../i18n";
import { criterionLabel, dimensionLabel, rationaleLabel, sourceLabel } from "../text";
import { AnimatedNumber, SlidingTabContainer } from "./MotionPrimitives";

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

type MatrixFilter = "all" | "strong" | "low" | "unknown";

interface RubricMatrixPanelProps {
  locale: Locale;
  run: WorkspaceRun;
  evidenceMap: Map<string, EvidenceItem>;
  onOpenEvidence: (id: string) => void;
  onRunScreening?: () => void;
  busy?: boolean;
}

function dedupeCitations(
  ids: string[],
  evidenceMap: Map<string, EvidenceItem>,
  zh: boolean,
): Array<{ id: string; label: string; count: number; quote: string }> {
  const groups = new Map<string, { id: string; label: string; count: number; quote: string }>();
  for (const id of ids) {
    const ev = evidenceMap.get(id);
    if (!ev) continue;
    const label = sourceLabel(ev.materialTitle, ev.locationValue, zh);
    const existing = groups.get(label);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(label, { id, label, count: 1, quote: ev.quotedText ?? "" });
    }
  }
  return Array.from(groups.values());
}

export function RubricMatrixPanel({
  locale,
  run,
  evidenceMap,
  onOpenEvidence,
  onRunScreening,
  busy = false,
}: RubricMatrixPanelProps) {
  const zh = locale === "zh";
  const [filter, setFilter] = useState<MatrixFilter>("all");

  const stats = useMemo(() => {
    const total = run.criteria.length;
    const scored = run.criteria.filter((c) => c.rawScore !== null);
    const strong = scored.filter((c) => (c.rawScore ?? 0) >= 3);
    const mid = scored.filter((c) => c.rawScore === 2);
    const low = scored.filter((c) => (c.rawScore ?? 0) <= 1);
    const unknown = run.criteria.filter((c) => c.rawScore === null);
    const verified = scored.filter((c) => c.verified);
    const isOffline =
      Boolean(run.model?.startsWith("local-")) ||
      run.criteria.some((c) => /^Offline heuristic/i.test(c.rationale ?? ""));
    return { total, scored: scored.length, strong: strong.length, mid: mid.length, low: low.length, unknown: unknown.length, verified: verified.length, isOffline };
  }, [run]);

  const dimGroups = useMemo(() => {
    return DIM_KEYS.map((dimKey) => {
      const allInDim = run.criteria.filter((c) => c.dimensionKey === dimKey);
      const scoredInDim = allInDim.filter((c) => c.rawScore !== null);
      const avg =
        scoredInDim.length > 0
          ? scoredInDim.reduce((s, c) => s + (c.rawScore ?? 0), 0) / scoredInDim.length
          : null;
      const weightPct = allInDim.reduce((s, c) => s + (c.weightBps ?? 0), 0) / 100;
      const visible = allInDim.filter((c) => {
        if (filter === "strong") return c.rawScore !== null && c.rawScore >= 3;
        if (filter === "low") return c.rawScore !== null && c.rawScore <= 1;
        if (filter === "unknown") return c.rawScore === null;
        return true;
      });
      return { dimKey, label: dimensionLabel(dimKey, zh), avg, weightPct, totalInDim: allInDim.length, scoredCount: scoredInDim.length, visible };
    }).filter((g) => g.visible.length > 0);
  }, [run, filter, zh]);

  const toneClass = (c: WorkspaceCriterion) => {
    if (c.rawScore === null) return "is-unknown";
    if (c.rawScore >= 3) return "is-strong";
    if (c.rawScore <= 1) return "is-weak";
    return "is-mid";
  };

  return (
    <div className="rubric-shell panel-reveal">
      {/* Header & Overview Strip */}
      <section className="rubric-header-card">
        <div className="rubric-header-top">
          <div>
            <h2 className="rubric-title">{zh ? "8 维度 16 项评分明细" : "8-Dimension Rubric Ledger"}</h2>
            <p className="rubric-sub">
              {zh
                ? "按 8 大投研维度拆解每项得分、权重占比、判断依据与可追溯原文出处"
                : "Structured breakdown across 8 investment dimensions with weights, rationale, and source citations"}
            </p>
          </div>
          <SlidingTabContainer activeKey={filter} variant="pill" className="filter-tabs" role="tablist">
            {(
              [
                ["all", zh ? "全部" : "All", stats.total],
                ["strong", zh ? "长板 (3–4)" : "Strong (3–4)", stats.strong],
                ["low", zh ? "低分 (0–1)" : "Low (0–1)", stats.low],
                ["unknown", zh ? "缺失信息" : "Missing", stats.unknown],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                data-active={filter === key ? "true" : undefined}
                className={`filter-tab ${filter === key ? "is-active" : ""}`}
                onClick={() => setFilter(key)}
              >
                {label}
                <span className="filter-count tabular">{count}</span>
              </button>
            ))}
          </SlidingTabContainer>
        </div>

        {/* Compact 4-stat KPI strip */}
        <div className="rubric-kpi-row">
          <div className="rubric-kpi">
            <span className="rubric-kpi-label">{zh ? "已评分项数" : "Scored items"}</span>
            <div className="rubric-kpi-val tabular">
              <AnimatedNumber value={stats.scored} animateOnMount />
              <span className="rubric-kpi-denom"> / {stats.total}</span>
            </div>
            <div className="rubric-kpi-bar">
              <div style={{ width: `${stats.total ? Math.round((stats.scored / stats.total) * 100) : 0}%`, background: "var(--navy-700, #14306B)" }} />
            </div>
          </div>
          <div className="rubric-kpi">
            <span className="rubric-kpi-label">{zh ? "长板项 (3–4分)" : "Strengths (3–4)"}</span>
            <div className="rubric-kpi-val tabular" style={{ color: stats.strong > 0 ? "var(--proceed-fg)" : "var(--ink-muted)" }}>
              <AnimatedNumber value={stats.strong} animateOnMount />
            </div>
            <span className="rubric-kpi-note">{zh ? "构成核心投资亮点" : "Core conviction drivers"}</span>
          </div>
          <div className="rubric-kpi">
            <span className="rubric-kpi-label">{zh ? "中性 / 待核实 (2分)" : "Neutral (2)"}</span>
            <div className="rubric-kpi-val tabular" style={{ color: stats.mid > 0 ? "var(--watch-fg)" : "var(--ink-muted)" }}>
              <AnimatedNumber value={stats.mid} animateOnMount />
            </div>
            <span className="rubric-kpi-note">{zh ? `已核实 ${stats.verified} 项` : `${stats.verified} verified`}</span>
          </div>
          <div className="rubric-kpi">
            <span className="rubric-kpi-label">{zh ? "低分或缺失" : "Low / Missing"}</span>
            <div className="rubric-kpi-val tabular" style={{ color: stats.low + stats.unknown > 0 ? "var(--reject-fg)" : "var(--proceed-fg)" }}>
              <AnimatedNumber value={stats.low + stats.unknown} animateOnMount />
            </div>
            <span className="rubric-kpi-note">
              {zh ? `低分 ${stats.low} · 缺失 ${stats.unknown}` : `${stats.low} low · ${stats.unknown} missing`}
            </span>
          </div>
        </div>

        {/* Single contextual banner for offline rule runs */}
        {stats.isOffline ? (
          <div className="rubric-offline-notice">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <Info size={16} style={{ color: "var(--navy-700, #14306B)", marginTop: 2, flexShrink: 0 }} />
              <div>
                <strong>{zh ? "当前为离线规则初筛" : "Offline Rule-Based Screening"}</strong>
                <p>
                  {zh
                    ? "系统已自动从商业计划书中匹配各维度原文出处，有证据的条目暂按中性 2/4 计分。在「基金设置」接入大模型后，点击重跑即可获得深度投研评语与区分度评分。"
                    : "Evidence citations were routed automatically and scored neutral 2/4. Configure an LLM in Fund Settings and re-run for full analytical scoring."}
                </p>
              </div>
            </div>
            {onRunScreening ? (
              <button type="button" className="btn-secondary" disabled={busy} onClick={onRunScreening} style={{ flexShrink: 0 }}>
                <Sparkles size={13} />
                {zh ? "重新初筛" : "Re-run"}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* 2-Column Bento Dimension Grid */}
      {dimGroups.length === 0 ? (
        <div className="rubric-empty">
          <CheckCircle2 size={20} style={{ color: "var(--proceed-fg)" }} />
          <span>{zh ? "当前筛选条件下没有符合的评分项。" : "No criteria match this filter."}</span>
        </div>
      ) : (
        <div className="rubric-grid stagger-list">
          {dimGroups.map((group) => {
            const dimTone =
              group.avg === null ? "is-unknown" : group.avg >= 3 ? "is-strong" : group.avg <= 1.5 ? "is-weak" : "is-mid";
            return (
              <section key={group.dimKey} className="rubric-dim-card">
                <header className="rubric-dim-head">
                  <div className="rubric-dim-title-wrap">
                    <h3>{group.label}</h3>
                    <span className="rubric-weight-pill tabular">
                      {zh ? `权重 ${group.weightPct.toFixed(0)}%` : `${group.weightPct.toFixed(0)}% wt`}
                    </span>
                  </div>
                  <div className="rubric-dim-score-wrap">
                    {group.avg !== null ? (
                      <>
                        <div className="rubric-dim-bar" aria-hidden="true">
                          <div className={`rubric-dim-bar-fill ${dimTone}`} style={{ width: `${(group.avg / 4) * 100}%` }} />
                        </div>
                        <span className={`rubric-dim-avg tabular ${dimTone}`}>
                          {group.avg.toFixed(1)}<small>/4</small>
                        </span>
                      </>
                    ) : (
                      <span className="pill pill-neutral">{zh ? "待补充" : "Missing"}</span>
                    )}
                  </div>
                </header>

                <div className="rubric-crit-list">
                  {group.visible.map((item) => {
                    const tone = toneClass(item);
                    const cites = dedupeCitations(item.evidenceIds, evidenceMap, zh);
                    const labelText = criterionLabel(item.label, zh);
                    const rationaleText = rationaleLabel(item.rationale, zh);
                    return (
                      <article key={item.criterionKey} className={`rubric-crit-item ${tone}`}>
                        <div className="rubric-crit-top">
                          <div className="rubric-crit-name-wrap">
                            <span className="rubric-crit-name">{labelText}</span>
                            {item.weightBps != null ? (
                              <span className="rubric-crit-weight tabular">{(item.weightBps / 100).toFixed(1)}%</span>
                            ) : null}
                            {item.confidence != null && !stats.isOffline ? (
                              <span className="rubric-crit-conf tabular">
                                {zh ? `置信度 ${Math.round(item.confidence * 100)}%` : `${Math.round(item.confidence * 100)}% conf`}
                              </span>
                            ) : null}
                          </div>

                          <div className="rubric-crit-score">
                            {item.rawScore === null ? (
                              <span className="pill pill-neutral" style={{ gap: 4 }}>
                                <AlertCircle size={11} />
                                {zh ? "信息缺失" : "Missing"}
                              </span>
                            ) : (
                              <>
                                <div className="rubric-segs" aria-hidden="true">
                                  {[1, 2, 3, 4].map((step) => (
                                    <i key={step} className={step <= item.rawScore! ? tone : ""} />
                                  ))}
                                </div>
                                <strong className={`rubric-score-num tabular ${tone}`}>{item.rawScore}/4</strong>
                                {item.verified ? (
                                  <span className="pill pill-proceed" style={{ fontSize: 10.5, padding: "1px 7px" }}>
                                    {zh ? "已核实" : "Verified"}
                                  </span>
                                ) : (
                                  <span
                                    className="badge-unverified"
                                    title={zh ? "仅依据项目方自述材料，尚未完成交叉核实" : "Based only on founder-supplied material"}
                                  >
                                    {zh ? "未核实" : "Unverified"}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {rationaleText ? <p className="rubric-crit-rationale">{rationaleText}</p> : null}

                        {cites.length > 0 ? (
                          <div className="rubric-cite-row">
                            {cites.slice(0, 3).map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                className="rubric-cite-chip"
                                title={c.quote ? c.quote.slice(0, 180) : c.label}
                                onClick={() => onOpenEvidence(c.id)}
                              >
                                <FileText size={11} />
                                <span>{c.label}</span>
                                {c.count > 1 ? <em className="rubric-cite-count tabular">×{c.count}</em> : null}
                              </button>
                            ))}
                            {cites.length > 3 ? (
                              <span className="rubric-cite-more tabular">
                                {zh ? `+${cites.length - 3} 处出处` : `+${cites.length - 3} more`}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
