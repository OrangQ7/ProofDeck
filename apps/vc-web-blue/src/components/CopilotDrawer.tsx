import { publicSite } from "../sample";
import { Brain, Check, CheckCircle2, Eye, FileText, Loader2, Send, Sliders, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnalystResponse, RetryAnalysis } from "./AnalystResponse";
import type { AnalystResult, EvidenceItem, ReviewMode } from "../api";

import { getActor } from "../actor";
import { ApiRequestError, vcApi, type CopilotApplyResponse, type CopilotProposalDto, type CopilotProposalType } from "../api";
import type { Locale } from "../i18n";

interface CopilotTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  analysis?: AnalystResult;
  mode?: ReviewMode;
  failed?: boolean;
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
  onEvidence?: (id: string) => void;
  evidence?: EvidenceItem[];
  onApplied: (res: CopilotApplyResponse) => Promise<void> | void;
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
        label: locale === "zh" ? "写入机构记忆" : "Institutional Memory",
        icon: <Brain size={13} />,
        tone: "violet",
      };
    case "add_partner_note":
      return {
        label: locale === "zh" ? "合伙人备注" : "Partner Note",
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

// Keep a session only while the same deals and eligible evidence are in scope.
// Remounting also isolates late responses from a previous project or permission set.
export function CopilotDrawer(props: CopilotDrawerProps) {
  const sources = useMemo(() => {
    const allowed = (props.evidence ?? []).filter(e => !e.disabledAt && e.aiProcessingAllowed && !e.publicLead);
    return {
      key: allowed.map(e => [e.id, e.sourceVersionId, e.contentHash, e.evidenceType].join("/")).join(","),
      ids: new Set(allowed.map(e => e.id)),
    };
  }, [props.evidence]);
  return <CopilotSession key={props.dealIds.join(",") + ":" + sources.key} {...props} eligible={sources.ids} />;
}

function CopilotSession({
  open,
  locale,
  dealIds,
  companyNames,
  currentInsights,
  hiddenDealIds,
  focusDimensions,
  onClose,
  onEvidence,
  eligible,
  onApplied,
}: CopilotDrawerProps & { eligible: ReadonlySet<string> }) {
  const [question, setQuestion] = useState("");
  const [instruction, setInstruction] = useState("");
  const [runtime, setRuntime] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [applyingTurnId, setApplyingTurnId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setTurns] = useState<CopilotTurn[]>([]);
  const [editing, setEditing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const analyzing = Boolean(onEvidence && dealIds.length === 1 && !editing);
  const [input, setInput] = analyzing ? [question, setQuestion] as const : [instruction, setInstruction] as const;
  const turns = history.filter(turn => Boolean(turn.mode) === analyzing);
  const zh = locale === "zh";
  useEffect(() => {
    if (!open || !analyzing) return;
    let active = true;
    setRuntime(null);
    void vcApi.runtimeConfig().then(cfg => {
      if (active) setRuntime(cfg.provider === "local" || !cfg.hasApiKey ? "local" : cfg.model);
    }).catch(() => { /* Results still identify the actual engine. */ });
    return () => { active = false; };
  }, [open, analyzing]);

  useEffect(() => {
    const el = body.current;
    if (!el) return;
    if (busy || error) el.scrollTop = el.scrollHeight;
    else el.querySelector<HTMLElement>(".copilot-turn-assistant:last-child")?.scrollIntoView({ block: "start" });
  }, [busy, turns.length, error, analyzing]);

  // Keep expanded citations and scroll position when jumping to the original PDF.
  if (!open && !history.length) return null;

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
          `添加合伙人备注：下周约创始人深挖毛利率和前五大客户续费情况`,
          `记住规则：ARR 与财务表口径不一致的项目，上会前必须先要银行流水`,
        ]
      : [
          `Adjust ${firstCo} product score to 3.0 after expert validation`,
          `Add partner note: schedule deep dive on gross margin and retention`,
          `Remember rule: require bank statements whenever BP and Excel ARR conflict`,
        ];

  async function sendInstruction(text: string, mode: ReviewMode = "ask", origin: "composer" | "shortcut" | "retry" = "shortcut") {
    const trimmed = text.trim();
    if (!trimmed || busy || sending.current) return;
    sending.current = true;
    setError(null);
    if (origin === "composer") setInput("");
    const userTurn: CopilotTurn = { id: `u-${Date.now()}`, role: "user", text: trimmed, mode: analyzing ? mode : undefined };
    const previous = turns.at(-1);
    setTurns(prev => origin === "retry" ? prev.filter(t => t.id !== previous?.id) : [...prev, userTurn]);
    setBusy(true);
    try {
      if (analyzing) {
        const result = await vcApi.analyze(dealIds[0]!, mode, mode === "ask" ? trimmed : "", locale);
        setTurns(prev => [...prev, { id: "a-" + Date.now(), role: "assistant", text: "", mode, analysis: result }]);
        return;
      }
      const res = await vcApi.copilotPropose({
        instruction: trimmed,
        dealIds,
        locale,
        currentInsights,
        hiddenDealIds,
        focusDimensions,
      });
      const selectedIds: Record<string, boolean> = {};
      res.proposals.forEach((p) => {
        selectedIds[p.id] = true;
      });
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: res.reply,
          engine: res.engine,
          proposals: res.proposals,
          selectedIds,
        },
      ]);
    } catch (e) {
      if (analyzing) {
        const kind = e instanceof ApiRequestError ? e.kind : e instanceof Error && e.name === "TimeoutError" ? "timeout" : "server";
        const text = kind === "timeout" ? (zh ? "分析超时，未收到结果。" : "Analysis timed out before results arrived.")
          : kind === "offline" ? (zh ? "无法连接本地服务，请确认 ProofDeck 启动窗口仍在运行。" : "Cannot reach the local service. Keep the ProofDeck window running.")
          : (zh ? "本次分析未完成。请确认项目材料和授权仍然有效。" : "Analysis could not finish. Check project files and permissions.");
        setTurns(prev => [...prev, { id: "a-" + Date.now(), role: "assistant", text, mode, failed: true }]);
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const lastQuestion = turns.at(-2);
  const retry = !busy && analyzing && lastQuestion?.role === "user" && lastQuestion.mode
    ? () => void sendInstruction(lastQuestion.text, lastQuestion.mode, "retry") : undefined;

  function toggleProposal(turnId: string, proposalId: string) {
    setTurns((prev) =>
      prev.map((t) =>
        t.id === turnId
          ? { ...t, selectedIds: { ...(t.selectedIds ?? {}), [proposalId]: !(t.selectedIds?.[proposalId] ?? true) } }
          : t
      )
    );
  }

  function dismissTurn(turnId: string) {
    setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, dismissed: true } : t)));
  }

  async function confirmTurn(turn: CopilotTurn) {
    const chosen = (turn.proposals ?? []).filter((p) => turn.selectedIds?.[p.id]);
    if (!chosen.length) return;
    setApplyingTurnId(turn.id);
    setError(null);
    try {
      const res = await vcApi.copilotApply({
        proposals: chosen,
        actor: getActor(locale === "zh"),
        currentInsights,
        hiddenDealIds,
        focusDimensions,
      });
      setTurns((prev) =>
        prev.map((t) => (t.id === turn.id ? { ...t, appliedSummary: res.applied } : t))
      );
      await onApplied(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplyingTurnId(null);
    }
  }

  return (
    <aside className="copilot-drawer" role="dialog" hidden={!open} aria-label={locale === "zh" ? "AI 投资副驾驶" : "VC Copilot"}>
      <div className="copilot-head">
        <div>
          <div className="copilot-title" style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 600 }}>
            <Sparkles size={15} />
            {zh ? (isCompare ? "横向 PK 对话副驾驶" : "项目分析") : isCompare ? "VC Screening Copilot" : "Deal analysis"}
          </div>
          <div className="copilot-sub">
            {analyzing ? (zh ? "只读 · " : "Read-only · ") + (runtime === "local" ? (zh ? "离线检索" : "Offline search")
              : runtime || (zh ? "可回到原文核对" : "Check every source")) : locale === "zh"
              ? `自然语言改分 / 写洞察 / 存记忆 · 确认后图表与报告同步刷新`
              : `Propose score overrides, insights & memory · charts sync on confirm`}
          </div>
        </div>
        {!publicSite && onEvidence && <button type="button" className="analyst-switch" disabled={busy || !!applyingTurnId} onClick={() => { setEditing(v => !v); setError(null); }}>
          {editing ? (zh ? "返回分析" : "Analyze") : (zh ? "建议修改" : "Suggest edits")}
        </button>}
        <button type="button" className="btn-icon" onClick={onClose} aria-label={zh ? "关闭" : "Close"}>
          <X size={16} />
        </button>
      </div>

      {analyzing && <div className="analyst-actions">
        {([["thesis", "投资逻辑", "Thesis"], ["crosscheck", "跨文件核查", "Cross-check"], ["challenge", "反方审查", "Bear case"]] as const).map(([mode, cn, en]) =>
          <button type="button" className="copilot-chip" key={mode} disabled={busy}
            onClick={() => void sendInstruction(zh ? cn : en, mode)}>{zh ? cn : en}</button>)}
      </div>}
      <div className="copilot-body" ref={body} aria-live="polite">
        {analyzing && !turns.length && <p className="copilot-hint">{publicSite ? (zh ? "输入 ARR、合同或客户，检索两份材料中的原文。" : "Search both files for ARR, contracts or customers.") : runtime === "local"
          ? (zh ? "可按上方视角查找原文，也可以直接问问题或测算股比。若需 AI 分析，请前往「基金与模型设置」。"
            : "Choose a review to find passages, ask a question or check entry ownership. Enable AI in Fund & Model Settings for analysis.")
          : zh
          ? "选择上方视角，或直接问项目材料里的问题。比如「客户签的是采购合同，还是试点协议？」"
          : "Choose a review or ask about the evidence. For example, are customers paying or only piloting?"}</p>}
        {!analyzing && !turns.some(t => t.proposals) && (
          <div className="copilot-empty">
            <p className="copilot-hint">
              {locale === "zh"
                ? "直接用自然语言告诉我你要调整什么。我会把你的话拆成几条清晰决策，你勾选确认后才会落库并联动重绘雷达图与报告："
                : "Tell me what to update in plain language. I will generate clear, confirmable decision cards before updating charts or reports:"}
            </p>
            <div className="copilot-chips">
              {quickPrompts.map((q) => (
                <button key={q} type="button" className="copilot-chip" disabled={busy} onClick={() => void sendInstruction(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <div key={turn.id} className={`copilot-turn copilot-turn-${turn.role}`}>
            {turn.analysis && onEvidence ? <AnalystResponse result={turn.analysis} zh={zh} eligible={eligible} onEvidence={onEvidence}
              onRetry={turn === turns.at(-1) ? retry : undefined}/> : turn.failed ? (
              <div className="copilot-error" role="alert">{turn.text}{turn === turns.at(-1) && retry && <RetryAnalysis zh={zh} onRetry={retry} />}</div>
            ) : <div className="copilot-bubble">
              <div>{turn.text}</div>
              {turn.engine && (
                <div className="copilot-engine">
                  {turn.engine === "local-parser" ? (locale === "zh" ? "本地规则解析" : "Local parser") : turn.engine}
                </div>
              )}
            </div>}

            {turn.proposals && turn.proposals.length > 0 && (
              <div className="copilot-cards">
                {turn.proposals.map((p) => {
                  const meta = typeMeta(p.type, locale);
                  const checked = Boolean(turn.selectedIds?.[p.id]);
                  const appliedItem = turn.appliedSummary?.find((a) => a.id === p.id);
                  const locked = Boolean(turn.appliedSummary || turn.dismissed);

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
                        <span className="copilot-card-title">{p.title}</span>
                      </div>
                      <div className="copilot-card-detail">{p.detail}</div>
                      <div className="copilot-card-impact">
                        {appliedItem ? (
                          <span style={{ color: appliedItem.ok ? "#1F7A5A" : "#B4322F", fontWeight: 600 }}>
                            {appliedItem.ok ? "✓ " : "✕ "}
                            {appliedItem.summary}
                            {appliedItem.error ? ` (${appliedItem.error})` : ""}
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
                        applyingTurnId === turn.id ||
                        !(turn.proposals.some((p) => turn.selectedIds?.[p.id]))
                      }
                      onClick={() => void confirmTurn(turn)}
                    >
                      {applyingTurnId === turn.id ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                      {locale === "zh"
                        ? `确认执行已选 (${turn.proposals.filter((p) => turn.selectedIds?.[p.id]).length})`
                        : `Confirm Selected (${turn.proposals.filter((p) => turn.selectedIds?.[p.id]).length})`}
                    </button>
                    <button type="button" className="btn-secondary" onClick={() => dismissTurn(turn.id)}>
                      {locale === "zh" ? "取消" : "Dismiss"}
                    </button>
                  </div>
                )}

                {turn.appliedSummary && (
                  <div className="copilot-done-banner">
                    <CheckCircle2 size={14} />
                    {locale === "zh" ? "已确认落库，雷达图、指标表与汇报内容已实时更新。" : "Applied! Charts and reports have been updated."}
                  </div>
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
            {analyzing ? (zh ? "正在检索材料并核对引文…" : "Searching and checking citations…") :
              zh ? "正在拆解待确认决策…" : "Generating confirmable decisions…"}
          </div>
        )}
        {error && <div className="copilot-error">{error}</div>}
      </div>

      <form
        className="copilot-foot"
        onSubmit={(e) => {
          e.preventDefault();
          void sendInstruction(input, "ask", "composer");
        }}
      >
        <textarea
          aria-label={analyzing ? (zh ? "研究问题" : "Research question") : (zh ? "修改指令" : "Instruction")}
          rows={2}
          maxLength={analyzing ? 2000 : undefined}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void sendInstruction(input, "ask", "composer");
            }
          }}
          placeholder={
            publicSite ? (zh ? "搜索材料中的关键词…" : "Search the documents…") : analyzing ? (zh ? "查原文、核对收入或测算投后股比…" : "Find evidence or check entry ownership…") : locale === "zh"
              ? "输入修改指令，如：把灵犀产品分降到2.5并写进早会结论… (Enter 发送)"
              : "Type an instruction, e.g. Lower product score to 2.5 and add to insights…"
          }
        />
        <button type="submit" aria-label={zh ? "发送" : "Send"} className="btn-primary" disabled={busy || !input.trim()}>
          <Send size={14} />
        </button>
      </form>
    </aside>
  );
}
