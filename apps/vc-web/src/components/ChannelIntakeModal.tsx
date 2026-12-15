import { ArrowRight, Check, CheckCircle2, Copy, FileText, Inbox, Loader2, Play, Radio, RefreshCw, Square, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { getActor } from "../actor";
import { vcApi, type FeishuIntakeStatus, type ScreeningDigestDto, type WeChatFileItem } from "../api";
import type { Locale } from "../i18n";
import { confirmPdfVisionIfNeeded } from "../privacy";

interface ChannelIntakeModalProps {
  locale: Locale;
  onClose: () => void;
  onImportedDeal: (dealId: string) => Promise<void>;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChannelIntakeModal({ locale, onClose, onImportedDeal }: ChannelIntakeModalProps) {
  const [tab, setTab] = useState<"wechat" | "feishu">("wechat");
  const [wxFiles, setWxFiles] = useState<WeChatFileItem[]>([]);
  const [wxFilter, setWxFilter] = useState("");
  const [importingPath, setImportingPath] = useState<string | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);
  const [digest, setDigest] = useState<ScreeningDigestDto | null>(null);
  const [copiedDigest, setCopiedDigest] = useState(false);
  const [feishu, setFeishu] = useState<FeishuIntakeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const dropInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [wxRes, fsRes] = await Promise.all([
      vcApi.wechatFiles(40).catch(() => ({ roots: [], items: [] as WeChatFileItem[] })),
      vcApi.feishuStatus().catch(() => null),
    ]);
    setWxFiles(wxRes.items);
    setFeishu(fsRes);
  }, []);

  useEffect(() => {
    void load();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [load, onClose]);

  useEffect(() => {
    if (!feishu?.running) return;
    const timer = window.setInterval(() => {
      void vcApi.feishuStatus().then(setFeishu).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [feishu?.running]);

  const importWx = async (item: WeChatFileItem) => {
    if (!(await confirmPdfVisionIfNeeded([{ name: item.name }], locale))) return;
    setImportingPath(item.fullPath);
    setMsg(null);
    setDigest(null);
    try {
      const res = await vcApi.importWeChatFile(item.fullPath, true, getActor(locale === "zh"));
      if (res.digest) {
        setDigest(res.digest);
      } else {
        setMsg(
          locale === "zh"
            ? `已从微信导入「${res.companyName}」。`
            : `Imported "${res.companyName}" from WeChat and started screening.`
        );
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingPath(null);
    }
  };

  const quickTriage = async (file: File) => {
    if (!(await confirmPdfVisionIfNeeded([file], locale))) return;
    setQuickBusy(true);
    setMsg(null);
    setDigest(null);
    try {
      const res = await vcApi.quickTriageFile(file, getActor(locale === "zh"));
      setDigest(res.digest);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickBusy(false);
    }
  };

  const copyDigest = async () => {
    if (!digest) return;
    await navigator.clipboard.writeText(digest.markdown);
    setCopiedDigest(true);
    window.setTimeout(() => setCopiedDigest(false), 1800);
  };

  const toggleFeishu = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const next = feishu?.running ? await vcApi.stopFeishu() : await vcApi.startFeishu();
      setFeishu(next);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const filteredWx = wxFiles.filter((f) =>
    !wxFilter.trim() || f.name.toLowerCase().includes(wxFilter.trim().toLowerCase())
  );

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 756, maxHeight: "88vh", overflowY: "auto", display: "block" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Inbox size={17} />
            <h2>{locale === "zh" ? "微信 / 飞书收件箱" : "WeChat & Feishu BP Intake"}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <nav className="ws-tabs" style={{ margin: "12px 0" }}>
          <button type="button" className={`ws-tab ${tab === "wechat" ? "is-active" : ""}`} onClick={() => setTab("wechat")}>
            {locale === "zh" ? `微信本地文件 (${wxFiles.length})` : `WeChat Files (${wxFiles.length})`}
          </button>
          <button type="button" className={`ws-tab ${tab === "feishu" ? "is-active" : ""}`} onClick={() => setTab("feishu")}>
            {locale === "zh" ? "飞书机器人实时收件" : "Feishu Bot Live Intake"}
            {feishu?.running ? (
              <span className="pill pill-proceed" style={{ marginLeft: 8, fontSize: 11 }}>
                {feishu.ready ? (locale === "zh" ? "监听中" : "Live") : (locale === "zh" ? "启动中…" : "Starting…")}
              </span>
            ) : null}
          </button>
        </nav>

        {msg ? <div className="status-toast" role="status" aria-live="polite" style={{ marginTop: 0, marginBottom: 12 }}>{msg}</div> : null}

        {tab === "wechat" && !digest && <>
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f && !quickBusy) void quickTriage(f);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "10px 14px",
            marginBottom: 12,
            borderRadius: 8,
            border: "1px dashed var(--accent-cobalt, #2B4C9B)",
            background: "rgba(20, 48, 107, 0.04)",
          }}
        >
          <div style={{ fontSize: 12.5 }}>
            <strong>{locale === "zh" ? "拖入 BP，或从下方选择微信本地文件" : "Instant Triage: Drop any BP from chat here"}</strong>
            <div className="company-sub" style={{ fontSize: 11.5 }}>
              {locale === "zh" ? "导入项目材料，查看覆盖情况和待核实问题。支持 PDF、PPTX、XLSX、MD。" : "Import materials to review coverage and follow-up questions."}
            </div>
          </div>
          <button
            type="button"
            className="btn-primary"
            style={{ flexShrink: 0 }}
            disabled={quickBusy || importingPath !== null}
            onClick={() => dropInputRef.current?.click()}
          >
            {quickBusy ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}
            {quickBusy ? (locale === "zh" ? "正在速筛…" : "Screening…") : (locale === "zh" ? "选文件速筛" : "Quick triage")}
          </button>
          <input
            ref={dropInputRef}
            type="file"
            accept=".pdf,.pptx,.docx,.xlsx,.csv,.md,.txt"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void quickTriage(f);
            }}
          />
        </div>

        </>}
        {/* Instant Screening Digest Card */}
        {tab === "wechat" && digest ? (
          <div
            style={{
              padding: "14px 16px",
              marginBottom: 12,
              borderRadius: 8,
              border: "1px solid var(--border-rule)",
              background: "#F6F8FA",
              display: "grid",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 14.5 }}>{digest.companyName}</strong>
                <span className={`pill ${digest.verdict === "proceed" ? "pill-proceed" : digest.verdict === "reject" ? "pill-reject" : "pill-watch"}`}>
                  {locale === "zh" ? digest.verdictLabelZh : digest.verdictLabelEn}
                </span>
                {digest.tier && <span className="pill pill-neutral">{locale === "zh" ? "评级" : "Tier"} {digest.tier}</span>}
                <span className="company-sub" style={{ fontSize: 12 }}>
                  {locale === "zh" ? `覆盖率 ${digest.coverage}%` : `Coverage ${digest.coverage}%`}
                  {digest.conflictsCount > 0 ? (locale === "zh" ? ` · ${digest.conflictsCount} 处冲突` : ` · ${digest.conflictsCount} conflicts`) : ""}
                </span>
              </div>
              <div style={{ display: "inline-flex", gap: 6 }}>
                <button type="button" className="btn-secondary" style={{ fontSize: 12 }} onClick={() => void copyDigest().catch(() => setMsg(locale === "zh" ? "无法复制，请检查剪贴板权限。" : "Clipboard unavailable."))}>
                  {copiedDigest ? <Check size={13} /> : <Copy size={13} />}
                  {copiedDigest ? (locale === "zh" ? "已复制速报" : "Copied") : (locale === "zh" ? "复制发微信/飞书群" : "Copy for chat")}
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ fontSize: 12 }}
                  onClick={async () => { await onImportedDeal(digest.dealId); onClose(); }}
                >
                  {locale === "zh" ? "进入项目工作台" : "Open deal"}
                  <ArrowRight size={13} />
                </button>
              </div>
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--reject-fg, #9E2B28)", marginBottom: 4 }}>
                {locale === "zh" ? "待核实问题" : "Questions to verify"}
              </div>
              {digest.topQuestions.length ? (
                <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, display: "grid", gap: 3 }}>
                  {digest.topQuestions.map((q) => <li key={q}>{q}</li>)}
                </ol>
              ) : (
                <div className="company-sub" style={{ fontSize: 12 }}>
                  {locale === "zh" ? "暂未提取到待核实问题，请复核原件。" : "Review the original materials for open questions."}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {tab === "wechat" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, overflow: "hidden", flex: 1 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                value={wxFilter}
                onChange={(e) => setWxFilter(e.target.value)}
                placeholder={locale === "zh" ? "搜索已下载到本机的微信文件…" : "Filter received WeChat files…"}
                style={{ flex: 1, padding: "7px 10px", border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
              />
              <button type="button" className="btn-secondary" onClick={() => void load()}>
                <RefreshCw size={13} />
                {locale === "zh" ? "刷新" : "Refresh"}
              </button>
            </div>

            <div className="ev-list" style={{ flex: 1 }}>
              {filteredWx.length === 0 ? (
                <div className="empty-state" style={{ padding: 28 }}>
                  <p>{locale === "zh" ? "未在微信本地目录扫描到匹配的 PDF / PPT / Excel 文件。" : "No matching files found in local WeChat directory."}</p>
                </div>
              ) : (
                filteredWx.map((item) => (
                  <div key={item.fullPath} className="mat-row">
                    <div className="mat-info" style={{ minWidth: 0 }}>
                      <FileText size={16} color="var(--accent-cobalt)" style={{ flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 420 }}>
                          {item.name}
                        </strong>
                        <div className="company-sub tabular">
                          {item.ext.toUpperCase()} · {fmtSize(item.sizeBytes)} · {new Date(item.receivedAt).toLocaleString()}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ flexShrink: 0 }}
                      disabled={importingPath !== null}
                      onClick={() => void importWx(item)}
                    >
                      {importingPath === item.fullPath ? <Loader2 size={13} className="spin" /> : null}
                      {importingPath === item.fullPath
                        ? (locale === "zh" ? "导入中…" : "Importing…")
                        : (locale === "zh" ? "导入并核对" : "Import & Screen")}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14, overflow: "auto", flex: 1 }}>
            <div className="panel" style={{ background: "var(--bg-subtle)" }}>
              <div className="panel-head" style={{ marginBottom: 8 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Radio size={15} color={feishu?.running ? "#1F7A5A" : "#5F687B"} />
                  <strong>
                    {feishu?.running
                      ? feishu.ready
                        ? (locale === "zh" ? "飞书机器人正在实时监听" : "Feishu Bot Listening (Ready)")
                        : (locale === "zh" ? "正在连接飞书事件总线…" : "Connecting to Feishu event bus…")
                      : (locale === "zh" ? "飞书实时监听未开启" : "Feishu Bot Listener Stopped")}
                  </strong>
                </div>
                <button
                  type="button"
                  className={feishu?.running ? "btn-danger" : "btn-primary"}
                  disabled={busy}
                  onClick={() => void toggleFeishu()}
                >
                  {feishu?.running ? <Square size={13} /> : <Play size={13} />}
                  {feishu?.running
                    ? (locale === "zh" ? "停止监听" : "Stop listener")
                    : (locale === "zh" ? "开启飞书监听" : "Start listener")}
                </button>
              </div>
              <p className="muted-copy">
                {locale === "zh"
                  ? "将 BP 发给已配置的飞书机器人。接收后自动导入项目，并在原会话尝试回复材料速报。请先确认群成员有权查看。"
                  : "The configured bot imports decks and attempts to reply with a summary. Verify recipients before sending."}
              </p>
              {feishu?.lastError ? (
                <div className="banner-error" style={{ marginTop: 10 }}>{feishu.lastError}</div>
              ) : null}
            </div>

            <div>
              <div className="matrix-dim-title">
                {locale === "zh" ? `最近飞书自动导入记录 (${feishu?.recentImports.length ?? 0})` : `Recent Feishu Imports (${feishu?.recentImports.length ?? 0})`}
              </div>
              {!feishu?.recentImports.length ? (
                <p className="muted-copy">{locale === "zh" ? "开启监听后，发给机器人的 BP 会实时出现在这里。" : "Incoming Feishu pitch decks will appear here."}</p>
              ) : (
                <div className="ev-list">
                  {feishu.recentImports.map((log, idx) => (
                    <div key={`${log.at}-${idx}`} className="mat-row">
                      <div>
                        <strong>{log.companyName}</strong>
                        <div className="company-sub">{log.filename} · {log.detail ?? log.status}</div>
                      </div>
                      {log.dealId ? (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            await onImportedDeal(log.dealId);
                            onClose();
                          }}
                        >
                          <CheckCircle2 size={13} />
                          {locale === "zh" ? "打开简报" : "Open Brief"}
                        </button>
                      ) : (
                        <span className="pill pill-reject">{log.status}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
