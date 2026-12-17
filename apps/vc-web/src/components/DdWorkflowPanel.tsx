import { useCallback, useEffect, useRef, useState } from "react";

import { reviewStatus } from "../memo-review";
import { useActor } from "../actor";
import {
  vcApi as api,
  type DdLine,
  type DdWorkflowDto,
  type DrlItemDto,
  type DrlStatus,
  type IcPlanDto,
  type MitigationType,
  type RevenueQualityInputDto,
  type RevenueType,
  type RiskCategory,
  type RiskDto,
  type RiskLevel,
  type RiskRating,
  type TermAskStatus,
  type TermKey,
} from "../api";
import { JudgmentChange } from "./ValuationDraftPanel";
import { gateSummary, humanizeRiskText, icImpactLabel, noteSummary, releaseCondition, subjectTitle } from "../judgment-display";
import { JudgmentPanel, JudgmentSubject } from "./JudgmentPanel";
import type { Locale } from "../i18n";
import { metricLabel } from "../text";

interface Props {
  dealId: string;
  locale: Locale;
  focusDrlQuery?: string | null;
  onLoaded?: (workflow: DdWorkflowDto) => void;
  /** "dd": risks, judgment, requests. "ic": the gate, the judgment record carried over, and the IC plan. */
  view?: "dd" | "ic";
  /** Opens an on-demand tool (e.g. valuation when a judgment says the price needs another look). */
  onOpenTool?: (tool: "valuation" | "waterfall" | "forensics") => void;
}

const LINES: DdLine[] = ["commercial", "financial", "legal", "hr", "technology"];
const LINE_ZH: Record<DdLine, string> = { commercial: "商业", financial: "财务", legal: "法律", hr: "人力资源", technology: "技术" };
const LINE_EN: Record<DdLine, string> = { commercial: "Commercial", financial: "Financial", legal: "Legal", hr: "People / HR", technology: "Technology" };
const CATEGORIES: RiskCategory[] = ["commercial", "financial", "legal", "hr", "technology", "esg"];
const CATEGORY_ZH: Record<RiskCategory, string> = { commercial: "商业", financial: "财务", legal: "法律", hr: "人力", technology: "技术", esg: "ESG" };
const STATUS_ZH: Record<DrlStatus, string> = { not_requested: "未发送", requested: "已发送", received: "已收到", verified: "已核实", discrepancy: "有出入", not_applicable: "不适用" };
const STATUS_EN: Record<DrlStatus, string> = { not_requested: "Not sent", requested: "Requested", received: "Received", verified: "Verified", discrepancy: "Discrepancy", not_applicable: "N/A" };
const NEEDS_MATERIAL: DrlStatus[] = ["received", "verified", "discrepancy"];
const RATING_ZH: Record<RiskRating, string> = { critical: "严重", significant: "重大", important_controllable: "重要但可控", controlled: "已受控", negligible: "可忽略" };
const RATING_EN: Record<RiskRating, string> = { critical: "Critical", significant: "Significant", important_controllable: "Important but controllable", controlled: "Controlled", negligible: "Negligible" };
const RATING_PILL: Record<RiskRating, string> = { critical: "pill-reject", significant: "pill-reject", important_controllable: "pill-watch", controlled: "pill-proceed", negligible: "pill-neutral" };
const LEVEL_ZH = ["", "低", "中", "高"];
const LEVEL_EN = ["", "Low", "Med", "High"];
const MITIGATION_ZH: Record<MitigationType, string> = { dd_action: "尽调动作", deal_term: "交易条款", post_investment: "投后行动" };
const MITIGATION_EN: Record<MitigationType, string> = { dd_action: "DD action", deal_term: "Deal term", post_investment: "Post-investment" };
const TERM_KEYS: TermKey[] = ["earn_out", "condition_precedent", "escrow_indemnity", "founder_vesting", "key_person", "information_rights", "pro_rata", "protective_provisions", "board_seat", "drag_tag", "redemption_registration", "other"];
const TERM_ZH: Record<TermKey, string> = {
  earn_out: "Earn-out / 对赌挂钩", condition_precedent: "交割前提条件", escrow_indemnity: "托管 / 赔偿条款", founder_vesting: "创始人股份归属", key_person: "关键人条款",
  information_rights: "信息权", pro_rata: "优先认购权", protective_provisions: "保护性条款", board_seat: "董事 / 观察员席位", drag_tag: "拖售 / 跟售", redemption_registration: "回购 / 登记权", other: "其他",
};
const TERM_EN: Record<TermKey, string> = {
  earn_out: "Earn-out", condition_precedent: "Condition precedent", escrow_indemnity: "Escrow / indemnity", founder_vesting: "Founder vesting", key_person: "Key-person clause",
  information_rights: "Information rights", pro_rata: "Pro-rata", protective_provisions: "Protective provisions", board_seat: "Board / observer seat", drag_tag: "Drag / tag-along", redemption_registration: "Redemption / registration", other: "Other",
};
const TERM_STATUS_ZH: Record<TermAskStatus, string> = { proposed: "拟提出", in_term_sheet: "已写入待签 TS", agreed: "已谈定", dropped: "已放弃" };
const TERM_STATUS_EN: Record<TermAskStatus, string> = { proposed: "Proposed", in_term_sheet: "In draft TS", agreed: "Agreed", dropped: "Dropped" };
const REVENUE_TYPES: RevenueType[] = ["subscription", "maintenance", "perpetual_license", "implementation", "services", "other"];
const REVENUE_ZH: Record<RevenueType, string> = { subscription: "订阅 / SaaS", maintenance: "维护费", perpetual_license: "永久授权", implementation: "实施 / 部署", services: "咨询 / 培训", other: "其他" };
const REVENUE_EN: Record<RevenueType, string> = { subscription: "Subscription", maintenance: "Maintenance", perpetual_license: "Perpetual licence", implementation: "Implementation", services: "Services", other: "Other" };

const sectionStyle = { padding: 18, marginBottom: 16 } as const;
const rowStyle = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } as const;
const small = { fontSize: 12, color: "var(--muted)" } as const;
const cell = { padding: "6px 8px", borderBottom: "1px solid var(--border)", verticalAlign: "top", fontSize: 13 } as const;
const numOrNull = (v: string): number | null => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function DdWorkflowPanel({ dealId, locale, focusDrlQuery, onLoaded, view = "dd", onOpenTool }: Props) {
  const zh = locale === "zh";
  const [data, setData] = useState<DdWorkflowDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [icMode, setIcMode] = useState<"read" | "prepare">("read");
  // Set when the panel itself sends the user to a request (an existing duplicate, or from a judgment record).
  const [localFocus, setLocalFocus] = useState<string | null>(null);
  const focus = localFocus ?? focusDrlQuery ?? null;
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const load = useCallback(async () => {
    try {
      const workflow = await api.ddWorkflow(dealId);
      setData(workflow);
      onLoadedRef.current?.(workflow);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [dealId]);

  useEffect(() => { void load(); }, [load]);

  /** Runs a mutation, shows the server's error code on failure, and reloads so every derived rating stays server-computed. */
  const act = useCallback(async (fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(true);
    try {
      await fn();
      if (okMsg) setMsg(okMsg);
      await load();
    } catch (e) {
      setMsg(explainError(e instanceof Error ? e.message : String(e), zh));
    } finally {
      setBusy(false);
    }
  }, [load, zh]);

  if (error) return <div className="banner-error">{error}</div>;
  if (!data) return <div className="muted-copy" style={{ padding: 18 }}>{zh ? "正在加载尽调工作台…" : "Loading DD workspace…"}</div>;

  return (
    <div>
      {msg ? (
        <div className="status-toast" role="status" aria-live="polite" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span>{msg}</span>
          <button type="button" className="icon-btn" aria-label={zh ? "关闭提示" : "Dismiss notice"} onClick={() => setMsg(null)}>×</button>
        </div>
      ) : null}
      {view === "ic" ? (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
            <div className="ws-tabs" role="tablist" style={{ margin: 0 }}>
              <button
                type="button"
                role="tab"
                aria-selected={icMode === "read"}
                className={`ws-tab ${icMode === "read" ? "is-active" : ""}`}
                onClick={() => setIcMode("read")}
              >
                {zh ? "阅读简报" : "Partner brief"}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={icMode === "prepare"}
                className={`ws-tab ${icMode === "prepare" ? "is-active" : ""}`}
                onClick={() => setIcMode("prepare")}
              >
                {zh ? `补齐准备（${data.icReadiness.completeCount}/9）` : `Prepare (${data.icReadiness.completeCount}/9)`}
              </button>
            </div>
            <span style={small}>
              {icMode === "read"
                ? (zh ? "只读投委视角：聚焦结论、阻断与投后计划" : "Read-only IC view: verdict, blockers & plan")
                : (zh ? "分析师编辑视角：补齐 9 要素与条款保护" : "Analyst edit mode: complete 9 IC elements & terms")}
            </span>
          </div>
          {icMode === "read" ? (
            <>
              <ReadinessStrip data={data} zh={zh} />
              <JudgmentDigest data={data} zh={zh} />
              <JudgmentChange data={data} zh={zh} dealId={dealId} />
              <IcPlanReadCard data={data} zh={zh} onSwitchPrepare={() => setIcMode("prepare")} />
            </>
          ) : (
            <>
              <ReadinessStrip data={data} zh={zh} />
              <IcPlanEditor data={data} zh={zh} busy={busy} act={act} dealId={dealId} />
              <TermsAndProtections data={data} zh={zh} busy={busy} act={act} dealId={dealId} />
            </>
          )}
        </>
      ) : (
        <>
          <ReadinessStrip data={data} zh={zh} compact />
          <RiskRegister data={data} zh={zh} busy={busy} act={act} dealId={dealId} onFocusRequest={setLocalFocus} onOpenTool={onOpenTool} />
          <StandaloneJudgmentSection data={data} zh={zh} busy={busy} act={act} dealId={dealId} onFocusRequest={setLocalFocus} onOpenTool={onOpenTool} />
          <RequestList data={data} zh={zh} busy={busy} act={act} dealId={dealId} locale={zh ? "zh" : "en"} setMsg={setMsg} focusDrlQuery={focus} onFocusRequest={setLocalFocus} />
          {/* On demand: entered here once; open by default only when something is already recorded. */}
          <details className="panel" style={{ ...sectionStyle, padding: "12px 18px" }} open={data.termAsks.length > 0 || undefined}>
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 14 }}>{zh ? `待签条款与投资人保护（按需${data.termAsks.length ? ` · 已有 ${data.termAsks.length} 条` : ""}）` : "Term asks & protections (on demand)"}</summary>
            <TermsAndProtections data={data} zh={zh} busy={busy} act={act} dealId={dealId} />
          </details>
          <details className="panel" style={{ ...sectionStyle, padding: "12px 18px" }} open={data.revenueQuality.input.years.length > 0 || undefined}>
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 14 }}>{zh ? "收入质量拆分（按需：怀疑收入口径时再填）" : "Revenue quality split (on demand)"}</summary>
            <RevenueQuality data={data} zh={zh} busy={busy} act={act} dealId={dealId} />
          </details>
        </>
      )}
    </div>
  );
}

/** IC reads the judgment record made during DD; corrections and new records happen once, in DD. */
function JudgmentDigest({ data, zh }: { data: DdWorkflowDto; zh: boolean }) {
  const subjects = data.judgment ?? [];
  const pendingHistorical = data.risks.filter((r) => !r.excludedFromGate && r.falsePositiveEligible);
  return (
    <section className="panel" style={sectionStyle}>
      <h4 style={{ margin: "0 0 8px", fontSize: 14 }}>{zh ? "判断依据" : "Judgment basis"}</h4>
      {subjects.length === 0 ? (
        <p style={small}>
          {pendingHistorical.length > 0
            ? (zh
              ? `当前无新的材料冲突；另有 ${pendingHistorical.length} 项历史误抽待人工复核排除（确认前仍阻断上会）。`
              : `No new material conflicts; ${pendingHistorical.length} historical extraction flag(s) still awaiting reviewer sign-off before clearing IC gate.`)
            : (zh ? "当前无未决的数据冲突。" : "No open conflicted figures.")}
        </p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.6 }}>
          {subjects.map((s) => (
            <li key={s.key}><b>{subjectTitle(s, zh)}</b>{zh ? "：" : " · "}{noteSummary(s.latest, zh)}{s.history.length > 1 ? (zh ? `（共 ${s.history.length} 条记录）` : ` (${s.history.length} records)`) : ""}
              {s.history[1] && s.latest && s.history[1].icImpact !== s.latest.icImpact ? <div><b>{zh ? "判断变化：" : "Changed: "}</b>{icImpactLabel(s.history[1].icImpact, zh)} → {icImpactLabel(s.latest.icImpact, zh)}</div> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function explainError(code: string, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    vc_dd_status_needs_material: ["“已收到 / 已核实 / 有出入”必须先关联一份本项目的资料", "Received / verified / discrepancy must be linked to a document in this deal"],
    vc_dd_material_not_verifiable: ["当前版本没有可核验的原文。请更换资料或重新解析。", "No usable source in this version. Replace or reprocess the document."],
    vc_dd_material_not_in_deal: ["该资料不属于本项目", "That document is not in this deal"],
    vc_dd_risk_conflict_not_dismissed: ["原指标仍有有效冲突，无法排除该风险。", "Evidence for this conflict is still active."],
    vc_dd_risk_reviewer_unassigned: ["待指定复核人：指定前任何风险都不能被排除", "No reviewer assigned: nobody can exclude a risk yet"],
    vc_dd_risk_reviewer_not_authorized: ["只有指定复核人可以确认排除", "Only the designated reviewer can confirm an exclusion"],
    vc_dd_risk_review_evidence_required: ["确认排除需至少引用一条原文证据", "Cite at least one source evidence item to exclude"],
    vc_dd_risk_review_evidence_invalid: ["请重新选择本项目当前有效的原文", "Choose a current source from this deal."],
    vc_judgment_evidence_invalid: ["原文已失效或不属于本项目，请重新选择。", "Source unavailable or superseded. Choose a current passage."],
    vc_dd_risk_reviewer_invalid: ["请填写复核人、授权人和理由", "Enter reviewer, authoriser and reason"],
    vc_dd_risk_not_conflict_derived: ["只有由数据冲突导入的风险可以按误报排除", "Only risks imported from a data conflict can be excluded as false positives"],
    vc_dd_risk_review_invalid: ["请填写复核负责人与理由。", "Enter a reviewer and reason."],
    vc_judgment_value_requires_verification: ["未核实时不能填写核实后数值", "A figure can only be recorded once verified"],
    vc_judgment_verified_needs_evidence: ["已核实需要填写数值并引用至少一条原文", "Verified needs a figure and cited evidence"],
    vc_judgment_next_step_required: ["未核实时请写下一步补件", "Say what is requested next"],
    vc_judgment_invalid: ["请填写核实情况和记录人", "Enter the finding and who recorded it"],
    vc_dd_risk_invalid: ["风险信息不完整", "Risk entry is incomplete"],
    vc_dd_mitigation_invalid: ["缓释措施信息不完整", "Mitigation is incomplete"],
    vc_dd_term_invalid: ["条款信息不完整", "Term is incomplete"],
  };
  const hit = Object.keys(map).find((k) => code.includes(k));
  return hit ? (zh ? map[hit]![0] : map[hit]![1]) : code;
}

type Act = (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>;
interface SectionProps { data: DdWorkflowDto; zh: boolean; busy: boolean; act: Act; dealId: string }

function ReadinessStrip({ data, zh, compact = false }: { data: DdWorkflowDto; zh: boolean; compact?: boolean }) {
  const gate = data.riskGate;
  const gatePill = gate.gate === "blocked" ? "pill-reject" : gate.gate === "conditional" ? "pill-watch" : "pill-proceed";
  const gateText = gate.gate === "blocked"
    ? (zh ? `风险闸门：阻断（${gate.openCritical} 项严重风险）` : `Risk gate: blocked (${gate.openCritical} critical)`)
    : gate.gate === "conditional"
      ? (zh ? `风险闸门：有条件（${gate.openSignificant} 项重大风险）` : `Risk gate: conditional (${gate.openSignificant} significant)`)
      : (zh ? "风险闸门：通过" : "Risk gate: clear");
  const pct = Math.round((data.icReadiness.completeCount / 9) * 100);
  if (compact) {
    return (
      <section className="panel" style={{ padding: "12px 16px", marginBottom: 16 }}>
        <div style={{ ...rowStyle, justifyContent: "space-between" }}>
          <div style={{ ...rowStyle, gap: 10 }}>
            <span className={`pill ${gatePill}`} title={gate.ruleVersion}>{gateText}</span>
            {gate.gate === "blocked" ? (
              <span style={{ fontSize: 13 }}>
                <span style={{ color: "var(--muted)", marginRight: 4 }}>{zh ? "阻断项" : "Blocked by "}</span>
                <strong>{gateSummary(data, zh).blockers.join(zh ? " · " : " · ")}</strong>
              </span>
            ) : (
              <span style={small}>{zh ? "当前无严重阻断项" : "No critical blockers open"}</span>
            )}
          </div>
          <details style={{ fontSize: 12 }}>
            <summary style={{ cursor: "pointer", color: "var(--muted)" }}>{zh ? `上会清单 ${data.icReadiness.completeCount}/9` : `IC checklist ${data.icReadiness.completeCount}/9`}</summary>
            <div className="ic-check-grid" style={{ marginTop: 10 }}>
              {data.icReadiness.components.map((c) => (
                <div key={c.key} className={`ic-check-item is-${c.status}`} title={zh ? c.hintZh : c.hintEn}>
                  <span className="ic-check-dot" aria-hidden="true">{c.status === "complete" ? "✓" : c.status === "partial" ? "◐" : "○"}</span>
                  <span>{zh ? c.labelZh : c.labelEn}</span>
                </div>
              ))}
            </div>
          </details>
        </div>
      </section>
    );
  }
  return (
    <section className="panel" style={{ padding: "18px 20px", marginBottom: 16 }}>
      <div style={{ ...rowStyle, justifyContent: "space-between", marginBottom: 10 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <h4 style={{ margin: 0, fontSize: 14 }}>{zh ? "上会准备度" : "IC Readiness"}</h4>
          <span className="tabular" style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-secondary)" }}>{data.icReadiness.completeCount} / 9</span>
        </div>
        <span className={`pill ${gatePill}`} title={gate.ruleVersion}>{gateText}</span>
      </div>
      <div className="ic-progress-track" role="progressbar" aria-valuenow={data.icReadiness.completeCount} aria-valuemin={0} aria-valuemax={9}>
        <div className="ic-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="ic-check-grid">
        {data.icReadiness.components.map((c) => (
          <div key={c.key} className={`ic-check-item is-${c.status}`} title={zh ? c.hintZh : c.hintEn}>
            <span className="ic-check-dot" aria-hidden="true">{c.status === "complete" ? "✓" : c.status === "partial" ? "◐" : "○"}</span>
            <span>{zh ? c.labelZh : c.labelEn}</span>
          </div>
        ))}
      </div>
      {gate.gate === "blocked" ? (
        <div className="ic-blocker-callout">
          <div style={{ fontSize: 13 }}>
            <span style={{ color: "var(--danger)", fontWeight: 600, marginRight: 6 }}>{zh ? "当前阻断" : "Blocked"}</span>
            <strong>{gateSummary(data, zh).blockers.join(zh ? " · " : " · ")}</strong>
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 3 }}>
            {zh ? "放行路径：" : "To clear: "}{releaseCondition((data.judgment ?? []).find((j) => j.open && j.latest?.status === "verified")?.latest ?? null, zh)}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function LevelSelect({ value, onChange, zh, disabled, allowEmpty }: { value: RiskLevel | null; onChange: (v: RiskLevel | null) => void; zh: boolean; disabled?: boolean; allowEmpty?: boolean }) {
  return (
    <select value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value ? (Number(e.target.value) as RiskLevel) : null)}>
      {allowEmpty ? <option value="">—</option> : null}
      {[1, 2, 3].map((l) => <option key={l} value={l}>{zh ? LEVEL_ZH[l] : LEVEL_EN[l]}</option>)}
    </select>
  );
}

function conflictKeyOf(sourceKey: string | null): string | null {
  if (!sourceKey) return null;
  for (const prefix of ["sanity:sanity-impossible-conflict-", "conflict:"]) {
    if (sourceKey.startsWith(prefix)) return `conflict:${sourceKey.slice(prefix.length)}`;
  }
  return null;
}

/** Only renders conflicts not already embedded inside a Risk Issue Card above. */
function StandaloneJudgmentSection({ data, zh, busy, act, dealId, onFocusRequest, onOpenTool }: SectionProps & { onFocusRequest: (itemKey: string) => void; onOpenTool?: (tool: "valuation" | "waterfall" | "forensics") => void }) {
  const embeddedKeys = new Set(data.risks.map((r) => conflictKeyOf(r.sourceKey)).filter(Boolean));
  const remaining = (data.judgment ?? []).filter((s) => !embeddedKeys.has(s.key));
  if (remaining.length === 0) return null;
  return <JudgmentPanel data={{ ...data, judgment: remaining }} zh={zh} busy={busy} act={act} dealId={dealId} onFocusRequest={onFocusRequest} onOpenTool={onOpenTool} />;
}

function RiskRegister({ data, zh, busy, act, dealId, onFocusRequest, onOpenTool }: SectionProps & { onFocusRequest: (itemKey: string) => void; onOpenTool?: (tool: "valuation" | "waterfall" | "forensics") => void }) {
  const [draft, setDraft] = useState<{ title: string; category: RiskCategory; likelihood: RiskLevel; impact: RiskLevel; exposure: string }>({ title: "", category: "commercial", likelihood: 2, impact: 2, exposure: "" });
  return (
    <section className="panel" style={{ padding: "18px 20px", marginBottom: 16 }}>
      <div style={{ ...rowStyle, justifyContent: "space-between", marginBottom: 12 }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>{zh ? `风险登记（${data.risks.length}）` : `Risk register (${data.risks.length})`}</h4>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void act(async () => {
          const r = await api.ddImportRisks(dealId);
          return r;
        }, zh ? "已从诊断与冲突同步风险" : "Imported risks from diagnostics")}>
          {zh ? "从诊断同步" : "Sync from diagnostics"}
        </button>
      </div>
      <RiskReviewerLine data={data} zh={zh} busy={busy} act={act} dealId={dealId} />
      {(data.unregisteredConflicts ?? []).length > 0 ? (
        <div className="banner-error" style={{ marginBottom: 10, fontSize: 12 }}>
          {zh
            ? `${data.unregisteredConflicts!.length} 项未登记的数据冲突已阻断闸门：${data.unregisteredConflicts!.map((c) => `${metricLabel(c.metricKey, true)}（${c.periodLabel}）`).join("、")}。点“从诊断同步”后可在卡片内挂缓释或复核。`
            : `${data.unregisteredConflicts!.length} pending registration · ${data.unregisteredConflicts!.map((c) => `${metricLabel(c.metricKey, false)} (${c.periodLabel})`).join(", ")}. Sync these to the risk register for review.`}
        </div>
      ) : null}
      {data.risks.length === 0 ? <div className="empty-state">{zh ? "还没有风险条目。点“从诊断同步”或在下方手动添加。" : "No entries in the register yet. Use Sync from diagnostics to add flagged issues."}</div> : null}
      {data.risks.map((risk) => <RiskRow key={risk.id} risk={risk} data={data} zh={zh} busy={busy} act={act} dealId={dealId} onFocusRequest={onFocusRequest} onOpenTool={onOpenTool} />)}
      <div style={{ ...rowStyle, marginTop: 12 }}>
        <input style={{ flex: "1 1 240px" }} placeholder={zh ? "新风险：例如“核心工程师是外包身份”" : "New risk, e.g. core engineers are contractors"} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as RiskCategory })}>
          {CATEGORIES.map((c) => <option key={c} value={c}>{zh ? CATEGORY_ZH[c] : c}</option>)}
        </select>
        <span style={small}>{zh ? "可能性" : "Likelihood"}</span>
        <LevelSelect value={draft.likelihood} zh={zh} onChange={(v) => setDraft({ ...draft, likelihood: v ?? 2 })} />
        <span style={small}>{zh ? "影响" : "Impact"}</span>
        <LevelSelect value={draft.impact} zh={zh} onChange={(v) => setDraft({ ...draft, impact: v ?? 2 })} />
        <input type="number" min="0" style={{ width: 156 }} placeholder={zh ? "敞口金额（可选）" : "Exposure (optional)"} value={draft.exposure} onChange={(e) => setDraft({ ...draft, exposure: e.target.value })} />
        <button type="button" className="btn-primary" disabled={busy || !draft.title.trim()} onClick={() => void act(async () => {
          await api.ddAddRisk(dealId, { category: draft.category, title: draft.title.trim(), likelihood: draft.likelihood, impact: draft.impact, exposureAmount: numOrNull(draft.exposure) });
          setDraft({ ...draft, title: "", exposure: "" });
        })}>{zh ? "添加" : "Add"}</button>
      </div>
    </section>
  );
}

/**
 * False-positive review for a risk imported from a data conflict. Anyone can flag it; only the reviewer designated
 * for this deal can confirm the exclusion, and must cite the source evidence they checked.
 */
function RiskReviewBox({ risk, data, zh, busy, act }: { risk: RiskDto; data: DdWorkflowDto; zh: boolean; busy: boolean; act: Act }) {
  const [actor] = useActor(zh);
  const designated = data.riskReviewer?.reviewer ?? null;
  const reviews = risk.reviewHistory ?? [];
  const mode: "propose" | "exclude" | "reopen" = risk.excludedFromGate ? "reopen" : risk.falsePositiveEligible && designated ? "exclude" : "propose";
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(actor);
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState<string[]>(risk.evidenceIds);
  useEffect(() => { setName((cur) => cur || actor); }, [actor]);
  const labels = data.evidenceLabels ?? {};
  const available = risk.evidenceIds.filter((id) => labels[id]);
  const selected = available.filter((id) => evidence.includes(id));
  const status = risk.excludedFromGate
    ? (zh ? "已排除误报" : "Excluded as false positive")
    : risk.falsePositiveEligible
      ? (designated ? (zh ? `待 ${designated} 确认排除` : `Awaiting ${designated} to exclude`)
        : (zh ? "待排除误报 · 需先指定复核人" : "False positive · assign reviewer first"))
      : (zh ? "计入闸门 · 若为误报可提交复核" : "Active in gate · flag if false positive");
  const buttonText = mode === "reopen" ? (zh ? "重新纳入" : "Reopen") : mode === "exclude" ? (zh ? "确认排除" : "Exclude") : (zh ? "标记误报" : "Flag false positive");
  return (
    <div style={{ margin: "12px 0", padding: "9px 12px", background: "var(--bg-subtle)", border: "1px solid var(--border-rule)", borderRadius: 6 }}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}>{status}</span>
        <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: "4px 10px" }} disabled={busy} onClick={() => setOpen(!open)}>{buttonText}</button>
      </div>
      {open ? (
        <form style={{ display: "grid", gap: 6, marginTop: 8 }} onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await api.ddReviewRisk(risk.id, { action: mode, reviewer: mode === "exclude" ? designated! : name.trim(), reason: reason.trim(), ...(mode === "exclude" ? { evidenceIds: selected } : {}) });
            setOpen(false); setReason("");
          }, mode === "propose" ? (zh ? "已提交，等待指定复核人确认；闸门不变" : "Flag recorded; the gate is unchanged until the designated reviewer confirms") : undefined);
        }}>
          {mode === "exclude" ? (
            <>
              <span style={small}>{zh ? `复核人（已指定）：${designated}` : `Reviewer (designated): ${designated}`}</span>
              <span style={small}>{zh ? "核对过的原文证据（至少一条）" : "Source evidence you checked (at least one)"}</span>
              {available.length === 0 ? <span className="badge-unverified">{zh ? "这条风险没有有效原文，无法排除" : "No current source evidence; cannot exclude"}</span> : null}
              {available.map((id) => (
                <label key={id} style={{ ...small, display: "flex", gap: 6 }}>
                  <input type="checkbox" checked={evidence.includes(id)} onChange={(e) => setEvidence(e.target.checked ? [...evidence, id] : evidence.filter((x) => x !== id))} />
                  {labels[id] ?? id}
                </label>
              ))}
            </>
          ) : (
            <input placeholder={zh ? "你的名字" : "Your name"} value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
          )}
          <textarea placeholder={zh ? "理由：原值为何不支持冲突，核对了哪份材料的哪个位置" : "Reason: why the source does not support the conflict, and what you checked"} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={2000} />
          <button type="submit" className="btn-primary" disabled={busy || !reason.trim() || (mode === "exclude" ? selected.length === 0 : !name.trim())}>
            {mode === "reopen" ? (zh ? "确认重新纳入" : "Confirm reopening") : mode === "exclude" ? (zh ? "确认排除" : "Confirm exclusion") : (zh ? "提交" : "Submit")}
          </button>
        </form>
      ) : null}
      {reviews.length > 0 ? (
        <details style={{ marginTop: 6 }}><summary style={small}>{zh ? `复核记录（${reviews.length}）` : `Review history (${reviews.length})`}</summary>
          <ul style={{ ...small, margin: "4px 0 0", paddingLeft: 18 }}>{reviews.map((review, i) => (
            <li key={i}>{review.action === "exclude" ? (zh ? "排除" : "Excluded") : review.action === "reopen" ? (zh ? "重开" : "Reopened") : (zh ? "提交误报" : "Flagged")} · {review.reviewer} · {new Date(review.reviewedAt).toLocaleString(zh ? "zh" : "en")} · {review.reason}{review.evidenceIds?.length ? ` · ${zh ? "证据" : "evidence"}：${review.evidenceIds.map((id) => labels[id] ?? (zh ? "历史引用，当前不可用" : "Historical citation, no longer available")).join("；")}` : ""}</li>
          ))}</ul>
        </details>
      ) : null}
    </div>
  );
}

/** Who may confirm risk exclusions on this deal. Without one, exclusions are refused. */
function RiskReviewerLine({ data, zh, busy, act, dealId }: SectionProps) {
  const [actor] = useActor(zh);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ reviewer: actor, assignedBy: actor, reason: zh ? "单人模式默认复核人" : "Solo mode default reviewer" });
  useEffect(() => {
    setForm((cur) => ({ ...cur, reviewer: cur.reviewer || actor, assignedBy: cur.assignedBy || actor }));
  }, [actor]);
  const current = data.riskReviewer;
  return (
    <div style={{ ...small, margin: "0 0 10px" }}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <span>{current
          ? (zh ? `复核人：${current.reviewer}（${current.assignedAt.slice(0, 10)}）` : `Reviewer: ${current.reviewer} (${current.assignedAt.slice(0, 10)})`)
          : (zh ? "复核人：未指定（排除误报前需先指定）" : "Reviewer: unassigned (required before excluding false positives)")}</span>
        <div style={rowStyle}>
          {!current ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void act(() => api.ddAssignRiskReviewer(dealId, { reviewer: actor, assignedBy: actor, reason: zh ? "单人模式默认复核人" : "Solo mode default reviewer" }), zh ? `已设「${actor}」为复核人` : `Assigned ${actor} as reviewer`)}
            >
              {zh ? `设为我（${actor}）` : `Assign me (${actor})`}
            </button>
          ) : null}
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setOpen(!open)}>{current ? (zh ? "更换" : "Change") : (zh ? "自定义" : "Custom")}</button>
        </div>
      </div>
      {open ? (
        <form style={{ ...rowStyle, marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); void act(async () => { await api.ddAssignRiskReviewer(dealId, form); setOpen(false); }); }}>
          <input placeholder={zh ? "复核人" : "Reviewer"} value={form.reviewer} onChange={(e) => setForm({ ...form, reviewer: e.target.value })} required maxLength={200} />
          <input placeholder={zh ? "由谁授权" : "Authorised by"} value={form.assignedBy} onChange={(e) => setForm({ ...form, assignedBy: e.target.value })} required maxLength={200} />
          <input style={{ flex: "1 1 220px" }} placeholder={zh ? "授权理由" : "Reason"} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required maxLength={1000} />
          <button type="submit" className="btn-primary" disabled={busy}>{zh ? "保存" : "Save"}</button>
        </form>
      ) : null}
    </div>
  );
}

function RiskRow({ risk, data, zh, busy, act, dealId, onFocusRequest, onOpenTool }: { risk: RiskDto; data: DdWorkflowDto; zh: boolean; busy: boolean; act: Act; dealId: string; onFocusRequest: (itemKey: string) => void; onOpenTool?: (tool: "valuation" | "waterfall" | "forensics") => void }) {
  const [expanded, setExpanded] = useState(false);
  const [m, setM] = useState<{ type: MitigationType; description: string; drlItemId: string; termKey: TermKey; line: DdLine }>({ type: "dd_action", description: "", drlItemId: "", termKey: "earn_out", line: "commercial" });
  const reviews = risk.reviewHistory ?? [];
  const cKey = conflictKeyOf(risk.sourceKey);
  const embeddedJudgment = cKey ? (data.judgment ?? []).find((s) => s.key === cKey) ?? null : null;
  const requestTitle = (id: string | null) => {
    const r = data.requests.find((x) => x.id === id);
    return r ? `${zh ? r.titleZh : r.titleEn} · ${zh ? STATUS_ZH[r.status] : STATUS_EN[r.status]}` : null;
  };
  const termTitle = (id: string | null) => {
    const t = data.termAsks.find((x) => x.id === id);
    return t ? `${zh ? TERM_ZH[t.termKey] : TERM_EN[t.termKey]} · ${zh ? TERM_STATUS_ZH[t.status] : TERM_STATUS_EN[t.status]}` : null;
  };
  const cleanTitle = humanizeRiskText(risk.title, zh);
  const cleanObs = risk.observation ? humanizeRiskText(risk.observation, zh) : "";
  return (
    <div className={`risk-card ${risk.residualRating === "critical" && !risk.excludedFromGate ? "is-critical" : ""}`}>
      <div style={{ ...rowStyle, justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ ...rowStyle, flex: "1 1 auto", gap: 8 }}>
          <span className="pill pill-neutral" style={{ fontSize: 11 }}>{zh ? CATEGORY_ZH[risk.category] : risk.category}</span>
          {risk.falsePositiveEligible && !risk.excludedFromGate ? (
            <span className="pill pill-watch" style={{ fontSize: 11 }}>{zh ? "数据疑点待复核" : "Data flag · review"}</span>
          ) : (
            <span className={`pill ${RATING_PILL[risk.residualRating]}`} style={{ fontSize: 11 }}>{zh ? RATING_ZH[risk.residualRating] : RATING_EN[risk.residualRating]}</span>
          )}
          <strong style={{ fontSize: 14, color: "var(--ink-primary)" }}>{cleanTitle}</strong>
          {embeddedJudgment && <span style={small}>{reviewStatus(embeddedJudgment, zh)}</span>}
          {risk.excludedFromGate ? <span className="pill pill-proceed" style={{ fontSize: 11 }}>{zh ? "已排除阻断" : "Excluded"}</span> : null}
          {risk.evidenceIds.length === 0 ? <span className="badge-unverified">{zh ? "无原文" : "Uncited"}</span> : null}
        </div>
        <div style={{ ...rowStyle, gap: 6, flexShrink: 0 }}>
          <span style={small}>{zh ? `${risk.mitigations.length} 条缓释` : `${risk.mitigations.length} mit.`}</span>
          <button
            type="button"
            className="btn-secondary"
            style={{ fontSize: 12, padding: "4px 11px" }}
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? (zh ? "收起详情" : "Collapse") : (zh ? "处理与评估" : "Assess & handle")}
          </button>
          {!reviews.length && (
            <button
              type="button"
              className="risk-delete-btn"
              disabled={busy}
              onClick={() => { if (window.confirm(zh ? "删除这条风险？" : "Delete this risk?")) void act(() => api.ddDeleteRisk(risk.id)); }}
            >
              {zh ? "删除" : "Delete"}
            </button>
          )}
        </div>
      </div>
      {cleanObs && cleanObs !== cleanTitle ? (
        <p style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.55, margin: "6px 0 0", maxWidth: "78ch" }}>{cleanObs}</p>
      ) : null}
      {expanded ? (
        <div className="panel-reveal" style={{ marginTop: 10 }}>
          {risk.sourceKey && /^(?:sanity:sanity-impossible-conflict-|conflict:)/.test(risk.sourceKey) ? (
            <RiskReviewBox risk={risk} data={data} zh={zh} busy={busy} act={act} />
          ) : null}
          <div className="risk-rating-grid">
            <div className="risk-rating-group">
              <span className="risk-rating-label">{zh ? "固有评估" : "INHERENT"}</span>
              <div style={rowStyle}>
                <span style={small}>{zh ? "可能性" : "Likelihood"}</span>
                <LevelSelect value={risk.likelihood} zh={zh} disabled={busy} onChange={(v) => v && void act(() => api.ddUpdateRisk(risk.id, { likelihood: v }))} />
                <span style={small}>{zh ? "影响" : "Impact"}</span>
                <LevelSelect value={risk.impact} zh={zh} disabled={busy || risk.impactFromExposure} onChange={(v) => v && void act(() => api.ddUpdateRisk(risk.id, { impact: v }))} />
                <span className={`pill ${RATING_PILL[risk.inherentRating]}`}>{zh ? RATING_ZH[risk.inherentRating] : RATING_EN[risk.inherentRating]}</span>
              </div>
            </div>
            <div className="risk-rating-group">
              <span className="risk-rating-label">{zh ? "缓释后残余" : "RESIDUAL"}</span>
              <div style={rowStyle}>
                <span style={small}>{zh ? "可能性" : "Likelihood"}</span>
                <LevelSelect value={risk.residualLikelihood} allowEmpty zh={zh} disabled={busy} onChange={(v) => void act(() => api.ddUpdateRisk(risk.id, { residualLikelihood: v }))} />
                <span style={small}>{zh ? "影响" : "Impact"}</span>
                <LevelSelect value={risk.residualImpact} allowEmpty zh={zh} disabled={busy} onChange={(v) => void act(() => api.ddUpdateRisk(risk.id, { residualImpact: v }))} />
                <span className={`pill ${RATING_PILL[risk.residualRating]}`}>{zh ? RATING_ZH[risk.residualRating] : RATING_EN[risk.residualRating]}</span>
                {risk.residualIgnored ? <span className="badge-unverified" title={zh ? "缓释措施尚未生效，残余等级按固有等级计" : "No mitigation is backed yet"}>{zh ? "缓释未生效" : "Unmitigated"}</span> : null}
              </div>
            </div>
          </div>
          {risk.mitigations.length > 0 ? (
            <ul style={{ margin: "10px 0 0", paddingLeft: 18 }}>
              {risk.mitigations.map((x) => (
                <li key={x.id} style={{ fontSize: 12.5, marginBottom: 4 }}>
                  <span style={{ color: x.effective ? "#1A6A4E" : "#94590B", fontWeight: 600 }}>{x.effective ? "✓" : "✗"}</span>{" "}
                  <strong>{zh ? MITIGATION_ZH[x.type] : MITIGATION_EN[x.type]}</strong>：{x.description}
                  <span style={small}>
                    {" "}— {zh ? x.reasonZh : x.reasonEn}
                    {x.drlItemId ? ` · ${zh ? "资料" : "Doc"}: ${requestTitle(x.drlItemId) ?? "?"}` : ""}
                    {x.termAskId ? ` · ${zh ? "条款" : "Term"}: ${termTitle(x.termAskId) ?? "?"}` : ""}
                  </span>{" "}
                  <button type="button" className="icon-btn" disabled={busy} aria-label={zh ? "移除" : "Remove"} onClick={() => void act(() => api.ddRemoveMitigation(risk.id, x.id))}>×</button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="risk-mitigation-form">
            <select value={m.type} onChange={(e) => setM({ ...m, type: e.target.value as MitigationType })}>
              {(["dd_action", "deal_term", "post_investment"] as const).map((t) => <option key={t} value={t}>{zh ? MITIGATION_ZH[t] : MITIGATION_EN[t]}</option>)}
            </select>
            <input placeholder={zh ? "补充缓释措施（如：访谈 5 位核心客户核实留存）" : "Add mitigation step…"} value={m.description} onChange={(e) => setM({ ...m, description: e.target.value })} />
            {m.type === "dd_action" ? (
              <select value={m.drlItemId} onChange={(e) => setM({ ...m, drlItemId: e.target.value })}>
                <option value="">{zh ? "新建资料请求" : "New request"}</option>
                {data.requests.map((r) => <option key={r.id} value={r.id}>{zh ? r.titleZh : r.titleEn}</option>)}
              </select>
            ) : m.type === "deal_term" ? (
              <select value={m.termKey} onChange={(e) => setM({ ...m, termKey: e.target.value as TermKey })}>
                {TERM_KEYS.map((k) => <option key={k} value={k}>{zh ? TERM_ZH[k] : TERM_EN[k]}</option>)}
              </select>
            ) : <span />}
            <button type="button" className="btn-secondary" disabled={busy || !m.description.trim()} onClick={() => void act(async () => {
              await api.ddAddMitigation(risk.id, { type: m.type, description: m.description.trim(), drlItemId: m.drlItemId || null, termKey: m.type === "deal_term" ? m.termKey : null, line: m.line });
              setM({ ...m, description: "", drlItemId: "" });
            })}>{zh ? "添加缓释" : "Add"}</button>
          </div>
          {embeddedJudgment ? (
            <JudgmentSubject subject={embeddedJudgment} data={data} zh={zh} busy={busy} act={act} dealId={dealId} onFocusRequest={onFocusRequest} onOpenTool={onOpenTool} embedded />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RequestList({ data, zh, busy, act, dealId, locale, setMsg, focusDrlQuery, onFocusRequest }: SectionProps & { locale: "zh" | "en"; setMsg: (m: string) => void; focusDrlQuery?: string | null; onFocusRequest: (key: string) => void }) {
  const [draft, setDraft] = useState<{ line: DdLine; title: string }>({ line: "financial", title: "" });
  const [hideClosed, setHideClosed] = useState(true);
  const [showAllPriorities, setShowAllPriorities] = useState(false);
  const [lineFilter, setLineFilter] = useState<DdLine | "all">("all");
  const [copiedFounder, setCopiedFounder] = useState(false);
  const c = data.requestCounts;
  const q = (focusDrlQuery ?? "").trim().toLowerCase();
  const matchesFocus = (r: DrlItemDto) => Boolean(q && (`${r.itemKey} ${r.titleZh} ${r.titleEn}`.toLowerCase().includes(q)));
  const activePool = data.requests.filter((r) => {
    if (matchesFocus(r)) return true;
    if (hideClosed && (r.status === "verified" || r.status === "not_applicable")) return false;
    if (lineFilter !== "all" && r.line !== lineFilter) return false;
    return true;
  });
  const prioritized = [...activePool].sort((a, b) => {
    const score = (r: DrlItemDto) =>
      (matchesFocus(r) ? 200 : 0) +
      (r.source === "conflict" && r.status !== "verified" && r.status !== "not_applicable" ? 70 : 0) +
      (r.status === "discrepancy" ? 50 : r.status === "received" ? 30 : r.status === "requested" ? 15 : 0) +
      (r.priority === "P0" ? 10 : 0);
    return score(b) - score(a);
  });
  const TOP_LIMIT = 6;
  const visibleRequests = showAllPriorities || q ? prioritized : prioritized.slice(0, TOP_LIMIT);
  const hiddenCount = Math.max(0, prioritized.length - visibleRequests.length);
  const copyForFounder = async () => {
    try {
      const { text } = await api.ddFounderRequest(dealId, locale);
      await navigator.clipboard.writeText(text);
      setCopiedFounder(true);
      setTimeout(() => setCopiedFounder(false), 1800);
      setMsg(zh ? "已复制给创始人的版本（只含请求本身，不含内部评分与风险判断）" : "Copied the founder version (requests only, no internal scores or risk views)");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="panel" style={sectionStyle}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>
          {zh
            ? `资料请求清单（当前显示 ${visibleRequests.length} / 共 ${data.requests.length}）`
            : `Data request list (${visibleRequests.length} / ${data.requests.length})`}
        </h4>
        <div style={rowStyle}>
          {hiddenCount > 0 || showAllPriorities ? (
            <button type="button" className="btn-secondary" style={{ fontSize: 12 }} onClick={() => setShowAllPriorities((v) => !v)}>
              {showAllPriorities
                ? (zh ? "收起至优先事项" : "Show priorities")
                : (zh ? `展开全部（+${hiddenCount}）` : `Show all (+${hiddenCount})`)}
            </button>
          ) : null}
          <label style={{ ...small, display: "flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={hideClosed} onChange={(e) => setHideClosed(e.target.checked)} />{zh ? "隐藏已核实" : "Hide verified"}
          </label>
          <button type="button" className="btn-secondary" onClick={() => void copyForFounder()}>
            {copiedFounder ? <span className="check-pop">✓ {zh ? "已复制" : "Copied"}</span> : (zh ? "复制给创始人" : "Copy for founder")}
          </button>
        </div>
      </div>
      <div style={{ ...rowStyle, gap: 6, margin: "6px 0 10px" }}>
        {(["all", ...LINES] as const).map((ln) => (
          <button
            key={ln}
            type="button"
            className="btn-secondary"
            style={{
              fontSize: 11.5,
              padding: "3px 10px",
              ...(lineFilter === ln ? { background: "var(--ink-primary)", color: "#ffffff", borderColor: "var(--ink-primary)" } : {}),
            }}
            onClick={() => setLineFilter(ln)}
          >
            {ln === "all" ? (zh ? "全部工作线" : "All tracks") : (zh ? LINE_ZH[ln] : LINE_EN[ln])}
          </button>
        ))}
        <span style={{ ...small, marginLeft: "auto" }}>
          {zh
            ? `未发送 ${c.not_requested} · 已发送 ${c.requested} · 已收到 ${c.received} · 已核实 ${c.verified} · 有出入 ${c.discrepancy} · 不适用 ${c.not_applicable}`
            : `Not sent ${c.not_requested} · requested ${c.requested} · received ${c.received} · verified ${c.verified} · discrepancy ${c.discrepancy} · N/A ${c.not_applicable}`}
        </span>
      </div>
      {data.suggestedRequests && (data.suggestedRequests.add + data.suggestedRequests.close + data.suggestedRequests.reopen) > 0 ? (
        <details style={{ fontSize: 12, marginBottom: 10 }} open={!data.requests.length}>
          <summary style={{ cursor: "pointer", color: "var(--ink-secondary)" }}>{zh ? "完整尽调模板 · 查看可选补件" : "Full diligence template · optional requests"}</summary>
          <div style={{ ...rowStyle, justifyContent: "space-between", padding: "8px 10px" }}>
          <span>
            {zh
              ? `完整清单可新增 ${data.suggestedRequests.add} 项${data.suggestedRequests.close ? `，关闭 ${data.suggestedRequests.close} 项已失效补件` : ""}${data.suggestedRequests.reopen ? `，恢复 ${data.suggestedRequests.reopen} 项` : ""}。`
              : `Suggested: add ${data.suggestedRequests.add}${data.suggestedRequests.close ? `, close ${data.suggestedRequests.close}` : ""}.`}
          </span>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void act(async () => {
            const r = await api.ddSyncRequests(dealId);
            setMsg(zh ? `已生成 ${r.added} 项，关闭 ${r.closed} 项，恢复 ${r.reopened} 项` : `Added ${r.added}, closed ${r.closed}, reopened ${r.reopened}`);
          })}>{zh ? "生成补件清单" : "Generate checklist"}</button>
          </div>
        </details>
      ) : null}
      {LINES.map((line) => {
        const items = visibleRequests.filter((r) => r.line === line);
        if (items.length === 0) return null;
        return (
          <div key={line} style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 600, fontSize: 13, margin: "8px 0 4px" }}>{zh ? LINE_ZH[line] : LINE_EN[line]}</div>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <tbody>
                {items.map((r) => <RequestRow key={r.id} r={r} data={data} zh={zh} busy={busy} act={act} focusDrlQuery={focusDrlQuery} />)}
              </tbody>
            </table>
          </div>
        );
      })}
      <div style={{ ...rowStyle, marginTop: 8 }}>
        <select value={draft.line} onChange={(e) => setDraft({ ...draft, line: e.target.value as DdLine })}>
          {LINES.map((l) => <option key={l} value={l}>{zh ? LINE_ZH[l] : LINE_EN[l]}</option>)}
        </select>
        <input style={{ flex: "1 1 260px" }} placeholder={zh ? "新增资料请求" : "New request"} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <button type="button" className="btn-primary" disabled={busy || !draft.title.trim()} onClick={() => void act(async () => {
          const added = await api.ddAddRequest(dealId, { line: draft.line, title: draft.title.trim() });
          setDraft({ ...draft, title: "" });
          if (added.existing) {
            onFocusRequest(added.itemKey);
            setMsg(zh ? `已有同一补件「${added.titleZh}」，已定位过去，没有新建` : `"${added.titleEn}" already exists; jumped to it instead of adding another`);
          }
        })}>{zh ? "添加" : "Add"}</button>
      </div>
    </section>
  );
}

function RequestRow({ r, data, zh, busy, act, focusDrlQuery }: { r: DrlItemDto; data: DdWorkflowDto; zh: boolean; busy: boolean; act: Act; focusDrlQuery?: string | null }) {
  const [material, setMaterial] = useState(r.materialId ?? "");
  const unusable = data.materials.find((m) => m.id === material)?.canVerify === false;
  const rowRef = useRef<HTMLTableRowElement>(null);
  useEffect(() => setMaterial(r.materialId ?? ""), [r.materialId]);
  const q = (focusDrlQuery ?? "").trim().toLowerCase();
  const isFocused = Boolean(q && (`${r.itemKey} ${r.titleZh} ${r.titleEn}`.toLowerCase().includes(q)));
  useEffect(() => {
    if (isFocused && rowRef.current) {
      rowRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isFocused]);
  const setStatus = (status: DrlStatus) => {
    if (NEEDS_MATERIAL.includes(status) && !material) {
      void act(() => Promise.reject(new Error("vc_dd_status_needs_material")));
      return;
    }
    void act(() => api.ddUpdateRequest(r.id, { status, materialId: material || null }));
  };
  return (
    <tr ref={rowRef} style={isFocused ? { background: "rgba(20, 48, 107, 0.10)", outline: "2px solid var(--accent-cobalt, #2B4C9B)" } : undefined}>
      <td style={{ ...cell, width: 40 }}><span className={`pill ${r.priority === "P0" ? "pill-watch" : "pill-neutral"}`}>{r.priority}</span></td>
      <td style={cell}>
        <div>{zh ? humanizeRiskText(r.titleZh, true) : r.titleEn}</div>
        {(zh ? r.purposeZh : r.purposeEn) ? <div style={small}>{zh ? humanizeRiskText(r.purposeZh, true) : r.purposeEn}</div> : null}
      </td>
      <td style={{ ...cell, width: 220 }}>
        <select value={material} disabled={busy} style={{ maxWidth: 210 }} onChange={(e) => {
          setMaterial(e.target.value);
          if (r.status !== "not_requested" && r.status !== "requested") void act(() => api.ddUpdateRequest(r.id, { materialId: e.target.value || null, ...(e.target.value ? {} : { status: "requested" as const }) }));
        }}>
          <option value="">{zh ? "关联资料…" : "Link document…"}</option>
          {data.materials.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
        </select>
        {unusable && <div style={small}>{explainError("vc_dd_material_not_verifiable", zh)}</div>}
      </td>
      <td style={{ ...cell, width: 120 }}>
        <select value={r.status} disabled={busy} onChange={(e) => setStatus(e.target.value as DrlStatus)}>
          {(Object.keys(STATUS_ZH) as DrlStatus[]).map((s) => <option key={s} value={s} disabled={s === "verified" && (!material || unusable)}>{zh ? STATUS_ZH[s] : STATUS_EN[s]}</option>)}
        </select>
      </td>
    </tr>
  );
}

function TermsAndProtections({ data, zh, busy, act, dealId }: SectionProps) {
  const [draft, setDraft] = useState<{ termKey: TermKey; description: string }>({ termKey: "information_rights", description: "" });
  return (
    <section className="panel" style={sectionStyle}>
      <h4 style={{ margin: "0 0 8px", fontSize: 14 }}>{zh ? "待签条款与投资人保护" : "Term-sheet asks & investor protections"}</h4>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>{zh ? "条款清单" : "Term asks"}</div>
          {data.termAsks.length === 0 ? <div style={small}>{zh ? "暂无。风险登记册里添加“交易条款”类缓释时会自动加入。" : "None yet. Deal-term mitigations are added here automatically."}</div> : null}
          {data.termAsks.map((t) => (
            <div key={t.id} style={{ ...rowStyle, marginBottom: 6 }}>
              <span className="pill pill-neutral">{zh ? TERM_ZH[t.termKey] : TERM_EN[t.termKey]}</span>
              <span style={{ fontSize: 13, flex: "1 1 160px" }}>{t.description}</span>
              <select value={t.status} disabled={busy} onChange={(e) => void act(() => api.ddUpdateTermAsk(t.id, e.target.value as TermAskStatus))}>
                {(Object.keys(TERM_STATUS_ZH) as TermAskStatus[]).map((s) => <option key={s} value={s}>{zh ? TERM_STATUS_ZH[s] : TERM_STATUS_EN[s]}</option>)}
              </select>
            </div>
          ))}
          <div style={{ ...rowStyle, marginTop: 8 }}>
            <select value={draft.termKey} onChange={(e) => setDraft({ ...draft, termKey: e.target.value as TermKey })}>
              {TERM_KEYS.map((k) => <option key={k} value={k}>{zh ? TERM_ZH[k] : TERM_EN[k]}</option>)}
            </select>
            <input style={{ flex: "1 1 160px" }} placeholder={zh ? "条款内容" : "Term detail"} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            <button type="button" className="btn-secondary" disabled={busy || !draft.description.trim()} onClick={() => void act(async () => {
              await api.ddAddTermAsk(dealId, { termKey: draft.termKey, description: draft.description.trim() });
              setDraft({ ...draft, description: "" });
            })}>{zh ? "添加" : "Add"}</button>
          </div>
        </div>
        <div>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>{zh ? "少数股东保护检查（投资人视角）" : "Minority protections (investor view)"}</div>
          {data.protections.map((p) => (
            <div key={p.key} style={{ ...rowStyle, marginBottom: 4, fontSize: 13 }}>
              <span className={`pill ${p.status === "secured" ? "pill-proceed" : p.status === "mentioned_in_documents" ? "pill-watch" : "pill-reject"}`}>
                {p.status === "secured" ? (zh ? "条款已谈定" : "Agreed") : p.status === "in_draft" ? (zh ? "已列入待签条款" : "In draft term sheet") : p.status === "mentioned_in_documents" ? (zh ? "材料中提及，待确认" : "Mentioned, confirm") : (zh ? "缺失" : "Missing")}
              </span>
              {zh ? p.labelZh : p.labelEn}
            </div>
          ))}
          <p style={{ ...small, marginTop: 6 }}>{zh ? "条款扫描看的是“条款是否伤害创始人”；这里看的是“投资人自己是否受到保护”。" : "The term scanner checks harm to founders; this checks whether the investor is protected."}</p>
        </div>
      </div>
    </section>
  );
}

function RevenueQuality({ data, zh, busy, act, dealId }: SectionProps) {
  const [input, setInput] = useState<RevenueQualityInputDto>(data.revenueQuality.input);
  const [yearsText, setYearsText] = useState(data.revenueQuality.input.years.join(", "));
  useEffect(() => { setInput(data.revenueQuality.input); setYearsText(data.revenueQuality.input.years.join(", ")); }, [data.revenueQuality.input]);
  const out = data.revenueQuality.output;
  const years = input.years;
  const setYears = (text: string) => {
    setYearsText(text);
    setInput({ ...input, years: text.split(/[,，\s]+/).map((y) => y.trim()).filter(Boolean).slice(0, 10) });
  };
  const valueInputs = (values: Record<string, number | null>, onChange: (next: Record<string, number | null>) => void) =>
    years.map((y) => (
      <td key={y} style={cell}>
        <input type="number" style={{ width: 90 }} value={values[y] ?? ""} onChange={(e) => onChange({ ...values, [y]: numOrNull(e.target.value) })} />
      </td>
    ));
  const unitLabel = zh ? { units: "元", thousands: "千", millions: "百万" }[input.unit] : input.unit;
  return (
    <section className="panel" style={sectionStyle}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>{zh ? "收入质量与口径一致性" : "Revenue quality & consistency"}</h4>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void act(() => api.ddSaveRevenueQuality(dealId, input), zh ? "收入质量已保存并重新计算" : "Revenue quality saved")}>{zh ? "保存并计算" : "Save & analyse"}</button>
      </div>
      <p style={{ ...small, margin: "6px 0 10px" }}>
        {zh ? "按财务表录入各类收入、公司披露的 ARR、EBITDA 及其加回项。仅对照同币种、同期间的 ARR，不以确认收入代替 ARR。" : "Enter revenue by type, the company's own ARR line, EBITDA and its add-backs. Headline ARR is compared only for the same period and currency."}
      </p>
      <div style={{ ...rowStyle, marginBottom: 8 }}>
        <span style={small}>{zh ? "年份（逗号分隔）" : "Years (comma separated)"}</span>
        <input style={{ width: 200 }} value={yearsText} placeholder="2022, 2023, 2024" onChange={(e) => setYears(e.target.value)} />
        <span style={small}>{zh ? "单位" : "Unit"}</span>
        <select value={input.unit} onChange={(e) => setInput({ ...input, unit: e.target.value as RevenueQualityInputDto["unit"] })}>
          <option value="units">{zh ? "元 / 单位" : "Units"}</option>
          <option value="thousands">{zh ? "千" : "Thousands"}</option>
          <option value="millions">{zh ? "百万" : "Millions"}</option>
        </select>
        <label style={small}>
          {zh ? "财务表币种 " : "Financial table currency "}
          <select value={input.currency ?? ""} onChange={e => setInput({ ...input, currency: e.target.value ? e.target.value as NonNullable<RevenueQualityInputDto["currency"]> : null })}>
            <option value="">{zh ? "未注明，不自动对账" : "Unknown; skip automatic comparison"}</option>
            {(["USD", "GBP", "EUR", "CNY", "SGD"] as const).map(code => <option key={code}>{code}</option>)}
          </select>
        </label>
      </div>
      {years.length > 0 ? (
        <div className="table-wrap" style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", minWidth: 600 }}>
            <thead>
              <tr><th style={cell}>{zh ? "项目" : "Line"}</th><th style={cell}>{zh ? "性质" : "Type"}</th>{years.map((y) => <th key={y} style={cell}>{y}</th>)}<th style={cell} /></tr>
            </thead>
            <tbody>
              {input.revenueLines.map((line, idx) => (
                <tr key={idx}>
                  <td style={cell}><input value={line.label} onChange={(e) => setInput({ ...input, revenueLines: input.revenueLines.map((l, i) => (i === idx ? { ...l, label: e.target.value } : l)) })} /></td>
                  <td style={cell}>
                    <select value={line.type} onChange={(e) => setInput({ ...input, revenueLines: input.revenueLines.map((l, i) => (i === idx ? { ...l, type: e.target.value as RevenueType } : l)) })}>
                      {REVENUE_TYPES.map((t) => <option key={t} value={t}>{zh ? REVENUE_ZH[t] : REVENUE_EN[t]}</option>)}
                    </select>
                  </td>
                  {valueInputs(line.values, (values) => setInput({ ...input, revenueLines: input.revenueLines.map((l, i) => (i === idx ? { ...l, values } : l)) }))}
                  <td style={cell}><button type="button" className="icon-btn" onClick={() => setInput({ ...input, revenueLines: input.revenueLines.filter((_, i) => i !== idx) })}>×</button></td>
                </tr>
              ))}
              <tr><td style={cell} colSpan={2}><button type="button" className="btn-secondary" onClick={() => setInput({ ...input, revenueLines: [...input.revenueLines, { label: "", type: "subscription", values: {} }] })}>{zh ? "+ 收入行" : "+ Revenue line"}</button></td></tr>
              <tr><td style={cell} colSpan={2}><strong>{zh ? "公司自称的 ARR" : "Company-reported ARR"}</strong></td>{valueInputs(input.reportedArr, (v) => setInput({ ...input, reportedArr: v }))}</tr>
              <tr><td style={cell} colSpan={2}><strong>{zh ? "公司报告的 EBITDA" : "Reported EBITDA"}</strong></td>{valueInputs(input.reportedEbitda, (v) => setInput({ ...input, reportedEbitda: v }))}</tr>
              {input.ebitdaAdjustments.map((adj, idx) => (
                <tr key={`adj-${idx}`}>
                  <td style={cell}><input placeholder={zh ? "加回项名称" : "Add-back label"} value={adj.label} onChange={(e) => setInput({ ...input, ebitdaAdjustments: input.ebitdaAdjustments.map((a, i) => (i === idx ? { ...a, label: e.target.value } : a)) })} /></td>
                  <td style={cell}>
                    <label style={{ ...small, display: "flex", gap: 4 }}>
                      <input type="checkbox" checked={adj.claimedOneOff} onChange={(e) => setInput({ ...input, ebitdaAdjustments: input.ebitdaAdjustments.map((a, i) => (i === idx ? { ...a, claimedOneOff: e.target.checked } : a)) })} />
                      {zh ? "声称一次性" : "Claimed one-off"}
                    </label>
                  </td>
                  {valueInputs(adj.values, (values) => setInput({ ...input, ebitdaAdjustments: input.ebitdaAdjustments.map((a, i) => (i === idx ? { ...a, values } : a)) }))}
                  <td style={cell}><button type="button" className="icon-btn" onClick={() => setInput({ ...input, ebitdaAdjustments: input.ebitdaAdjustments.filter((_, i) => i !== idx) })}>×</button></td>
                </tr>
              ))}
              <tr><td style={cell} colSpan={2}><button type="button" className="btn-secondary" onClick={() => setInput({ ...input, ebitdaAdjustments: [...input.ebitdaAdjustments, { label: "", values: {}, claimedOneOff: true }] })}>{zh ? "+ EBITDA 加回项" : "+ EBITDA add-back"}</button></td></tr>
            </tbody>
          </table>
        </div>
      ) : <div style={small}>{zh ? "先填写年份。" : "Enter the years first."}</div>}
      <div style={{ ...rowStyle, marginTop: 10 }}>
        <span style={small}>{zh ? "销售产能：带配额销售人数" : "Sales capacity: quota-carrying reps"}</span>
        <input type="number" min="0" style={{ width: 70 }} value={input.salesCapacity.quotaCarryingReps ?? ""} onChange={(e) => setInput({ ...input, salesCapacity: { ...input.salesCapacity, quotaCarryingReps: numOrNull(e.target.value) } })} />
        <span style={small}>{zh ? `目标 ARR（${unitLabel}）` : `Target ARR (${unitLabel})`}</span>
        <input type="number" min="0" style={{ width: 100 }} value={input.salesCapacity.targetArr ?? ""} onChange={(e) => setInput({ ...input, salesCapacity: { ...input.salesCapacity, targetArr: numOrNull(e.target.value) } })} />
        <span style={small}>{zh ? "目标年份" : "Target year"}</span>
        <input style={{ width: 70 }} value={input.salesCapacity.targetYear ?? ""} onChange={(e) => setInput({ ...input, salesCapacity: { ...input.salesCapacity, targetYear: e.target.value || null } })} />
        <span style={small}>{zh ? `人均年新增 ARR 基准（${unitLabel}）` : `New ARR per rep per year (${unitLabel})`}</span>
        <input type="number" min="0" style={{ width: 90 }} value={input.salesCapacity.newArrPerRepBenchmark ?? ""} onChange={(e) => setInput({ ...input, salesCapacity: { ...input.salesCapacity, newArrPerRepBenchmark: numOrNull(e.target.value) } })} />
      </div>

      {out.years.some((y) => y.totalRevenue != null) ? (
        <div className="table-wrap" style={{ overflowX: "auto", marginTop: 14 }}>
          <table style={{ borderCollapse: "collapse", minWidth: 600 }}>
            <thead>
              <tr>{[zh ? "年份" : "Year", zh ? "总收入" : "Revenue", zh ? "经常性占比" : "Recurring %", zh ? "纯订阅占比" : "Subscription %", zh ? "增速" : "Growth", zh ? "EBITDA 利润率" : "EBITDA margin", zh ? "去加回利润率" : "Margin ex add-backs", "Rule of 40", zh ? "Rule of 40（去加回）" : "Rule of 40 (ex add-backs)"].map((h) => <th key={h} style={cell}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {out.years.map((y) => (
                <tr key={y.year}>
                  <td style={cell}>{y.year}</td>
                  <td style={cell}>{y.totalRevenue?.toLocaleString() ?? "—"}</td>
                  <td style={cell}>{y.recurringPct != null ? `${y.recurringPct}%` : "—"}</td>
                  <td style={cell}>{y.subscriptionPct != null ? `${y.subscriptionPct}%` : "—"}</td>
                  <td style={cell}>{y.growthPct != null ? `${y.growthPct}%` : "—"}</td>
                  <td style={cell}>{y.ebitdaMarginPct != null ? `${y.ebitdaMarginPct}%` : "—"}</td>
                  <td style={cell}>{y.marginExAddBacksPct != null ? `${y.marginExAddBacksPct}%` : "—"}</td>
                  <td style={cell}>{y.ruleOf40 ?? "—"}</td>
                  <td style={cell}>{y.ruleOf40ExAddBacks ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {out.salesCapacity ? (
        <p style={{ ...small, marginTop: 8 }}>
          {zh
            ? `需新增 ARR ${out.salesCapacity.newArrNeeded.toLocaleString()}（${out.salesCapacity.years} 年），现有每位销售每年需新增 ${out.salesCapacity.perRepPerYear.toLocaleString()}${out.salesCapacity.repsNeeded != null ? `；按基准约需 ${out.salesCapacity.repsNeeded} 名销售` : ""}。`
            : `New ARR needed ${out.salesCapacity.newArrNeeded.toLocaleString()} over ${out.salesCapacity.years} yrs; ${out.salesCapacity.perRepPerYear.toLocaleString()} per current rep per year${out.salesCapacity.repsNeeded != null ? `; the benchmark implies ~${out.salesCapacity.repsNeeded} reps` : ""}.`}
        </p>
      ) : null}
      {out.findings.length > 0 ? (
        <ul style={{ margin: "10px 0 0", paddingLeft: 18 }}>
          {out.findings.map((f, i) => (
            <li key={`${f.code}-${i}`} style={{ marginBottom: 6, fontSize: 13 }}>
              <span className={`pill ${f.severity === "critical" ? "pill-reject" : f.severity === "warning" ? "pill-watch" : "pill-neutral"}`}>{f.severity === "critical" ? (zh ? "严重" : "Critical") : f.severity === "warning" ? (zh ? "注意" : "Warning") : "Info"}</span>{" "}
              <strong>{zh ? f.titleZh : f.titleEn}</strong>
              <div style={small}>{zh ? f.detailZh : f.detailEn}</div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function IcPlanReadCard({ data, zh, onSwitchPrepare }: { data: DdWorkflowDto; zh: boolean; onSwitchPrepare: () => void }) {
  const plan = data.icPlan;
  const routeZh = { strategic: "战略买家", financial: "财务买家", ipo: "IPO", secondary: "老股转让" } as const;
  const hasContent = Boolean(
    plan.useOfFunds.trim() ||
    plan.milestones.some((m) => m.milestone.trim()) ||
    plan.fundSupport.length > 0 ||
    plan.exitOptions.some((x) => x.name.trim()) ||
    data.termAsks.length > 0
  );
  return (
    <section className="panel" style={sectionStyle}>
      <div style={{ ...rowStyle, justifyContent: "space-between", marginBottom: 10 }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>{zh ? "投后计划、拟议条款与退出选项" : "Post-investment plan, terms & exits"}</h4>
        <button type="button" className="btn-secondary" style={{ fontSize: 12 }} onClick={onSwitchPrepare}>
          {zh ? "编辑 / 补齐内容" : "Edit in Prepare mode"}
        </button>
      </div>
      {!hasContent ? (
        <div style={{ padding: "14px 16px", borderRadius: 12, background: "var(--bg-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
            {zh ? "尚未填写资金用途、下一轮里程碑或退出路径。" : "Use of funds, next-round milestones, and exit options are not filled yet."}
          </span>
          <button type="button" className="btn-primary" style={{ fontSize: 12.5, padding: "6px 14px" }} onClick={onSwitchPrepare}>
            {zh ? "切到「补齐准备」填写" : "Switch to Prepare"}
          </button>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 12, fontSize: 13 }}>
          {plan.useOfFunds.trim() ? (
            <div>
              <div style={{ ...small, marginBottom: 2 }}>{zh ? "资金用途" : "Use of funds"}</div>
              <div>{plan.useOfFunds}</div>
            </div>
          ) : null}
          {plan.milestones.some((m) => m.milestone.trim()) ? (
            <div>
              <div style={{ ...small, marginBottom: 4 }}>{zh ? "关键里程碑" : "Key milestones"}</div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {plan.milestones.filter((m) => m.milestone.trim()).map((m, i) => (
                  <li key={i}>{m.milestone}{m.metric ? ` · ${m.metric}` : ""}{m.targetDate ? ` (${m.targetDate})` : ""}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {plan.exitOptions.some((x) => x.name.trim()) ? (
            <div>
              <div style={{ ...small, marginBottom: 4 }}>{zh ? "退出选项" : "Exit options"}</div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {plan.exitOptions.filter((x) => x.name.trim()).map((x, i) => (
                  <li key={i}>
                    <strong>{zh ? routeZh[x.route] : x.route}</strong> · {x.name}{x.rationale ? ` — ${x.rationale}` : ""}
                    {!x.verified ? <span className="badge-unverified">{zh ? "未核实" : "Unverified"}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {data.termAsks.length > 0 ? (
            <div>
              <div style={{ ...small, marginBottom: 4 }}>{zh ? "拟议交易条款" : "Proposed term asks"}</div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {data.termAsks.map((t) => (
                  <li key={t.id}><strong>{zh ? TERM_ZH[t.termKey] : TERM_EN[t.termKey]}</strong>：{t.description} ({zh ? TERM_STATUS_ZH[t.status] : TERM_STATUS_EN[t.status]})</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function IcPlanEditor({ data, zh, busy, act, dealId }: SectionProps) {
  const [plan, setPlan] = useState<IcPlanDto>(data.icPlan);
  useEffect(() => setPlan(data.icPlan), [data.icPlan]);
  const routeZh = { strategic: "战略买家", financial: "财务买家", ipo: "IPO", secondary: "老股转让" } as const;
  return (
    <section className="panel" style={sectionStyle}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>{zh ? "投后价值创造计划与退出选项" : "Value creation plan & exit options"}</h4>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void act(() => api.ddSaveIcPlan(dealId, plan), zh ? "已保存" : "Saved")}>{zh ? "保存" : "Save"}</button>
      </div>
      <div className="form-field" style={{ marginTop: 10 }}>
        <label>{zh ? "资金用途" : "Use of funds"}</label>
        <textarea rows={2} value={plan.useOfFunds} onChange={(e) => setPlan({ ...plan, useOfFunds: e.target.value })} placeholder={zh ? "例如：60% 销售团队扩张，25% 产品研发，15% 营运资金" : "e.g. 60% sales hiring, 25% product, 15% working capital"} />
      </div>
      <div style={{ fontWeight: 600, fontSize: 13, margin: "10px 0 4px" }}>{zh ? "下一轮前的关键里程碑（建议 3–5 个，每个对应可验证指标）" : "Milestones before the next round (3–5, each with a verifiable metric)"}</div>
      {plan.milestones.map((m, idx) => (
        <div key={idx} style={{ ...rowStyle, marginBottom: 4 }}>
          <input style={{ flex: "2 1 200px" }} placeholder={zh ? "里程碑" : "Milestone"} value={m.milestone} onChange={(e) => setPlan({ ...plan, milestones: plan.milestones.map((x, i) => (i === idx ? { ...x, milestone: e.target.value } : x)) })} />
          <input style={{ flex: "1 1 140px" }} placeholder={zh ? "验证指标" : "Metric"} value={m.metric} onChange={(e) => setPlan({ ...plan, milestones: plan.milestones.map((x, i) => (i === idx ? { ...x, metric: e.target.value } : x)) })} />
          <input style={{ width: 110 }} placeholder={zh ? "目标时间" : "Target date"} value={m.targetDate} onChange={(e) => setPlan({ ...plan, milestones: plan.milestones.map((x, i) => (i === idx ? { ...x, targetDate: e.target.value } : x)) })} />
          <button type="button" className="icon-btn" onClick={() => setPlan({ ...plan, milestones: plan.milestones.filter((_, i) => i !== idx) })}>×</button>
        </div>
      ))}
      <button type="button" className="btn-secondary" onClick={() => setPlan({ ...plan, milestones: [...plan.milestones, { milestone: "", metric: "", targetDate: "" }] })}>{zh ? "+ 里程碑" : "+ Milestone"}</button>
      <div className="form-field" style={{ marginTop: 10 }}>
        <label>{zh ? "基金能提供的具体帮助（逗号分隔）" : "Specific fund support (comma separated)"}</label>
        <input value={plan.fundSupport.join(", ")} onChange={(e) => setPlan({ ...plan, fundSupport: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean) })} placeholder={zh ? "董事席位, 客户引荐, CFO 招聘" : "Board seat, customer intros, CFO hire"} />
      </div>
      <div style={{ fontWeight: 600, fontSize: 13, margin: "10px 0 4px" }}>{zh ? "退出选项" : "Exit options"}</div>
      {plan.exitOptions.map((x, idx) => (
        <div key={idx} style={{ ...rowStyle, marginBottom: 4 }}>
          <select value={x.route} onChange={(e) => setPlan({ ...plan, exitOptions: plan.exitOptions.map((o, i) => (i === idx ? { ...o, route: e.target.value as IcPlanDto["exitOptions"][number]["route"] } : o)) })}>
            {(["strategic", "financial", "ipo", "secondary"] as const).map((r) => <option key={r} value={r}>{zh ? routeZh[r] : r}</option>)}
          </select>
          <input style={{ flex: "1 1 160px" }} placeholder={zh ? "潜在买家 / 路径" : "Potential buyer / route"} value={x.name} onChange={(e) => setPlan({ ...plan, exitOptions: plan.exitOptions.map((o, i) => (i === idx ? { ...o, name: e.target.value } : o)) })} />
          <input style={{ flex: "2 1 200px" }} placeholder={zh ? "理由" : "Rationale"} value={x.rationale} onChange={(e) => setPlan({ ...plan, exitOptions: plan.exitOptions.map((o, i) => (i === idx ? { ...o, rationale: e.target.value } : o)) })} />
          <label style={{ ...small, display: "flex", gap: 4 }}>
            <input type="checkbox" checked={x.verified} onChange={(e) => setPlan({ ...plan, exitOptions: plan.exitOptions.map((o, i) => (i === idx ? { ...o, verified: e.target.checked } : o)) })} />
            {zh ? "已核实" : "Verified"}
          </label>
          {!x.verified ? <span className="badge-unverified">{zh ? "未核实" : "Unverified"}</span> : null}
          <button type="button" className="icon-btn" onClick={() => setPlan({ ...plan, exitOptions: plan.exitOptions.filter((_, i) => i !== idx) })}>×</button>
        </div>
      ))}
      <button type="button" className="btn-secondary" onClick={() => setPlan({ ...plan, exitOptions: [...plan.exitOptions, { route: "strategic", name: "", rationale: "", verified: false }] })}>{zh ? "+ 退出选项" : "+ Exit option"}</button>
    </section>
  );
}
