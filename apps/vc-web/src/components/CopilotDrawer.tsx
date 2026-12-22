import { Brain, Check, CheckCircle2, Eye, FileText, Loader2, Send, Sliders, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnalystResponse, RetryAnalysis } from "./AnalystResponse";
import type { AnalystResult, RuntimeConfigDto, EvidenceItem, ReviewMode } from "../api";
import { inDemo, webTrial } from "../case-mode";

import { useActor } from "../actor";
import { ApiRequestError, OPENAI_MODEL, isSolModel, vcApi, type CopilotApplyResponse, type CopilotProposalDto, type CopilotProposalType } from "../api";
import type { Locale } from "../i18n";
import { criterionLabel } from "../text";

interface CopilotTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  analysis?: AnalystResult;
  mode?: ReviewMode;
  requestKey?: string;
  failed?: boolean;
  engine?: string;
  proposals?: CopilotProposalDto[];
  selectedIds?: Record<string, boolean>;
  appliedSummary?: CopilotApplyResponse["applied"];
  dismissed?: boolean;
}

// A hidden drawer keeps its request alive. Count actual wait time, without
// implying that the server has reached any particular stage of the review.
function AnalysisWait({ startedAt, local, zh }: { startedAt: number; local: boolean; zh: boolean }) {
  const elapsed = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [seconds, setSeconds] = useState(elapsed);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(elapsed()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return <div className="copilot-loading" style={{ padding: "0 16px 12px" }}>
    <Loader2 size={14} className="spin" aria-hidden="true" style={{ flexShrink: 0 }} />
    <div role="status">
      {local ? (zh ? "正在检索原文…" : "Searching documents…") : (zh ? "正在等待分析结果…" : "Waiting for analysis…")}
      {seconds >= 4 && <div className="copilot-sub">{zh
        ? "可以先收起面板。留在当前项目，稍后打开「项目分析」查看结果。"
        : "You can close this panel. Stay on this deal and reopen Analyze deal to see the result."}</div>}
    </div>
    {seconds > 0 && <span role="timer" style={{ marginLeft: "auto", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
      {zh ? `${seconds} 秒` : `${seconds}s`}
    </span>}
  </div>;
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
  const sources = useMemo(() => {
    const allowed = (props.evidence ?? []).filter(e => !e.disabledAt && e.aiProcessingAllowed && e.storageAllowed !== false && !e.publicLead);
    return {
      key: JSON.stringify(allowed.map(e => [e.id, e.sourceVersionId, e.contentHash, e.evidenceType,e.materialTitle,e.locationValue,e.locationType])),
      items: new Map(allowed.map(e => [e.id, e])),
    };
  }, [props.evidence]);
  return <CopilotSession key={JSON.stringify([actor, props.dealIds, sources.key])} {...props} actor={actor} eligible={sources.items} />;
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
  onEvidence,
  eligible,
  onApplied,
}: CopilotDrawerProps & { actor: string; eligible: ReadonlyMap<string, EvidenceItem> }) {
  const [question, setQuestion] = useState("");
  const [instruction, setInstruction] = useState("");
  const [runtime, setRuntime] = useState<RuntimeConfigDto | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ startedAt: number; local: boolean } | null>(null);
  const busy = pending !== null;
  const sending = useRef(false);
  const sequence = useRef(0);
  const [applyingTurnId, setApplyingTurnId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setTurns] = useState<CopilotTurn[]>([]);
  const [editing, setEditing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const revealed = useRef<string | undefined>();
  const analyzing = Boolean(onEvidence && dealIds.length === 1 && !editing);
  const [input, setInput] = analyzing ? [question, setQuestion] as const : [instruction, setInstruction] as const;
  const turns = useMemo(() => history.filter(turn => Boolean(turn.mode) === analyzing), [history, analyzing]);
  const lastTurn = turns.at(-1);
  const lastQuestion = turns.at(-2);
  const zh = locale === "zh";
  useEffect(() => {
    if (!open) return;
    let active = true;
    let version = 0;
    const refresh = () => {
      const ticket = ++version;
      setRuntime(null);
      setRuntimeError(null);
      void vcApi.runtimeConfig().then(cfg => {
        if (!active || ticket !== version) return;
        if (!cfg.revision || (cfg.provider === "openai" && cfg.model !== OPENAI_MODEL) ||
            (cfg.provider !== "local" && (!cfg.hasApiKey || !cfg.model)) ||
            ((webTrial || inDemo) && cfg.provider !== "local")) {
          setRuntimeError(zh ? "模型配置缺失或不匹配，已停止请求。请检查模型与密钥。" : "Missing or unexpected model configuration. No request sent. Check your model and key.");
          return;
        }
        setRuntime(cfg);
      }).catch(() => {
        if (active && ticket === version) setRuntimeError(zh ? "无法确认分析模式，请重新打开。" : "Could not confirm the mode. Reopen analysis.");
      });
    };
    refresh();
    window.addEventListener("pd-runtime", refresh);
    return () => { active = false; window.removeEventListener("pd-runtime", refresh); };
  }, [open, analyzing, zh]);

  useEffect(() => {
    const el = body.current;
    if (!open || !el) return;
    if (busy || error) el.scrollTop = el.scrollHeight;
    else if (lastTurn && lastTurn.id !== revealed.current) {
      el.querySelector<HTMLElement>(".copilot-turn-assistant:last-child")?.scrollIntoView({ block: "start" });
      revealed.current = lastTurn.id;
    }
  }, [open, busy, lastTurn?.id, error, analyzing]);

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
          `添加项目备注：约创始人核对大客户续费情况`,
          `记住规则：ARR 与财务表口径不一致的项目，上会前必须先要银行流水`,
        ]
      : [
          `Adjust ${firstCo} product score to 3.0 after expert validation`,
          `Add partner note: schedule deep dive on gross margin and retention`,
          `Remember rule: require bank statements whenever BP and Excel ARR conflict`,
        ];

  async function sendInstruction(text: string, mode: ReviewMode = "ask", origin: "composer" | "shortcut" | "retry" = "shortcut") {
    const trimmed = text.trim();
    if (!trimmed || busy || applyingTurnId || sending.current || !runtime) return;
    sending.current = true;
    setError(null);
    if (origin === "composer") setInput("");
    const id = ++sequence.current;
    const userTurn: CopilotTurn = { id: `u-${id}`, role: "user", text: trimmed, mode: analyzing ? mode : undefined,
      requestKey: analyzing ? JSON.stringify([locale, runtime?.revision, mode, trimmed]) : undefined };
    setTurns(prev => origin === "retry" ? prev.filter(t => t.id !== lastTurn?.id) : [...prev, userTurn]);
    setPending({ startedAt: Date.now(), local: runtime?.provider === "local" });
    try {
      if (analyzing) {
        const result = await vcApi.analyze(dealIds[0]!, mode, mode === "ask" ? trimmed : "", locale, runtime.revision);
        if (result.findings.length && runtime.provider === "openai") {
          const cached = result.cache === "hit" || result.cache === "shared";
          const receipts = result.receipts?.filter(row => row.status === 200) ?? [];
          if (!isSolModel(result.engine) || (result.reviewedBy != null && !isSolModel(result.reviewedBy)) ||
              receipts.some(row => !isSolModel(row.model)) || (!cached && !receipts.length)) {
            setTurns(prev => [...prev, { id: "a-" + id, role: "assistant", mode, failed: true, text: zh
              ? "未能确认返回模型为 " + OPENAI_MODEL + "，已隐藏分析。"
              : "Could not verify " + OPENAI_MODEL + " as the responding model. Analysis withheld." }]);
            return;
          }
        }
        // Only the gateway can confirm reuse against current permissions and
        // sources. Keep a new answer if the same question caused a fresh run.
        const repeated = origin !== "retry" && result.cache === "hit" && lastTurn?.analysis &&
          !lastTurn.analysis.partial && (!lastTurn.analysis.reason || lastTurn.analysis.reason === "offline") &&
          lastQuestion?.requestKey === userTurn.requestKey;
        const answer: CopilotTurn = { id: "a-" + id, role: "assistant", text: "", mode, analysis: result };
        setTurns(prev => repeated
          ? [...prev.filter(t => t.id !== userTurn.id && t.id !== lastTurn.id), answer]
          : [...prev, answer]);
        return;
      }
      const res = await vcApi.copilotPropose({
        revision: runtime.revision,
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
          id: `a-${id}`,
          role: "assistant",
          text: res.reply,
          engine: res.engine,
          proposals: res.proposals,
          selectedIds: {},
        },
      ]);
    } catch (e) {
      if (!analyzing && e instanceof ApiRequestError && e.code === "stale_config") {
        setTurns(prev => prev.filter(t => t.id !== userTurn.id));
        setInstruction(draft => draft || trimmed);
        setRuntime(null);
        setRuntimeError(zh ? "模式已更改，请重新打开面板核对。指令已保留。" : "Mode changed. Reopen this panel to check the settings. Your draft has been kept.");
        return;
      }
      if (analyzing) {
        if (e instanceof ApiRequestError && (e.code === "stale_config" || e.code === "analysis_evidence_changed")) {
          // Don't offer a one-click resubmission against changed permissions or a different model.
          const changed = e.code === "analysis_evidence_changed";
          const unanswered = origin === "retry" ? lastQuestion?.id : userTurn.id;
          setTurns(prev => prev.filter(t => changed ? !t.mode : t.id !== unanswered));
          if (mode === "ask") setQuestion(draft => draft || trimmed);
          setRuntime(null);
          setRuntimeError(changed
            ? (zh ? "材料、授权或模型已变更，已隐藏旧分析。请刷新项目后再试。" : "Sources, permissions or model settings changed. Previous analysis hidden. Refresh the deal.")
            : e.message);
          return;
        }
        const kind = e instanceof ApiRequestError ? e.kind : e instanceof Error && e.name === "TimeoutError" ? "timeout" : "server";
        const text = e instanceof ApiRequestError && e.status && e.status !== 404 ? e.message : kind === "timeout" ? (zh ? "分析超时，未收到结果。" : "Analysis timed out before results arrived.")
          : kind === "offline" ? (zh ? "无法连接本地服务，请确认 ProofDeck 启动窗口仍在运行。" : "Cannot reach the local service. Keep the ProofDeck window running.")
          : (zh ? "本次分析未完成。请确认项目材料和授权仍然有效。" : "Analysis could not finish. Check project files and permissions.");
        setTurns(prev => [...prev, { id: "a-" + id, role: "assistant", text, mode, failed: true }]);
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      sending.current = false;
      setPending(null);
    }
  }

  const retry = !busy && analyzing && runtime && lastQuestion?.role === "user" && lastQuestion.mode
    ? () => void sendInstruction(lastQuestion.text, lastQuestion.mode, "retry") : undefined;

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
    <aside className="copilot-drawer" role="dialog" hidden={!open} aria-label={locale === "zh" ? "AI 投资副驾驶" : "VC Copilot"}>
      <div className="copilot-head">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 700, fontSize: 14 }}>
            <Sparkles size={15} />
            {zh ? (isCompare ? "横向 PK 对话副驾驶" : "项目分析") : isCompare ? "VC Screening Copilot" : "Deal analysis"}
          </div>
          <div className="copilot-sub">
            {analyzing ? (zh ? "只读 · " : "Read-only · ") + (runtime?.provider === "local" ? (zh ? "离线检索" : "Offline search")
              : runtimeError ? (zh ? "暂停分析" : "Analysis paused") : runtime?.model || (zh ? "核对模式" : "Checking mode")) : locale === "zh"
              ? `当前记录人　${actor} · 勾选后确认执行`
              : `Operator: ${actor} · Select and confirm changes`}
          </div>
        </div>
        {onEvidence && <button type="button" className="analyst-switch" disabled={busy || !!applyingTurnId} onClick={() => { setEditing(v => !v); setError(null); }}>
          {editing ? (zh ? "返回分析" : "Analyze") : (zh ? "建议修改" : "Suggest edits")}
        </button>}
        <button type="button" className="btn-icon" onClick={onClose} aria-label={zh ? "关闭" : "Close"}
          title={analyzing && busy ? (zh ? "收起面板，分析会继续" : "Close panel and keep analyzing") : undefined}>
          <X size={16} />
        </button>
      </div>

      {analyzing && <div className="analyst-actions">
        {([["thesis", "投资逻辑", "Thesis"], ["crosscheck", "跨文件核查", "Cross-check"], ["challenge", "反方审查", "Bear case"]] as const).map(([mode, cn, en]) =>
          <button type="button" className="copilot-chip" key={mode} disabled={busy || !runtime}
            onClick={event => { if (event.detail <= 1) void sendInstruction(zh ? cn : en, mode); }}>{zh ? cn : en}</button>)}
      </div>}
      <div className="copilot-body" ref={body} aria-live="polite">
        {analyzing && runtime && !turns.length && <p className="copilot-hint">{runtime.provider === "local"
          ? (zh ? "选择上方视角查找原文，也可以直接问问题或测算股比。"
            : "Choose a review to find passages, ask a question or check entry ownership.")
          : (zh ? "发送问题或选择分析会将授权材料摘录交给所选模型，按 API 用量计费。"
            : "Questions and reviews send permitted excerpts to your selected model. API fees apply.")}</p>}
        {!analyzing && runtime && <p className="copilot-hint" role="status" style={{overflowWrap:"anywhere"}}>
          {runtime.provider === "local" ? (zh ? "离线解析，不调用模型。" : "Local commands. No model calls.")
            : runtime.model + " · " + runtime.baseUrl + (zh
              ? " · 生成建议可能发送指令、项目概况和评分依据，按 API 用量计费。"
              : " · Generating suggestions may send your instruction, deal profiles and scoring rationale. API fees apply.")}
        </p>}
        {!analyzing && turns.length === 0 && (
          <div className="copilot-empty">
            <p className="copilot-hint">
              {locale === "zh"
                ? "输入要调整的内容。核对目标和正文，勾选需要执行的操作后再确认。"
                : "Tell me what to update in plain language. I will generate clear, confirmable decision cards before updating charts or reports:"}
            </p>
            <div className="copilot-chips">
              {quickPrompts.map((q) => (
                <button key={q} type="button" className="copilot-chip" disabled={busy || !!applyingTurnId || !runtime} onClick={() => void sendInstruction(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <div key={turn.id} className={`copilot-turn copilot-turn-${turn.role}`}>
            {turn.analysis && onEvidence ? <AnalystResponse result={turn.analysis} zh={zh} eligible={eligible} onEvidence={onEvidence}
              onRetry={turn === lastTurn && turn.analysis.reason && turn.analysis.reason !== "offline" ? retry : undefined}/> : turn.failed ? (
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

        {busy && !analyzing && (
          <div className="copilot-loading">
            <Loader2 size={14} className="spin" />
            {zh ? "正在拆解待确认决策…" : "Generating confirmable decisions…"}
          </div>
        )}
        {error && <div className="copilot-error">{error}</div>}
      </div>

      {runtimeError && <div className="copilot-error" role="alert" style={{ margin: "0 16px 12px" }}>{runtimeError}</div>}
      {open && analyzing && pending && <AnalysisWait {...pending} zh={zh} />}
      <form
        className="copilot-foot"
        onSubmit={(e) => {
          e.preventDefault();
          void sendInstruction(input, "ask", "composer");
        }}
      >
        <textarea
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
            analyzing ? (zh ? "查原文、核对收入或测算投后股比…" : "Find evidence or check entry ownership…") : locale === "zh"
              ? "添加项目备注：核对续费合同和回款记录"
              : "Type an instruction, e.g. Lower product score to 2.5 and add to insights…"
          }
        />
        <button type="submit" aria-label={zh ? "发送" : "Send"} className="btn-primary" disabled={busy || !!applyingTurnId || !runtime || !input.trim()}>
          <Send size={14} />
        </button>
      </form>
    </aside>
  );
}
