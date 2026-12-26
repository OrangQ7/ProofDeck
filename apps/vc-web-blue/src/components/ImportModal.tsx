import { AlertCircle, X } from "lucide-react";
import { useEffect, useState } from "react";

import { getActor } from "../actor";
import { confirmCurrentMode } from "../screening-mode";
import { vcApi, type ProfilePreview, type RuntimeConfigDto } from "../api";
import { t, type Locale } from "../i18n";
import { confirmPdfVisionIfNeeded } from "../privacy";
import { STAGE_LATER, STAGE_UNCONFIRMED, TEMPLATE_STAGES, hasTemplate, outsideEarlyTemplate } from "../stage-scope";

interface ImportModalProps {
  runtime: RuntimeConfigDto|null;
  onRuntime: (cfg:RuntimeConfigDto)=>void;
  locale: Locale;
  file: File | null;
  preview: ProfilePreview | null;
  onClose: () => void;
  onCreated: (dealId: string) => Promise<void>;
}

export function ImportModal({ locale, runtime, onRuntime, file, preview, onClose, onCreated }: ImportModalProps) {
  const [name, setName] = useState(preview?.name ?? (file ? file.name.replace(/\.[^.]+$/, "").split(/[_\-—–|（(]/)[0].trim() : ""));
  const profileUnread = Boolean(file) && !preview;
  // No round named in the file means "阶段未确认", never a guessed Seed.
  const [stage, setStage] = useState(preview?.stage ?? STAGE_UNCONFIRMED);
  const [roundName, setRoundName] = useState(preview?.roundName ?? preview?.stage ?? "");
  const stageOptions = [STAGE_UNCONFIRMED, ...TEMPLATE_STAGES, ...(preview?.stage && !hasTemplate(preview.stage) ? [preview.stage] : []), STAGE_LATER];
  const [sector, setSector] = useState(preview?.sector ?? "");
  const [geography, setGeography] = useState(preview?.geography ?? "");
  // A fund-wide default is not a proposed cheque for this particular deal.
  const [checkSize, setCheckSize] = useState("");
  const [autoScreen, setAutoScreen] = useState(runtime?.provider==="local");
  const [progress, setProgress] = useState<{id:string;step:"upload"|"analyze"|"screen"|"open"}|null>(null);
  const [started, setStarted] = useState(false);
  const zh=locale==="zh";
  const eligible = file && !outsideEarlyTemplate({stage,sector,roundName});
  const shouldScreen=eligible && autoScreen;
  const cloud=runtime?.provider!=="local";
  useEffect(()=>{ if (cloud) setAutoScreen(false); },[cloud]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) dismiss(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose, progress]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (file && (!progress || progress.step==="upload") && !(await confirmPdfVisionIfNeeded([file], locale))) return;
      if (shouldScreen && progress?.step!=="open") await confirmCurrentMode(runtime,onRuntime,locale);
      // The preview found this company already: file the new round under it instead of failing on the duplicate name.
      const reuse = preview?.duplicate && preview.duplicate.name.trim().toLowerCase() === name.trim().toLowerCase() ? preview.duplicate.id : null;
      const created = progress ? {dealId:progress.id} : await vcApi.createCompany({
        ...(reuse ? { existingCompanyId: reuse } : {}),
        name: name.trim(),
        stage: stage.trim() || STAGE_UNCONFIRMED,
        ...(roundName.trim() ? { roundName: roundName.trim() } : {}),
        ...(sector.trim() ? { sector: sector.trim() } : {}),
        ...(geography.trim() ? { geography: geography.trim() } : {}),
        ...(checkSize.trim() ? { requestedCheckSize: Number(checkSize) } : {}),
        actor: getActor(locale === "zh"),
      });
      const id=created.dealId;
      // Partial failures resume the current deal, rather than creating another round.
      if (file && progress?.step!=="open") {
        if (!progress || progress.step==="upload") {
          setProgress({id,step:"upload"});
          await vcApi.uploadMaterial(id,file);
        }
        if (progress?.step!=="screen") {
          setProgress({id,step:"analyze"});
          await vcApi.analyzeClaims(id);
        }
        if (shouldScreen) {
          setProgress({id,step:"screen"});
          await vcApi.startScreening(id);
          setStarted(true);
        }
      }
      setProgress({id,step:"open"});
      await onCreated(created.dealId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const dismiss=()=>{ if(!busy) { if (progress) { void onCreated(progress.id).then(onClose); } else onClose(); } };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={dismiss}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{file ? t(locale, "modalTitle") : t(locale, "modalManualTitle")}</h2>
          <button type="button" className="icon-btn" disabled={busy} onClick={dismiss} aria-label={t(locale, "cancel")}>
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

          <fieldset className="form-grid pd-import-fields" disabled={busy || !!progress}>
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
              <select value={stage} onChange={(e) => {
                const next = e.target.value;
                if (roundName === stage || !roundName.trim() || hasTemplate(next)) setRoundName(hasTemplate(next) ? next : "");
                setStage(next);
              }}>
                {stageOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
              <small className="muted-copy" style={{ display: "block", marginTop: 4, fontSize: 12 }}>
                {locale === "zh"
                  ? "仅早期软件项目使用评分模板。硬件、阶段未确认及 B 轮以后的项目只核对材料。"
                  : "Check only for hardware, unknown stage or Series B and later."}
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
              <input value={geography} onChange={(e) => setGeography(e.target.value)} placeholder="China / Singapore" />
            </div>
            <div className="form-field full">
              <label>{t(locale, "fieldCheckSize")}</label>
              <input
                type="number"
                min="0"
                step="any"
                value={checkSize}
                onChange={(e) => setCheckSize(e.target.value)}
                placeholder={locale === "zh" ? "未确定可留空" : "Leave blank if undecided"}
              />
            </div>
          </fieldset>

          {eligible && !started ? (
            <label className="checkbox-row">
              <input
                type="checkbox"
                disabled={busy || !runtime} checked={autoScreen}
                onChange={(e) => setAutoScreen(e.target.checked)}
              />
              {!runtime ? (zh?"正在确认初筛模式":"Checking screening mode") : cloud
                ? (zh?"上传后用 AI 初筛，相关材料会发往所选服务，可能产生费用":"Screen with AI after upload. Relevant content goes to the provider and charges may apply.")
                : (zh?"上传后自动离线核对，不调用 AI":"Run local checks after upload, without AI")}
            </label>
          ) : null}

          {error ? <div className="banner-error" role="alert">{progress && (zh?"项目已创建，可继续完成未成功的步骤。":"Deal created. Retry the unfinished step. ")}{error}</div> : null}

          <div className="modal-foot">
            <button type="button" className="btn-secondary" onClick={dismiss} disabled={busy}>
              {progress && !busy ? (zh?"打开已有项目":"Open deal") : t(locale,"cancel")}
            </button>
            <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
              {busy ? t(locale, "creating") : progress ? t(locale,"retry") : file ? t(locale, "createAndUpload") : t(locale, "createOnly")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
