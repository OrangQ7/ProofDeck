import { AlertCircle, X } from "lucide-react";
import { useEffect, useState } from "react";

import { geoLabel } from "../text";
import { getActor } from "../actor";
import { vcApi, type ProfilePreview } from "../api";
import { t, type Locale } from "../i18n";
import { confirmPdfVisionIfNeeded } from "../privacy";
import { STAGE_LATER, STAGE_UNCONFIRMED, TEMPLATE_STAGES, hasTemplate, outsideEarlyTemplate } from "../stage-scope";

interface ImportModalProps {
  locale: Locale;
  file: File | null;
  preview: ProfilePreview | null;
  onClose: () => void;
  onCreated: (dealId: string) => Promise<void>;
}

export function ImportModal({ locale, file, preview, onClose, onCreated }: ImportModalProps) {
  const [name, setName] = useState(preview?.name ?? (file ? file.name.replace(/\.[^.]+$/, "").split(/[_\-—–|（(]/)[0].trim() : ""));
  const profileUnread = Boolean(file) && !preview;
  // No round named in the file means "阶段未确认", never a guessed Seed.
  const [stage, setStage] = useState(preview?.stage ?? STAGE_UNCONFIRMED);
  const [roundName, setRoundName] = useState(preview?.roundName ?? preview?.stage ?? "");
  const stageOptions = [STAGE_UNCONFIRMED, ...TEMPLATE_STAGES, ...(preview?.stage && !hasTemplate(preview.stage) ? [preview.stage] : []), STAGE_LATER];
  const [sector, setSector] = useState(preview?.sector ?? "");
  const [geography, setGeography] = useState(preview?.geography ?? "");
  const [checkSize, setCheckSize] = useState(
    preview?.defaultCheckSize != null ? String(preview.defaultCheckSize) : ""
  );
  const [currency, setCurrency] = useState("");
  useEffect(() => {
    let live = true;
    vcApi.fundSettings().then(s => { if (live) setCurrency(s.fund.baseCurrency); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const [autoScreen, setAutoScreen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    if (file && !(await confirmPdfVisionIfNeeded([file], locale))) return;
    setBusy(true);
    setError(null);
    try {
      // The preview found this company already: file the new round under it instead of failing on the duplicate name.
      const reuse = preview?.duplicate && preview.duplicate.name.trim().toLowerCase() === name.trim().toLowerCase() ? preview.duplicate.id : null;
      const created = await vcApi.createCompany({
        ...(reuse ? { existingCompanyId: reuse } : {}),
        name: name.trim(),
        stage: stage.trim() || STAGE_UNCONFIRMED,
        ...(roundName.trim() ? { roundName: roundName.trim() } : {}),
        ...(sector.trim() ? { sector: sector.trim() } : {}),
        ...(geography.trim() ? { geography: geography.trim() } : {}),
        ...(checkSize.trim() ? { requestedCheckSize: Number(checkSize) } : {}),
        actor: getActor(locale === "zh"),
      });
      if (file) {
        await vcApi.uploadMaterial(created.dealId, file);
        await vcApi.analyzeClaims(created.dealId);
        // Stages without a template, and hardware, are extract-and-check only: no scoring run.
        if (autoScreen && !outsideEarlyTemplate({ stage, sector, roundName })) {
          await vcApi.startScreening(created.dealId);
        }
      }
      await onCreated(created.dealId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{file ? t(locale, "modalTitle") : t(locale, "modalManualTitle")}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t(locale, "cancel")}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={(e) => void submit(e)}>
          {file ? (
            <div style={{ marginTop: 12, fontSize: 12.5, color: "var(--ink-secondary)" }}>
              {file.name}
              {preview?.roundSize
                ? ` · ${new Intl.NumberFormat("en-US").format(preview.roundSize.amount)} ${preview.roundSize.currency === "currency_unspecified" ? "" : preview.roundSize.currency}`
                : ""}
            </div>
          ) : null}

          {preview?.duplicate ? (
            <div className="banner-error" style={{ marginTop: 12 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <AlertCircle size={15} />
                {t(locale, "duplicateWarn")} ({preview.duplicate.name})
              </span>
            </div>
          ) : null}

          <div className="form-grid">
            <div className="form-field full">
              <label>{t(locale, "fieldCompany")}</label>
              <input value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
              {profileUnread ? (
                <small className="muted-copy" style={{ display: "block", marginTop: 4, fontSize: 12, color: "var(--watch-fg)" }}>
                  {locale === "zh" ? "没能从文件里自动识别公司信息，已按文件名预填，请核对后再创建。" : "Couldn't read company details from the file; the name is pre-filled from the file name. Please check."}
                </small>
              ) : null}
            </div>
            <div className="form-field">
              <label>{t(locale, "fieldStage")}</label>
              <select value={stage} onChange={(e) => { setStage(e.target.value); if (hasTemplate(e.target.value)) setRoundName(e.target.value); }}>
                {stageOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
              <small className="muted-copy" style={{ display: "block", marginTop: 4, fontSize: 12 }}>
                {locale === "zh"
                  ? "Pre-seed / Seed / Series A 会套早期评分模板；「阶段未确认」和 B 轮及以后只做数字抽取、原文核对和补件，不打分。"
                  : "Pre-seed / Seed / Series A use the early-stage scoring templates. Unconfirmed and Series B+ are extract-and-check only, with no scoring."}
              </small>
            </div>
            <div className="form-field">
              <label>{t(locale, "fieldRound")}</label>
              <input value={roundName} onChange={(e) => setRoundName(e.target.value)} />
            </div>
            <div className="form-field">
              <label>{t(locale, "fieldSector")}</label>
              <input value={sector} onChange={(e) => setSector(e.target.value)} placeholder={locale === "zh" ? "材料没写清就留空" : "Leave blank if the file doesn't say"} />
            </div>
            <div className="form-field">
              <label>{t(locale, "fieldGeo")}</label>
              <input value={geography === preview?.geography ? geoLabel(geography, locale === "zh") : geography}
                onChange={(e) => setGeography(e.target.value)} placeholder={locale === "zh" ? "中国 / 新加坡" : "China / Singapore"} />
            </div>
            <div className="form-field full">
              <label>{t(locale, "fieldCheckSize")} {currency}</label>
              <input
                type="number"
                min="0"
                step="any"
                value={checkSize}
                onChange={(e) => setCheckSize(e.target.value)}
                placeholder="2000000"
              />
              {checkSize && <small className="muted-copy">{currency} {Number(checkSize).toLocaleString("en-US", { maximumFractionDigits: 8 })}</small>}
            </div>
          </div>

          {file && !outsideEarlyTemplate({ stage, sector, roundName }) ? (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoScreen}
                onChange={(e) => setAutoScreen(e.target.checked)}
              />
              {t(locale, "autoRunLabel")}
            </label>
          ) : null}

          {error ? <div className="banner-error">{error}</div> : null}

          <div className="modal-foot">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
              {t(locale, "cancel")}
            </button>
            <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
              {busy ? t(locale, "creating") : file ? t(locale, "createAndUpload") : t(locale, "createOnly")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
