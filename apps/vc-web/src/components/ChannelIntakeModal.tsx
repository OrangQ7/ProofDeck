import { ArrowRight, Check, CheckCircle2, Copy, FileText, FolderPlus, Inbox, Loader2, Play, Radio, RefreshCw, Send, Square, Upload, X } from "lucide-react";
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
  const [wxRoots, setWxRoots] = useState<string[]>([]);
  const [customRoots, setCustomRoots] = useState<string[]>([]);
  const [newRootInput, setNewRootInput] = useState("");
  const [rootBusy, setRootBusy] = useState(false);
  const [wxFilter, setWxFilter] = useState("");
  const [importingPath, setImportingPath] = useState<string | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);
  const [digest, setDigest] = useState<ScreeningDigestDto | null>(null);
  const [copiedDigest, setCopiedDigest] = useState(false);
  const [pushingFeishu, setPushingFeishu] = useState(false);
  const [feishu, setFeishu] = useState<FeishuIntakeStatus | null>(null);
  const [webhookInput, setWebhookInput] = useState("");
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const dropInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [wxRes, fsRes] = await Promise.all([
      vcApi.wechatFiles(40).catch(() => ({ roots: [] as string[], customRoots: [] as string[], items: [] as WeChatFileItem[] })),
      vcApi.feishuStatus().catch(() => null),
    ]);
    setWxFiles(wxRes.items);
    setWxRoots(wxRes.roots ?? []);
    setCustomRoots(wxRes.customRoots ?? []);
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

  const addCustomRoot = async () => {
    const trimmed = newRootInput.trim();
    if (!trimmed) return;
    setRootBusy(true);
    setMsg(null);
    try {
      await vcApi.setWeChatRoots([...customRoots, trimmed]);
      setNewRootInput("");
      await load();
      setMsg(locale === "zh" ? "已添加本地扫描目录并刷新文件列表。" : "Added local folder and refreshed.");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRootBusy(false);
    }
  };

  const removeCustomRoot = async (target: string) => {
    setRootBusy(true);
    setMsg(null);
    try {
      await vcApi.setWeChatRoots(customRoots.filter((r) => r !== target));
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRootBusy(false);
    }
  };

  const saveWebhook = async (url: string | null) => {
    setWebhookBusy(true);
    setMsg(null);
    try {
      const next = await vcApi.setFeishuWebhook(url);
      setFeishu(next);
      if (url) setWebhookInput("");
      setMsg(
        url
          ? (locale === "zh" ? "已保存飞书群机器人 Webhook，无需安装 CLI 即可一键推送速报。" : "Feishu group webhook saved (no CLI required).")
          : (locale === "zh" ? "已清除飞书群机器人 Webhook。" : "Feishu webhook cleared.")
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setWebhookBusy(false);
    }
  };

  const pushDigest = async () => {
    if (!digest) return;
    setPushingFeishu(true);
    setMsg(null);
    try {
      await vcApi.pushDigestToFeishu(digest.dealId);
      setMsg(locale === "zh" ? `已将「${digest.companyName}」初筛速报推送至飞书群。` : `Pushed "${digest.companyName}" digest to Feishu.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPushingFeishu(false);
    }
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
              <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                {feishu?.webhookConfigured ? (
                  <button type="button" className="btn-secondary" style={{ fontSize: 12 }} disabled={pushingFeishu} onClick={() => void pushDigest()}>
                    {pushingFeishu ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
                    {locale === "zh" ? "推送到飞书群" : "Push to Feishu"}
                  </button>
                ) : null}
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

            <details style={{ fontSize: 12, color: "var(--ink-secondary)", background: "var(--bg-subtle)", borderRadius: 6, padding: "8px 10px", border: "1px solid var(--border-rule)" }}>
              <summary style={{ cursor: "pointer", fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span>
                  {locale === "zh"
                    ? `扫描目录设置（免装 wx-cli · 已自动识别 ${wxRoots.length} 个目录）`
                    : `Local watch folders (no wx-cli required · ${wxRoots.length} active)`}
                </span>
              </summary>
              <div style={{ marginTop: 8, display: "grid", gap: 8 }}>
                <div className="company-sub" style={{ fontSize: 11.5 }}>
                  {locale === "zh"
                    ? "默认自动扫描 Windows 微信 3.x / 4.x 与 macOS 微信文件目录。如果把微信改存到了 D 盘，或想监控本地 BP 文件夹，直接粘贴路径添加："
                    : "Auto-scans Windows WeChat 3.x/4.x and macOS WeChat folders. Add any custom local directory below:"}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={newRootInput}
                    onChange={(e) => setNewRootInput(e.target.value)}
                    placeholder={locale === "zh" ? "例如 D:\\WeChat Files\\wxid_xxx\\FileStorage\\File 或 D:\\BP收件箱" : "e.g. D:\\BP-Inbox or ~/Downloads/Decks"}
                    style={{ flex: 1, padding: "6px 9px", fontSize: 12, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
                  />
                  <button type="button" className="btn-secondary" disabled={rootBusy || !newRootInput.trim()} onClick={() => void addCustomRoot()}>
                    <FolderPlus size={13} />
                    {locale === "zh" ? "添加目录" : "Add folder"}
                  </button>
                </div>
                {customRoots.length > 0 ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {customRoots.map((r) => (
                      <span key={r} className="pill pill-neutral" style={{ fontSize: 11, gap: 4 }}>
                        {r}
                        <button type="button" onClick={() => void removeCustomRoot(r)} aria-label="Remove" style={{ border: 0, background: "transparent", cursor: "pointer", padding: 0, lineHeight: 1 }}>×</button>
                      </span>
                    ))}
                  </div>
                ) : null}
                {wxRoots.length > 0 ? (
                  <div className="company-sub" style={{ fontSize: 11, wordBreak: "break-all" }}>
                    {locale === "zh" ? "当前生效目录：" : "Active roots: "}{wxRoots.join(" · ")}
                  </div>
                ) : null}
              </div>
            </details>

            <div className="ev-list" style={{ flex: 1 }}>
              {filteredWx.length === 0 ? (
                <div className="empty-state" style={{ padding: 28 }}>
                  <p>{locale === "zh" ? "未在当前目录扫描到 PDF / PPTX / Excel 文件。可直接拖入上方区域，或在「扫描目录设置」添加你的微信/本地 BP 文件夹。" : "No matching files found. Drop a file above or add your WeChat / local BP folder in folder settings."}</p>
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
            {/* Zero-CLI Feishu Group Custom Bot Webhook */}
            <div className="panel" style={{ background: "var(--bg-subtle)" }}>
              <div className="panel-head" style={{ marginBottom: 6 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Send size={15} color={feishu?.webhookConfigured ? "#1F7A5A" : "#2B4C9B"} />
                  <strong>{locale === "zh" ? "飞书群机器人 Webhook（免装 CLI · 推荐新人使用）" : "Feishu Group Bot Webhook (No CLI Required)"}</strong>
                </div>
                {feishu?.webhookConfigured ? (
                  <span className="pill pill-proceed" style={{ fontSize: 11 }}>{locale === "zh" ? "已配置" : "Configured"}</span>
                ) : null}
              </div>
              <p className="muted-copy" style={{ marginBottom: 8 }}>
                {locale === "zh"
                  ? "在飞书群添加「自定义机器人」并复制 Webhook 链接贴到此处。以后在收件箱速筛完 BP，可一键把初筛速报推送到合伙人群，无需安装任何命令行工具。"
                  : "Paste a Feishu/Lark custom group bot webhook URL to push screening digests in one click with zero CLI setup."}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input
                  value={webhookInput}
                  onChange={(e) => setWebhookInput(e.target.value)}
                  placeholder={feishu?.webhookMasked ?? "https://open.feishu.cn/open-apis/bot/v2/hook/..."}
                  style={{ flex: 1, minWidth: 260, padding: "7px 10px", fontSize: 12.5, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
                />
                <button type="button" className="btn-primary" disabled={webhookBusy || !webhookInput.trim()} onClick={() => void saveWebhook(webhookInput)}>
                  {locale === "zh" ? "保存 Webhook" : "Save webhook"}
                </button>
                {feishu?.webhookConfigured ? (
                  <button type="button" className="btn-secondary" disabled={webhookBusy} onClick={() => void saveWebhook(null)}>
                    {locale === "zh" ? "清除" : "Clear"}
                  </button>
                ) : null}
              </div>
            </div>

            {/* Optional Advanced Mode: lark-cli real-time listener */}
            <div className="panel" style={{ background: "var(--bg-subtle)" }}>
              <div className="panel-head" style={{ marginBottom: 8 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Radio size={15} color={feishu?.running ? "#1F7A5A" : "#5F687B"} />
                  <strong>
                    {feishu?.running
                      ? feishu.ready
                        ? (locale === "zh" ? "飞书机器人正在实时监听" : "Feishu Bot Listening (Ready)")
                        : (locale === "zh" ? "正在连接飞书事件总线…" : "Connecting to Feishu event bus…")
                      : (locale === "zh" ? "飞书自动收件监听（高级模式 · 需本机 lark-cli）" : "Feishu Live Auto-Intake (Advanced · requires lark-cli)")}
                  </strong>
                  {feishu && feishu.cliAvailable === false ? (
                    <span className="pill pill-neutral" style={{ fontSize: 11 }}>{locale === "zh" ? "本机未安装 lark-cli" : "lark-cli not installed"}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className={feishu?.running ? "btn-danger" : "btn-primary"}
                  disabled={busy || (!feishu?.running && feishu?.cliAvailable === false)}
                  title={!feishu?.running && feishu?.cliAvailable === false ? (locale === "zh" ? "请先在本机安装并登录 lark-cli，或使用上方免 CLI 的 Webhook 模式" : "Install & sign in to lark-cli first, or use the Webhook mode above") : undefined}
                  onClick={() => void toggleFeishu()}
                >
                  {feishu?.running ? <Square size={13} /> : <Play size={13} />}
                  {feishu?.running
                    ? (locale === "zh" ? "停止监听" : "Stop listener")
                    : (locale === "zh" ? "开启飞书监听" : "Start listener")}
                </button>
              </div>
              <p className="muted-copy">
                {feishu?.cliAvailable === false
                  ? (locale === "zh"
                    ? "当前电脑未检测到 lark-cli（不影响核心功能）。如需让飞书机器人自动接收群里发来的 BP，可先在本机安装配置 lark-cli 并完成授权；日常试用直接用「拖入 BP + 上方 Webhook 推送」即可。"
                    : "lark-cli is not installed on this machine (optional). Core features and Feishu Webhook push work without it.")
                  : (locale === "zh"
                    ? "将 BP 发给已配置的飞书机器人。接收后自动导入项目，并在原会话尝试回复材料速报。请先确认群成员有权查看。"
                    : "The configured bot imports decks and attempts to reply with a summary. Verify recipients before sending.")}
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
