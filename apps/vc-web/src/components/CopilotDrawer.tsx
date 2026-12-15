import { Brain, Check, CheckCircle2, Eye, FileText, Loader2, Send, Sliders, Sparkles, X } from "lucide-react";
import { useState } from "react";

import { useActor } from "../actor";
import { vcApi, type CopilotApplyResponse, type CopilotProposalDto, type CopilotProposalType } from "../api";
import type { Locale } from "../i18n";
import { criterionLabel } from "../text";

interface CopilotTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  engine?: string;
  proposals?: CopilotProposalDto[];
  selectedIds?: Record<string, boolean>;
  appliedSummary?: CopilotApplyResponse["applied"];
  dismissed?: boolean;
}

interface CopilotDrawerProps {
  open: boolean;
  locale: Locale;
  dealIds: string[];
  companyNames: string[];
  currentInsights?: string[];
  hiddenDealIds?: string[];
  focusDimensions?: string[];
  onClose: () => void;
  onApplied: (res: CopilotApplyResponse) => Promise<void> | void;
}

function failureLabel(error: string | undefined, locale: Locale) {
  const zh = locale === "zh";
  if (error === "copilot_stale_score") return zh ? "评分已变更，请重新生成操作并核对。" : "The score changed. Generate and review a fresh proposal.";
  if (error === "vc_reviewed_run_requires_new_run") return zh ? "这次初筛已复核或已决策。请重新初筛后再调整。" : "This screening has been reviewed or decided. Run a new screening first.";
  if (error === "vc_score_out_of_range") return zh ? "评分须在 0 到 4 分之间。" : "Scores must be between 0 and 4.";
  return zh ? "未执行，请核对操作内容并刷新项目。" : "Could not apply this action. Review the changes and refresh the deal.";
}

function typeMeta(type: CopilotProposalType, locale: Locale) {
  switch (type) {
    case "override_score":
      return {
        label: locale === "zh" ? "调整评分" : "Override Score",
        icon: <Sliders size={13} />,
        tone: "amber",
      };
    case "add_memory":
      return {
        label: locale === "zh" ? "提交记忆候选" : "Memory Candidate",
        icon: <Brain size={13} />,
        tone: "violet",
      };
    case "add_partner_note":
      return {
        label: locale === "zh" ? "项目备注" : "Project note",
        icon: <FileText size={13} />,
        tone: "blue",
      };
    case "update_compare_insight":
      return {
        label: locale === "zh" ? "早会洞察" : "Compare Insight",
        icon: <Sparkles size={13} />,
        tone: "green",
      };
    case "update_chart_view":
      return {
        label: locale === "zh" ? "联动图表视图" : "Chart View",
        icon: <Eye size={13} />,
        tone: "slate",
      };
  }
}

export function CopilotDrawer(props: CopilotDrawerProps) {
  // Never carry checkboxes or a pending response over to a new deal / operator.
  const [actor] = useActor(props.locale === "zh");
  return <CopilotSession key={JSON.stringify([actor, props.dealIds])} {...props} actor={actor} />;
}

function CopilotSession({
  actor,
  open,
  locale,
  dealIds,
  companyNames,
  currentInsights,
  hiddenDealIds,
  focusDimensions,
  onClose,
  onApplied,
}: CopilotDrawerProps & { actor: string }) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [applyingTurnId, setApplyingTurnId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<CopilotTurn[]>([]);

  if (!open) return null;

  const firstCo = companyNames[0]?.split(/\s+/)[0] || (locale === "zh" ? "该项目" : "the deal");
  const isCompare = dealIds.length > 1;
  const quickPrompts = isCompare
    ? locale === "zh"
      ? [
          `把${firstCo}的产品分降到 2.5 分，理由：客户访谈反馈交付周期偏长`,
          `新增早会结论：优先推进${firstCo}进入深调，其余作为备选观察`,
          `聚焦高亮商业化、护城河和融资条款三个维度`,
          `记住规则：以后看工业 AI 项目，前三大客户占比超过 60% 必须标风险`,
        ]
      : [
          `Lower ${firstCo} product score to 2.5 due to long deployment cycle`,
          `Add compare insight: prioritize ${firstCo} for deep DD`,
          `Highlight traction, moat, and financing dimensions on the radar`,
          `Remember rule: flag industrial AI deals with >60% top-3 customer concentration`,
        ]
    : locale === "zh"
      ? [
          `把${firstCo}的产品分调到 3 分，理由：技术壁垒已通过专家访谈验证`,
          `添加项目备注：约创始人核对大客户续费情况`,
          `记住规则：ARR 与财务表口径不一致的项目，上会前必须先要银行流水`,
        ]
      : [
          `Adjust ${firstCo} product score to 3.0 after expert validation`,
          `Add partner note: schedule deep dive on gross margin and retention`,
          `Remember rule: require bank statements whenever BP and Excel ARR conflict`,
        ];

  async function sendInstruction(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy || applyingTurnId) return;
    setError(null);
    setInput("");
    const userTurn: CopilotTurn = { id: `u-${Date.now()}`, role: "user", text: trimmed };
    setTurns((prev) => [...prev, userTurn]);
    setBusy(true);
    try {
      const res = await vcApi.copilotPropose({
        instruction: trimmed,
        dealIds,
        locale,
        currentInsights,
        hiddenDealIds,
        focusDimensions,
      });
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: res.reply,
          engine: res.engine,
          proposals: res.proposals,
          selectedIds: {},
        },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function toggleProposal(turnId: string, proposalId: string) {
    setTurns((prev) =>
      prev.map((t) =>
        t.id === turnId
          ? { ...t, selectedIds: { ...(t.selectedIds ?? {}), [proposalId]: !t.selectedIds?.[proposalId] } }
          : t
      )
    );
  }

  function dismissTurn(turnId: string) {
    setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, dismissed: true } : t)));
  }

  async function confirmTurn(turn: CopilotTurn) {
    const chosen = (turn.proposals ?? []).filter((p) => turn.selectedIds?.[p.id]);
    if (!chosen.length || applyingTurnId || busy || turn.appliedSummary || turn.dismissed) return;
    setApplyingTurnId(turn.id);
    setError(null);
    try {
      const res = await vcApi.copilotApply({
        proposals: chosen,
        actor,
        currentInsights,
        hiddenDealIds,
        focusDimensions,
      });
      setTurns((prev) =>
        prev.map((t) => (t.id === turn.id ? { ...t, appliedSummary: res.applied } : t))
      );
      if (res.applied.some((item) => item.ok)) await onApplied(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplyingTurnId(null);
    }
  }

  return (
    <aside className="copilot-drawer" role="dialog" aria-label={locale === "zh" ? "AI 投资副驾驶" : "VC Copilot"}>
      <div className="copilot-head">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 700, fontSize: 14 }}>
            <Sparkles size={15} />
            {locale === "zh" ? (isCompare ? "横向 PK 对话副驾驶" : "项目 Copilot") : "VC Screening Copilot"}
          </div>
          <div className="copilot-sub">
            {locale === "zh"
              ? `当前记录人　${actor} · 勾选后确认执行`
              : `Operator: ${actor} · Select and confirm changes`}
          </div>
        </div>
        <button type="button" className="btn-icon" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </div>

      <div className="copilot-body">
        {turns.length === 0 && (
          <div className="copilot-empty">
            <p className="copilot-hint">
              {locale === "zh"
                ? "输入要调整的内容。核对目标和正文，勾选需要执行的操作后再确认。"
                : "Tell me what to update in plain language. I will generate clear, confirmable decision cards before updating charts or reports:"}
            </p>
            <div className="copilot-chips">
              {quickPrompts.map((q) => (
                <button key={q} type="button" className="copilot-chip" onClick={() => void sendInstruction(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <div key={turn.id} className={`copilot-turn copilot-turn-${turn.role}`}>
            <div className="copilot-bubble">
              <div>{turn.text}</div>
              {turn.engine && (
                <div className="copilot-engine">
                  {turn.engine === "local-parser" ? (locale === "zh" ? "本地规则解析" : "Local parser") : turn.engine}
                </div>
              )}
            </div>

            {turn.proposals && turn.proposals.length > 0 && (
              <div className="copilot-cards">
                {turn.proposals.map((p) => {
                  const meta = typeMeta(p.type, locale);
                  const rawLabel = p.type === "override_score" && typeof p.payload.criterionLabel === "string" ? p.payload.criterionLabel : "";
                  const title = rawLabel ? p.title.replace(rawLabel, criterionLabel(rawLabel, locale === "zh")) : p.title;
                  const checked = Boolean(turn.selectedIds?.[p.id]);
                  const appliedItem = turn.appliedSummary?.find((a) => a.id === p.id);
                  const locked = Boolean(turn.appliedSummary || turn.dismissed || applyingTurnId);

                  return (
                    <label
                      key={p.id}
                      className={`copilot-card ${checked ? "is-checked" : ""} ${appliedItem?.ok ? "is-applied" : ""}`}
                    >
                      <div className="copilot-card-top">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={locked}
                          onChange={() => toggleProposal(turn.id, p.id)}
                        />
                        <span className={`copilot-badge copilot-badge-${meta.tone}`}>
                          {meta.icon}
                          {meta.label}
                        </span>
                        <span className="copilot-card-title">{title}</span>
                      </div>
                      <div className="copilot-card-detail">{p.detail}</div>
                      <div className="copilot-card-impact">
                        {appliedItem ? (
                          <span style={{ color: appliedItem.ok ? "#1F7A5A" : "#B4322F", fontWeight: 600 }}>
                            {appliedItem.ok ? "✓ " : "✕ "}
                            {appliedItem.ok ? appliedItem.summary : failureLabel(appliedItem.error, locale)}
                          </span>
                        ) : (
                          <span>↳ {p.impact}</span>
                        )}
                      </div>
                    </label>
                  );
                })}

                {!turn.appliedSummary && !turn.dismissed && (
                  <div className="copilot-card-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={
                        busy || applyingTurnId !== null ||
                        !(turn.proposals.some((p) => turn.selectedIds?.[p.id]))
                      }
                      onClick={() => void confirmTurn(turn)}
                    >
                      {applyingTurnId === turn.id ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                      {locale === "zh"
                        ? `确认执行已选 (${turn.proposals.filter((p) => turn.selectedIds?.[p.id]).length})`
                        : `Confirm Selected (${turn.proposals.filter((p) => turn.selectedIds?.[p.id]).length})`}
                    </button>
                    <button type="button" className="btn-secondary" disabled={Boolean(applyingTurnId)} onClick={() => dismissTurn(turn.id)}>
                      {locale === "zh" ? "取消" : "Dismiss"}
                    </button>
                  </div>
                )}

                {turn.appliedSummary && (
                  turn.appliedSummary.every((item) => item.ok) ? (
                    <div className="copilot-done-banner" role="status">
                      <CheckCircle2 size={14} />
                      {locale === "zh" ? "已执行所选操作。" : "Selected actions applied."}
                    </div>
                  ) : (
                    <div className="copilot-error" role="alert">
                      {locale === "zh" ? "有操作未执行，请核对结果。" : "Some actions failed. Check each result."}
                    </div>
                  )
                )}

                {turn.dismissed && (
                  <div className="copilot-dismissed">{locale === "zh" ? "已放弃本次建议" : "Dismissed"}</div>
                )}
              </div>
            )}
          </div>
        ))}

        {busy && (
          <div className="copilot-loading">
            <Loader2 size={14} className="spin" />
            {locale === "zh" ? "正在拆解待确认决策…" : "Generating confirmable decisions…"}
          </div>
        )}
        {error && <div className="copilot-error">{error}</div>}
      </div>

      <form
        className="copilot-foot"
        onSubmit={(e) => {
          e.preventDefault();
          void sendInstruction(input);
        }}
      >
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void sendInstruction(input);
            }
          }}
          placeholder={
            locale === "zh"
              ? "添加项目备注：核对续费合同和回款记录"
              : "Type an instruction, e.g. Lower product score to 2.5 and add to insights…"
          }
        />
        <button type="submit" className="btn-primary" disabled={busy || Boolean(applyingTurnId) || !input.trim()}>
          <Send size={14} />
        </button>
      </form>
    </aside>
  );
}
