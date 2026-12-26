import { publicSite } from "../sample";
import { Ban, CheckCircle2, FileText, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { vcApi, type EvidenceItem } from "../api";
import type { Locale } from "../i18n";
import { decodeEntities, isPublicFilingTitle } from "../text";
import "../styles/evidence-drawer.css";

interface EvidenceDrawerProps {
  locale: Locale;
  item: EvidenceItem | null;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

const TYPE_LABELS: Record<EvidenceItem["evidenceType"], { zh: string; en: string }> = {
  founder_claim: { zh: "创始人自述", en: "Founder claim" },
  verified_fact: { zh: "已核实事实", en: "Verified fact" },
  external_evidence: { zh: "外部证据", en: "External evidence" },
  analyst_note: { zh: "分析师笔记", en: "Analyst note" },
};

export function EvidenceDrawer(props: EvidenceDrawerProps) {
  if (!props.item) return null;
  return <EvidenceDialog key={props.item.id} {...props} item={props.item} />;
}

function EvidenceDialog({ locale, item, onClose, onUpdated }: EvidenceDrawerProps & { item: EvidenceItem }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [confirmDisable, setConfirmDisable] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    // Native modality makes the rest of the workspace inert and focuses Close.
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement !== opener) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Keep the browser's address bar out of the cycle, including during a save.
  const cycleFocus = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      "button:enabled, input:enabled, a[href], [tabindex='0']"
    )).filter(el => el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!first || !last) return;
    if (document.activeElement === (event.shiftKey ? first : last) || document.activeElement === event.currentTarget) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };

  const markVerified = async () => {
    setBusy(true);
    try {
      await vcApi.reviseEvidence(item.id, {
        evidenceType: "verified_fact",
        reason: note.trim() || "Verified by analyst in web workspace",
      });
      await onUpdated();
    } finally {
      setBusy(false);
    }
  };

  const disableItem = async () => {
    setBusy(true);
    try {
      await vcApi.disableEvidence(item.id, note.trim() || "Disabled by analyst in web workspace");
      await onUpdated();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialogRef} className="drawer-backdrop evidence-dialog" aria-modal="true"
      aria-label={locale === "zh" ? "证据原文" : "Source evidence"}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onKeyDown={cycleFocus}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="drawer-panel">
        <header className="drawer-head">
          <div>
            <div className="drawer-meta" title={item.materialTitle}>
              <FileText size={14} />
              <span>{item.materialTitle} · v{item.sourceVersion}</span>
            </div>
            <h3>
              {locale==="zh" ? (({paragraph:"段落",page:"页码",cell:"单元格",line:"行号",slide:"幻灯片",section:"章节",row:"数据行",url:"网址"} as Record<string,string>)[item.locationType.toLowerCase()] ?? item.locationType) : item.locationType.toUpperCase()} · <span className="evidence-location">{item.locationValue}</span>
            </h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={locale === "zh" ? "关闭" : "Close"}>
            <X size={18} />
          </button>
        </header>

        <div className="drawer-body">
          <div className="drawer-badges">
            <span className={`pill ${item.evidenceType === "verified_fact" || (item.evidenceType === "founder_claim" && isPublicFilingTitle(item.materialTitle)) ? "pill-proceed" : "pill-neutral"}`}>
              {item.publicLead
                ? (locale === "zh" ? "公开线索（未核实）" : "Public lead (unverified)")
                : item.evidenceType === "founder_claim" && isPublicFilingTitle(item.materialTitle)
                  ? (locale === "zh" ? "公开披露" : "Public filing")
                  : TYPE_LABELS[item.evidenceType][locale]}
            </span>
            {item.quotedText.startsWith("[AI 视觉转写") ? (
              <span className="pill pill-watch">
                {locale === "zh" ? "AI 视觉转写 · 请核对原页" : "AI Vision OCR · Verify Page"}
              </span>
            ) : null}
            {item.disabledAt ? (
              <span className="pill pill-reject">{locale === "zh" ? "已禁用" : "Disabled"}</span>
            ) : null}
          </div>

          <blockquote className="evidence-quote">{decodeEntities(item.quotedText)}</blockquote>

          <div className="drawer-hash">
            <span>SHA-256</span>
            <code>{item.contentHash.slice(0, 24)}…</code>
          </div>

          {publicSite ? <a className="btn-secondary" href={"/cases/" + encodeURIComponent(item.materialTitle) + "#page=" + Number(item.locationValue)}
            target="_blank" rel="noopener noreferrer">{locale === "zh" ? "查看 PDF 原页 ↗" : "Open PDF page ↗"}</a> :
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
          </div>}
        </div>
      </div>
    </dialog>
  );
}
