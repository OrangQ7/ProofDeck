import { Ban, CheckCircle2, FileText, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { vcApi, type EvidenceItem } from "../api";
import type { Locale } from "../i18n";
import { OriginalPage } from "./OriginalPage";
import { decodeEntities, evidenceLabel } from "../text";

interface EvidenceDrawerProps {
  locale: Locale;
  item: EvidenceItem | null;
  onClose: () => void;
  onUpdated: (revised?: EvidenceItem) => Promise<void>;
}

export function EvidenceDrawer({ locale, item, onClose, onUpdated }: EvidenceDrawerProps) {
  const zh = locale === "zh";
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [confirmDisable, setConfirmDisable] = useState(false);

  const dialog = useRef<HTMLDialogElement>(null);
  // This component is keyed by evidence id. Capture the trigger before its
  // analysis panel is hidden during the same commit that opens the drawer.
  const [trigger] = useState(() => typeof document === "undefined" ? null : document.activeElement);
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    panel.showModal();
    return () => {
      panel.close();
      // The original button may become visible only after React commits.
      queueMicrotask(() => {
        if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) {
          trigger.focus({preventScroll: true});
        }
      });
    };
  }, [trigger, item?.id]);

  if (!item) return null;

  const markVerified = async () => {
    setFailed(false);
    setBusy(true);
    try {
      const revised = await vcApi.reviseEvidence(item.id, {
        evidenceType: "verified_fact",
        reason: note.trim() || "Verified by analyst in web workspace",
      });
      await onUpdated(revised);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const disableItem = async () => {
    setFailed(false);
    setBusy(true);
    try {
      await vcApi.disableEvidence(item.id, note.trim() || "Disabled by analyst in web workspace");
      await onUpdated();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const pdf = item.locationType === "page" && item.storageAllowed !== false && !!item.storageFileId &&
    (item.mimeType === "application/pdf" || /\.pdf$/i.test(item.materialTitle));
  const location = zh ? ({ page: "页", paragraph: "段", timestamp: "时间", cell: "单元格" } as Record<string, string>)[item.locationType] : "";
  return (
    <dialog ref={dialog} className="drawer-backdrop" aria-modal="true"
      aria-label={zh ? "证据原文" : "Source evidence"}
      onClick={onClose}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onKeyDown={e => {
        // Keep the underlying workspace's Escape and shortcuts out of this modal.
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
        if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
        const controls = e.currentTarget.querySelectorAll<HTMLElement>(
          "button:enabled, input:enabled:not([type=hidden]), a[href], [tabindex='0']"
        );
        const first = controls[0], last = controls[controls.length - 1];
        if (first && last && document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }}>
      <aside style={pdf ? { width: "min(94vw, 820px)", maxWidth: "100vw" } : undefined} className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <header className="drawer-head">
          <div>
            <div className="drawer-meta">
              <FileText size={14} />
              <span>{item.materialTitle} · v{item.sourceVersion}</span>
            </div>
            <h3>
              {location && ["page", "paragraph"].includes(item.locationType) ? `第 ${item.locationValue} ${location}` : `${location || item.locationType} · ${item.locationValue}`}
            </h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={zh ? "关闭" : "Close"}>
            <X size={18} />
          </button>
        </header>

        <div className="drawer-body">
          <div className="drawer-badges">
            <span className={`pill ${item.disabledAt ? "pill-neutral" : item.evidenceType === "verified_fact" && !item.publicLead ? "pill-proceed" : "pill-neutral"}`}>
              {evidenceLabel(item, zh)}
            </span>
            {item.quotedText.startsWith("[AI 视觉转写") ? (
              <span className="pill pill-watch">
                {locale === "zh" ? "AI 视觉转写 · 请核对原页" : "AI Vision OCR · Verify Page"}
              </span>
            ) : null}

          </div>

          {pdf && <OriginalPage item={item} zh={zh} />}
          <blockquote className="evidence-quote">{decodeEntities(item.quotedText)}</blockquote>

          <div className="drawer-hash">
            <span>{zh ? "证据指纹" : "Evidence hash"} · SHA-256</span>
            <code>{item.contentHash.slice(0, 24)}…</code>
          </div>

          {failed && <p role="alert">{zh ? "更新失败，请刷新后核对证据状态。" : "Update failed. Refresh to check this evidence."}</p>}
          <div className="drawer-actions-box">
            <label className="drawer-label">
              {locale === "zh" ? "核实 / 修改备注（选填）" : "Verification / edit note (optional)"}
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={locale === "zh" ? "例如：已核对银行流水与合同原件" : "e.g. Verified against bank statement"}
              />
            </label>
            <div className="drawer-btn-row">
              <button
                type="button"
                className="btn-primary"
                disabled={busy || item.evidenceType === "verified_fact" || Boolean(item.disabledAt)}
                onClick={() => void markVerified()}
              >
                <CheckCircle2 size={14} />
                {locale === "zh" ? "标记为已核实" : "Mark verified"}
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={busy || Boolean(item.disabledAt)}
                onClick={() => {
                  if (!confirmDisable) { setConfirmDisable(true); return; }
                  void disableItem();
                }}
              >
                <Ban size={14} />
                {confirmDisable
                  ? (locale === "zh" ? "再次点击确认禁用" : "Click again to disable")
                  : (locale === "zh" ? "禁用此条" : "Disable")}
              </button>
            </div>
          </div>
        </div>
      </aside>
    </dialog>
  );
}
