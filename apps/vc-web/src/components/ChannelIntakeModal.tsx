import { webTrial } from "../case-mode";
import { ArrowRight, Check, CheckCircle2, Copy, FileText, Inbox, Loader2, Play, Radio, RefreshCw, Send, Square, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { getActor } from "../actor";
import { vcApi, type FeishuIntakeStatus, type ScreeningDigestDto, type WeChatFileItem } from "../api";
import type { Locale } from "../i18n";
import { confirmPdfVisionIfNeeded } from "../privacy";

interface ChannelIntakeModalProps {
  onReview:(files:File[])=>void;
  locale: Locale;
  onClose: () => void;
  onImportedDeal: (dealId: string) => Promise<void>;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChannelIntakeModal({ locale, onClose, onImportedDeal, onReview }: ChannelIntakeModalProps) {
  const [tab, setTab] = useState<"wechat" | "feishu">("wechat");
  const zh = locale === "zh";
  const [source, setSource] = useState<Awaited<ReturnType<typeof vcApi.wechatFiles>> | null>(null);
  const wxFiles = source?.items ?? [];
  const customRoots = source?.customRoots ?? [];
  const [webhookInput, setWebhookInput] = useState("");
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [pushingFeishu, setPushingFeishu] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [folderError, setFolderError] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  const scanId = useRef(0);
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
    const id = ++scanId.current;
    try {
      const result = await vcApi.wechatFiles(100);
      if (id === scanId.current) { setSource(result); setScanFailed(false); }
    } catch {
      if (id === scanId.current) { setSource(null); setScanFailed(true); }
    }
  }, []);

  const saveFolder = async (folders: string[]) => {
    setSaving(true);
    setFolderError(false);
    try {
      await vcApi.setWeChatRoots(folders);
      scanId.current++;
      setSource(null);
      setDraft("");
      setWxFilter("");
      setEditing(false);
      await load();
    } catch { setFolderError(true); }
    finally { setSaving(false); }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (webTrial || tab !== "wechat" || saving) return;
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden && !saving && !importingPath && !quickBusy) void load();
    }, 15000);
    return () => { window.clearInterval(timer); scanId.current++; };
  }, [tab, load, saving, importingPath, quickBusy]);

  useEffect(() => {
    if (webTrial) return;
    let active = true;
    const refresh = () => void vcApi.feishuStatus().then(v => { if (active) setFeishu(v); })
      .catch(() => { if (active) setFeishu(null); });
    if (!busy && !webhookBusy) refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden && !busy && !webhookBusy && (tab === "feishu" || feishu?.running)) refresh();
    }, feishu?.running ? 2500 : 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [tab, busy, webhookBusy, feishu?.running]);

  const importWx = async (item: WeChatFileItem) => {
    try{
      if(!webTrial&&(await vcApi.runtimeConfig()).hasApiKey){
        const f=await vcApi.inboxReviewFile(item.fullPath)
        onReview([new File([Uint8Array.from(atob(f.data),ch=>ch.charCodeAt(0))],f.name)])
        return
      }
    }catch{setMsg(zh?"无法读取附件，请重新选择。":"Unable to read attachment. Choose again.");return}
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
            ? `已从本地导入「${res.companyName}」。`
            : `Imported "${res.companyName}" from disk.`
        );
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingPath(null);
    }
  };

  const quickTriage = async (file: File) => {
    if (file.size === 0 || file.size > 80 * 1024 * 1024) {
      setMsg(zh ? "请选择非空且不超过 80 MB 的文件。" : "Choose a non-empty file up to 80 MB.");
      return;
    }
    try{
      if(!webTrial&&(await vcApi.runtimeConfig()).hasApiKey){onReview([file]);return}
    }catch{setMsg(zh?"无法确认模型设置。":"Check model settings.");return}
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

  const questions = (digest?.topQuestions ?? []).map(q=>{
    if(zh || !/[\u3400-\u9fff]/.test(q))return q;
    const match=q.match(/^核实 (.+)（(.+)）的不同口径/);
    if(match)return "Reconcile the "+match[1]+" figures for "+match[2]+".";
    if(/销售漏斗/.test(q))return "Share the sales funnel and conversion rates by stage.";
    if(/获客渠道/.test(q))return "Break down new customers and acquisition costs by channel.";
    if(/竞品/.test(q))return "Which competing products or alternatives do customers use?";
    if(/续约|续费|留存/.test(q))return "Share retention and renewal data by cohort.";
    if(/毛利/.test(q))return "How was gross margin calculated?";
    if(/回款/.test(q))return "Which payments can be matched to the contracts?";
    return "";
  }).filter(Boolean);
  const copyDigest = async () => {
    if (!digest) return;
    const text=zh ? digest.markdown.split("\n").filter(line=>!webTrial||!line.includes("/?deal=")).join("\n") :
      [digest.companyName,digest.verdictLabelEn,"Open discrepancies: "+digest.conflictsCount,...questions.map(q=>"• "+q)].join("\n");
    await navigator.clipboard.writeText(text);
    setCopiedDigest(true);
    window.setTimeout(() => setCopiedDigest(false), 1800);
  };

  const saveWebhook = async (url: string | null) => {
    setWebhookBusy(true);
    setMsg(null);
    try {
      const next = await vcApi.setFeishuWebhook(url);
      setFeishu(next);
      setWebhookInput("");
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
    if (!digest || !window.confirm(zh
      ? "将公司名称、核对结果和待核实问题发送到已配置的飞书群。请确认群成员有权查看。"
      : "Send this company’s review and open questions to the configured Feishu group? Confirm that recipients may view it.")) return;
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
            <h2>{locale === "zh" ? "材料收件箱" : "Document inbox"}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {!webTrial && <nav className="ws-tabs" style={{ margin: "12px 0" }}>
          <button type="button" className={`ws-tab ${tab === "wechat" ? "is-active" : ""}`} onClick={() => setTab("wechat")}>
            {locale === "zh" ? `本地文件 (${wxFiles.length})` : `Local files (${wxFiles.length})`}
          </button>
          <button type="button" className={`ws-tab ${tab === "feishu" ? "is-active" : ""}`} onClick={() => setTab("feishu")}>
            {locale === "zh" ? "飞书收发" : "Feishu"}
            {feishu?.running ? (
              <span className="pill pill-proceed" style={{ marginLeft: 8, fontSize: 11 }}>
                {feishu.ready ? (locale === "zh" ? "监听中" : "Live") : (locale === "zh" ? "启动中…" : "Starting…")}
              </span>
            ) : null}
          </button>
        </nav>}

        {msg ? <div className="status-toast" role="status" aria-live="polite" style={{ marginTop: 0, marginBottom: 12 }}>{msg}</div> : null}

        {tab === "wechat" && !digest && <>
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if(!webTrial&&e.dataTransfer.files.length>1){e.stopPropagation();onReview(Array.from(e.dataTransfer.files));return}
            if (e.dataTransfer.files.length > 1) {
              setMsg(zh ? "速报每次处理一份文件。请单独拖入，或在项目库批量导入同一项目的材料。" : "Quick review accepts one file. Drop one or import a batch for one deal from the dashboard.");
              return;
            }
            const f = e.dataTransfer.files?.[0];
            if (f && !quickBusy && !importingPath) void quickTriage(f);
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
            <strong>{locale === "zh" ? "拖入 BP 或财报，或选择文件" : "Drop one pitch deck or financial report here"}</strong>
            <div className="company-sub" style={{ fontSize: 11.5 }}>
              {locale === "zh" ? "支持 PDF、PPTX、DOCX、XLSX、CSV、MD、TXT，单个文件不超过 80 MB。" : "PDF, PPTX, DOCX, XLSX, CSV, MD or TXT. Up to 80 MB per file."}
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
            ref={dropInputRef} multiple={!webTrial}
            type="file"
            accept=".pdf,.pptx,.docx,.xlsx,.csv,.md,.txt"
            hidden
            onChange={(e) => {
              if(!webTrial&&e.target.files&&e.target.files.length>1){onReview(Array.from(e.target.files));return}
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
                  {digest.coverage == null ? (zh ? "未运行早期项目评分" : "No early-stage rating") : zh ? `覆盖率 ${digest.coverage}%` : `Coverage ${digest.coverage}%`}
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
              {questions.length ? (
                <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, display: "grid", gap: 3 }}>
                  {questions.map((q) => <li key={q}>{q}</li>)}
                </ol>
              ) : (
                <div className="company-sub" style={{ fontSize: 12 }}>
                  {locale === "zh" ? "暂未提取到待核实问题，请复核原件。" : "Review the original materials for open questions."}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {webTrial ? <p className="company-sub">{zh?"微信和飞书附件请先下载，再选择文件。仅使用公开或脱敏材料。":"For WeChat or Feishu, download the attachment and select it here. Use public or redacted files only."}</p> : tab === "wechat" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, overflow: "hidden", flex: 1 }}>
            <section style={{ border: "1px solid var(--border-rule)", borderRadius: 8, padding: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13, flex: "1 1 185px" }}>
                  {customRoots.length > 0
                    ? (zh ? "自定义收件文件夹" : "Custom inbox folder")
                    : (zh ? "微信附件 · 自动识别" : "WeChat · Auto-detect")}
                </strong>
                {customRoots.length > 0 && (
                  <button type="button" className="btn-secondary" disabled={saving || !!importingPath} onClick={() => void saveFolder([])}>
                    {zh ? "恢复自动识别" : "Use WeChat folders"}
                  </button>
                )}
                <button type="button" className="btn-secondary" aria-expanded={editing} disabled={saving || !!importingPath}
                  onClick={() => { setDraft(""); setEditing(!editing); setFolderError(false); }}>
                  {editing ? (zh ? "取消" : "Cancel") : customRoots.length > 0 ? (zh ? "添加文件夹" : "Add folder") : (zh ? "自定义文件夹" : "Choose folder")}
                </button>
              </div>
              {customRoots.map(folder => (
                <div key={folder} style={{ display:"flex", alignItems:"center", gap: 8, fontSize: 12, marginTop: 6 }}>
                  <span style={{ flex:1, minWidth:0, overflowWrap:"anywhere" }}>{folder}</span>
                  {source?.unavailable && !source.roots.includes(folder) && <span>{zh ? "无法读取" : "Unavailable"}</span>}
                  <button type="button" className="icon-btn" aria-label={(zh ? "移除目录 " : "Remove folder ") + folder}
                    disabled={saving || !!importingPath} onClick={() => void saveFolder(customRoots.filter(r => r !== folder))}><X size={14}/></button>
                </div>
              ))}
              {!customRoots.length && !!source?.roots.length && <details style={{ fontSize:12, marginTop:6 }}>
                <summary>{zh ? "查看已识别目录" : "Show detected folders"} ({source.roots.length})</summary>
                {source.roots.map(r => <div key={r} style={{overflowWrap:"anywhere"}}>{r}</div>)}
              </details>}
              {editing && (
                <form style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}
                  onSubmit={e => { e.preventDefault(); if (!saving && draft.trim()) void saveFolder([...customRoots, draft.trim()]); }}>
                  <input aria-label={zh ? "文件夹绝对路径" : "Absolute folder path"} autoFocus autoComplete="off"
                    style={{ flex: "1 1 245px", minWidth: 0, padding: "7px 10px", border: "1px solid var(--border-rule)", borderRadius: 6 }}
                    value={draft} onChange={e => { setDraft(e.target.value); setFolderError(false); }}
                    placeholder={zh ? "粘贴路径，如 D:\\待看项目 或 ~/Documents/BP" : "Paste a path, e.g. D:\\Deals or ~/Documents/BP"} />
                  <button type="submit" className="btn-primary" disabled={!draft.trim() || saving || !!importingPath}>
                    {zh ? "保存并刷新" : "Save and refresh"}
                  </button>
                </form>
              )}
              {folderError && <div role="alert" className="banner-error" style={{ marginTop: 8 }}>
                {zh ? "保存失败。请填写可读取的本地资料文件夹完整路径，避开磁盘根目录、用户主目录及应用数据目录。" : "Could not save. Choose a readable local folder outside the app data directory. Avoid drive roots and your home directory."}
              </div>}
              <div className="company-sub" style={{ marginTop: 7, whiteSpace: "normal", lineHeight: 1.6 }}>
                {editing
                  ? (zh ? "仅列出所选文件夹及其子目录，路径保存在本机。移除最后一个目录会恢复微信自动识别。" : "Only selected folders are listed. Removing the last one restores automatic WeChat detection.")
                  : (zh ? "打开本页时每 15 秒刷新，只列出本机文件。点击「导入并核对」才会读取内容。" : "Refreshes every 15 seconds while this tab is visible. Select a file to import its contents.")}
              </div>
              {source?.truncated && <div className="company-sub">{zh ? "当前仅显示部分文件。可指定更小的目录，或直接拖入文件。" : "Partial listing. Choose a smaller folder or drop the file above."}</div>}
            </section>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                value={wxFilter}
                onChange={(e) => setWxFilter(e.target.value)}
                placeholder={locale === "zh" ? "搜索当前列表…" : "Filter this list…"}
                style={{ flex: 1, minWidth: 0, padding: "7px 10px", border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
              />
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => void load()}>
                <RefreshCw size={13} />
                {locale === "zh" ? "刷新" : "Refresh"}
              </button>
            </div>

            <div className="ev-list" style={{ flex: 1 }}>
              {filteredWx.length === 0 ? (
                <div className="empty-state" style={{ padding: 28 }}>
                  <p role="status">{scanFailed ? (zh ? "读取失败，请刷新重试。" : "Unable to read files. Try refreshing.")
                    : !source ? (zh ? "正在查找本地附件…" : "Looking for local files…")
                    : source.unavailable ? (zh ? "文件夹不可用。请检查磁盘和访问权限，或更换文件夹。" : "Folder unavailable. Check permissions or change the folder.")
                    : wxFilter.trim() ? (zh ? "列表中没有匹配文件。" : "No matching files in this list.")
                    : !source.roots.length ? (zh ? "未找到微信附件目录。请先下载文件，或指定本地文件夹。" : "No WeChat folders found. Download attachments or choose a local folder.")
                    : (zh ? "该目录暂无支持的文件。也可以直接拖入材料。" : "No supported files here. You can also drop a document above.")}</p>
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
                          {item.folder} · {item.ext.toUpperCase()} · {fmtSize(item.sizeBytes)} · {new Date(item.receivedAt).toLocaleString()}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ flexShrink: 0 }}
                      disabled={importingPath !== null || quickBusy || saving}
                      onClick={() => void importWx(item)}
                    >
                      {importingPath === item.fullPath ? <Loader2 size={13} className="spin" /> : null}
                      {importingPath === item.fullPath
                        ? (locale === "zh" ? "导入中…" : "Importing…")
                        : (locale === "zh" ? "导入并核对" : "Import & review")}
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
                  <strong>{locale === "zh" ? "推送速报到飞书群 · Webhook" : "Send to a Feishu group · Webhook"}</strong>
                </div>
                {feishu?.webhookConfigured ? (
                  <span className="pill pill-proceed" style={{ fontSize: 11 }}>{locale === "zh" ? "已配置" : "Configured"}</span>
                ) : null}
              </div>
              <p className="muted-copy" style={{ marginBottom: 8 }}>
                {locale === "zh"
                  ? "粘贴群自定义机器人的 Webhook。无需 CLI，仅用于手动发送速报，不能接收附件。链接以明文保存在本机，请勿分享数据目录。"
                  : "Send summaries manually without the CLI. Webhooks cannot receive files. The URL is stored in plain text on this computer. Keep the data folder private."}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input
                  type="password" autoComplete="off" aria-label={zh ? "群机器人 Webhook" : "Group webhook"}
                  value={webhookInput}
                  onChange={(e) => setWebhookInput(e.target.value)}
                  placeholder={feishu?.webhookMasked ?? "https://open.feishu.cn/open-apis/bot/v2/hook/..."}
                  style={{ flex: 1, minWidth: 0, padding: "7px 10px", fontSize: 12.5, border: "1px solid var(--border-rule)", borderRadius: "var(--radius-sm)" }}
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
                  disabled={busy || !feishu || (!feishu.running && !feishu.cliAvailable)}
                  onClick={() => void toggleFeishu()}
                >
                  {feishu?.running ? <Square size={13} /> : <Play size={13} />}
                  {feishu?.running
                    ? (locale === "zh" ? "停止监听" : "Stop listener")
                    : (locale === "zh" ? "开启飞书监听" : "Start listener")}
                </button>
              </div>
              <p className="muted-copy" role="status">
                {feishu?.cliAvailable === false
                  ? (zh ? "未检测到 lark-cli。请安装并配置飞书应用机器人、消息事件订阅和文件权限，再重启 ProofDeck。也可以下载附件后从「本地文件」导入。"
                    : "lark-cli not detected. Install it, configure the bot, message events and file permissions, then restart ProofDeck. Or download attachments and import them under Local files.")
                  : (zh ? "实时监听需要本机安装 lark-cli，并为飞书机器人授权消息事件、文件读取和回复权限。" : "Live intake requires lark-cli and a bot authorized for message events, file downloads and replies.")}
              </p>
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
