import { useEffect, useRef, useState } from "react";
import { vcApi, type DashboardDeal, type RuntimeConfigDto } from "../api";
import { planScreening, runScreeningBatch, type BatchRow, type BatchStatus } from "../batch-screening";
import { stageLabel } from "../text";
import "./batch-screening.css";

const labels: Record<BatchStatus, [string, string]> = {
  ready: ["待初筛", "Ready"],
  sample: ["跳过 · 演示项目", "Skipped · sample"],
  outside: ["跳过 · 不适用早期模板", "Skipped · outside template"],
  empty: ["跳过 · 尚未上传材料", "Skipped · no files"],
  unread: ["跳过 · 有材料未读完", "Skipped · files not ready"],
  restricted: ["跳过 · 材料权限受限", "Skipped · restricted files"],
  ineligible: ["跳过 · 请检查材料与权限", "Skipped · check files and permissions"],
  active: ["跳过 · 已在初筛", "Skipped · already running"],
  running: ["正在初筛", "Screening"],
  completed: ["已完成", "Completed"],
  reused: ["已复用上次结果", "Previous results reused"],
  partial: ["部分完成 · 请核对", "Partial · review required"],
  failed: ["失败 · 请在项目内核对", "Failed · check the deal"],
  cancelled: ["已取消", "Cancelled"],
  stopped: ["已停止 · 未发起", "Stopped before start"],
  submitted: ["仍在运行 · 在项目内查看", "Still running · open the deal to follow"],
  unknown: ["状态未确认 · 请先核对记录", "Unconfirmed · check history before retrying"],
  changed: ["设置已变更 · 请重新确认", "Settings changed · reopen to confirm"],
};

interface Props {
  deals: DashboardDeal[];
  zh: boolean;
  onClose: () => void;
  onFinished: () => Promise<void>;
}

export function BatchScreening({ deals, zh, onClose, onFinished }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const started = useRef(false);
  const stop = useRef(false);
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [config, setConfig] = useState<RuntimeConfigDto>();
  const [phase, setPhase] = useState<"loading" | "error" | "confirm" | "running" | "stopping" | "done">("loading");

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let closed = false;
    stop.current = false;
    Promise.all([vcApi.runtimeConfig(), planScreening(vcApi, deals)]).then(([runtime, plan]) => {
      if (closed) return;
      setConfig(runtime);
      setRows(plan);
      setPhase(runtime.revision && (runtime.provider === "local" || runtime.hasApiKey) ? "confirm" : "error");
    }).catch(() => { if (!closed) setPhase("error"); });
    return () => { closed = true; stop.current = true; element.close(); };
  }, [deals]);

  const ready = rows.filter(row => row.status === "ready").length;
  const active = phase === "running" || phase === "stopping";
  const start = async () => {
    if (!config || started.current || !ready || phase !== "confirm") return;
    started.current = true;
    setPhase("running");
    await runScreeningBatch(vcApi, rows, config, next =>
      setRows(old => old.map(row => row.deal.id === next.deal.id ? next : row)), () => stop.current);
    setPhase("done");
    await onFinished();
  };

  return <dialog className="modal-panel batch-screening" ref={dialog} aria-labelledby="batch-heading"
    onCancel={e => { e.preventDefault(); if (!active) onClose(); }}>
    <header className="modal-head">
      <h2 id="batch-heading">{zh ? "批量初筛" : "Batch screening"}</h2>
      <span>{zh ? `已选 ${deals.length} 个项目` : `${deals.length} deals selected`}</span>
    </header>
    {phase === "loading" ? <p role="status">{zh ? "正在核对材料与运行模式…" : "Checking files and screening mode…"}</p> :
      phase === "error" ? <p role="alert">{zh ? "无法核实材料或运行模式。请刷新后重试。" : "Could not verify files or screening mode. Refresh and try again."}</p> :
      config && <>
        {config.provider === "local" ?
          <p>{zh ? "离线核对材料覆盖情况，不调用模型。新结果会成为项目的最新记录，历史结果保留。" :
            "Offline checks measure evidence coverage without calling AI. A new run becomes the latest record. History is preserved."}</p> :
          <p className="batch-notice">
            <strong>{config.provider === "openai" ? "OpenAI" : "Anthropic"} · {config.model}</strong><br/>
            {zh ? "按顺序向下方服务发送项目资料摘录，可能产生 API 费用。请确认有权发送。" :
              "Selected deal excerpts go to this service one deal at a time. API charges may apply. Confirm you may share these materials."}
            <br/>{config.baseUrl}
          </p>}
        <ul aria-live="polite">
          {rows.map(({ deal, status, progress }) => <li key={deal.id} data-state={status}>
            <div><strong>{deal.companyName}</strong><small>{stageLabel(deal.roundName || deal.stage, zh)}</small></div>
            <span>{labels[status][zh ? 0 : 1]}{progress && ` · ${progress}`}</span>
          </li>)}
        </ul>
        {active && <p role="status">{zh ? "停止后不再发起新项目，已提交的初筛会继续运行。" :
          "Stopping the queue leaves any submitted screening running."}</p>}
      </>}
    <footer className="modal-foot">
      {active ? <button type="button" className="btn-secondary" disabled={phase === "stopping"}
        onClick={() => { stop.current = true; setPhase("stopping"); }}>
        {phase === "stopping" ? (zh ? "正在停止…" : "Stopping…") : (zh ? "停止队列" : "Stop queue")}</button> :
        <button type="button" className="btn-secondary" onClick={onClose}>{zh ? "关闭" : "Close"}</button>}
      {phase === "confirm" && ready > 0 && <button type="button" className="btn-primary" onClick={() => void start()}>
        {config?.provider === "local" ? (zh ? "开始离线核对" : "Run offline checks") :
          (zh ? "确认发送并初筛" : "Send and screen")} ({ready})
      </button>}
    </footer>
  </dialog>;
}
