import { canFileReviewedRound, roundLabels } from "../round-labels";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { geoLabel, stageLabel } from "../text";
import { getActor } from "../actor";
import { ApiRequestError, tickets, vcApi, type DashboardDeal, type ProfilePreview } from "../api";
import { t, type Locale } from "../i18n";
import { companyKey, importMaterials, type ImportResult } from "../material-import";
import { STAGE_LATER, STAGE_UNCONFIRMED, TEMPLATE_STAGES, outsideEarlyTemplate } from "../stage-scope";

interface ImportModalProps {
  locale: Locale;
  files: File[];
  revision?: string;
  deals: DashboardDeal[];
  preview: ProfilePreview | null;
  onClose: () => void;
  onCreated: (dealId: string, result?: ImportResult) => Promise<void>;
}

export function ImportModal({ locale, files, deals, preview, revision = preview?.reviewRevision, onClose, onCreated }: ImportModalProps) {
  const file = files[0];
  const zh = locale === "zh";
  const [name, setName] = useState(preview?.name ?? (file ? file.name.replace(/\.[^.]+$/, "").split(/[_\-—–|（(]/)[0].trim() : ""));
  const [target, setTarget] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [position, setPosition] = useState<number | null>(null);
  const key = companyKey(name);
  const matches = deals.filter(d => key && companyKey(d.companyName) === key);
  const captions = roundLabels(matches, zh);
  const duplicate = preview?.duplicate && companyKey(preview.duplicate.name) === key ? preview.duplicate : null;
  const companyId = matches[0]?.companyId ?? duplicate?.id;
  const canFile = (d: DashboardDeal) => !preview?.reviewRevision || canFileReviewedRound(d, preview.roundName);
  const existing = matches.find(d => d.id === target && canFile(d));
  const create = !companyId || target === "new";
  const canSubmit = name.trim() && (existing || create) && (files.length < 2 || confirmed);
  // No round named in the file means "阶段未确认", never a guessed Seed.
  const [stage, setStage] = useState(preview?.stage ?? STAGE_UNCONFIRMED);
  const [roundName, setRoundName] = useState(preview?.roundName ?? "");
  const stageOptions = Array.from(new Set([
    STAGE_UNCONFIRMED, ...TEMPLATE_STAGES, STAGE_LATER, ...Array.from("BCDEFGHIJKL", c => "Series " + c),
    "Pre-IPO", "已上市", ...(preview?.stage ? [preview.stage] : []),
  ]));
  const changeStage = (next: string) => {
    if (!roundName.trim() || roundName === stage || (stage === preview?.stage && roundName === preview?.roundName))
      setRoundName(next === STAGE_UNCONFIRMED ? "" : next);
    setStage(next);
  };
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
  const [autoScreen, setAutoScreen] = useState(!file || !tickets.has(file));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
      if (e.key !== "Tab") return;
      const fields = document.querySelectorAll<HTMLElement>(".import-panel :is(button, input, select):enabled");
      const first = fields[0], last = fields[fields.length - 1];
      if (first && last && (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (file && (revision || files.some(f => tickets.has(f)))) {
        const rt = await vcApi.runtimeConfig();
        const reviewed = !!preview?.reviewRevision && files.every(f => tickets.has(f));
        if (!revision || revision !== rt.revision || (reviewed ? !rt.hasApiKey : rt.provider !== "local")) {
          setError(zh?"配置已更改，请取消并重新读取。":"Settings changed. Cancel and read again.");return
        }
      }
      const dealId = existing?.id ?? (await vcApi.createCompany({
        revision,
        ...(companyId ? { existingCompanyId: companyId } : {}),
        name: name.trim(),
        stage,
        ...(roundName.trim() ? { roundName: roundName.trim() } : {}),
        ...(!companyId && sector.trim() ? { sector: sector.trim() } : {}),
        ...(!companyId && geography.trim() ? { geography: geography.trim() } : {}),
        ...(checkSize.trim() ? { requestedCheckSize: Number(checkSize) } : {}),
        actor: getActor(zh),
      })).dealId;
      const screen = !existing && autoScreen && !outsideEarlyTemplate({ stage, sector: matches[0]?.sector ?? sector, roundName });
      const result = file ? await importMaterials(vcApi, dealId, files, screen, setPosition, undefined, revision) : undefined;
      await onCreated(dealId, result);
      onClose();
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "stale_config") { setError(error.message); return; }
      setError(zh ? "无法确认归档结果，请刷新项目库核对后再试。" : "Could not confirm the result. Refresh the deal list before retrying.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="import-title" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-panel import-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="import-title">{file ? t(locale, "modalTitle") : t(locale, "modalManualTitle")}</h2>
          <button type="button" className="icon-btn" disabled={busy} onClick={onClose} aria-label={t(locale, "cancel")}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={(e) => void submit(e)}>
          <fieldset className="import-fields" disabled={busy}>
            {file && (
              <div className="import-files">
                {preview?.reviewRevision&&<small>{zh?"要修改公司或轮次，请取消返回分组页。":"Cancel to edit the company or round in the review."}</small>}
                <ul>{files.map((item, index) => <li key={index}>{item.name}</li>)}</ul>
                {preview?.roundSize && (
                  <small>{preview.reviewRevision?(zh?"本组融资额 · 待核对 ":"Group raise · unverified "):zh ? "首份材料识别的融资额（待核对） " : "Reported round size · check against the first document "}
                    {preview.roundSize.amount.toLocaleString("en-US")} {preview.roundSize.currency === "currency_unspecified" ? (zh ? "币种未明" : "currency unknown") : preview.roundSize.currency}
                  </small>
                )}
                {files.length > 1 && (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                    {zh ? "确认这 " + files.length + " 份材料属于同一项目" : "All " + files.length + " files belong to one deal"}
                  </label>
                )}
              </div>
            )}

            <div className="form-grid">
              <div className="form-field full">
                <label htmlFor="import-name">{t(locale, "fieldCompany")}</label>
                <input id="import-name" readOnly={!!preview?.reviewRevision} value={name} onChange={(e) => { setName(e.target.value); setTarget(""); }} autoFocus required />
              </div>
              {companyId && (
                <div className="form-field full import-match">
                  <label htmlFor="import-target">{zh ? "已有同名公司，请选择归档位置" : "Company found. Choose a destination"}</label>
                  <select id="import-target" required value={target} onChange={e => setTarget(e.target.value)}>
                    <option value="">{zh ? "请选择项目或新轮次" : "Select a deal or a new round"}</option>
                    {matches.map(d => (
                      <option key={d.id} value={d.id} disabled={!canFile(d)}>
                        {d.companyName} · {captions.get(d.id) ?? stageLabel(d.roundName || d.stage, zh)}
                      </option>
                    ))}
                    <option value="new">{zh ? "为同一家公司另建轮次" : "Create another round for this company"}</option>
                  </select>
                  {existing && file && <small>{zh ? "只补充材料并核对数字，不改项目设置，不自动重新初筛。" : "Add files and check figures. No profile changes or automatic re-screening."}</small>}
                  {create && <small>{zh ? "新轮次沿用公司的行业及地区，材料单独归档。" : "New round with separate files. Sector and geography are inherited."}</small>}
                </div>
              )}
              {create && <>
              <div className="form-field">
                <label htmlFor="import-stage">{t(locale, "fieldStage")}</label>
                <select id="import-stage" disabled={!!preview?.reviewRevision&&!!preview.roundName} value={stage} onChange={(e) => changeStage(e.target.value)}>
                  {stageOptions.map((option) => <option key={option} value={option}>{stageLabel(option, zh)}</option>)}
                </select>
                <small className="muted-copy" style={{ display: "block", marginTop: 4, fontSize: 12 }}>
                  {locale === "zh"
                    ? "早期评分模板适用于 Pre-seed、Seed 和 A 轮软件项目。硬件、阶段未确认及 B 轮以后仅做材料核对。"
                    : "Scoring is for Pre-seed, Seed and Series A software. Hardware, unconfirmed and later stages are review only."}
                </small>
              </div>
              <div className="form-field">
                <label htmlFor="import-round">{t(locale, "fieldRound")}</label>
                <input id="import-round" readOnly={!!preview?.reviewRevision&&!!preview.roundName} value={roundName === stage ? stageLabel(stage, zh) : roundName} onChange={(e) => setRoundName(e.target.value)} />
              </div>
              {!companyId && <>
              <div className="form-field">
                <label htmlFor="import-sector">{t(locale, "fieldSector")}</label>
                <input id="import-sector" value={sector} onChange={(e) => setSector(e.target.value)} placeholder={locale === "zh" ? "材料没写清就留空" : "Leave blank if the file doesn't say"} />
              </div>
              <div className="form-field">
                <label htmlFor="import-geo">{t(locale, "fieldGeo")}</label>
                <input id="import-geo" value={geography === preview?.geography ? geoLabel(geography, locale === "zh") : geography}
                  onChange={(e) => setGeography(e.target.value)} placeholder={locale === "zh" ? "中国 / 新加坡" : "United Kingdom / France"} />
              </div>
              </>}
              <div className="form-field full">
                <label htmlFor="import-check">{t(locale, "fieldCheckSize")} {currency}</label>
                <input
                  id="import-check" type="number"
                  min="0"
                  step="any"
                  value={checkSize}
                  onChange={(e) => setCheckSize(e.target.value)}
                  placeholder={zh ? "可选，金额未定可留空" : "Optional. Leave blank if undecided."}
                />
                {checkSize && <small className="muted-copy">{currency} {Number(checkSize).toLocaleString("en-US", { maximumFractionDigits: 8 })}</small>}
              </div>
              </>}
            </div>

            {file && create && !outsideEarlyTemplate({ stage, sector: matches[0]?.sector ?? sector, roundName }) ? (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoScreen}
                  onChange={(e) => setAutoScreen(e.target.checked)}
                />
                {preview?.reviewRevision
                  ? t(locale, "autoRunLabel") + (zh ? "（将另行发送证据并计费）" : " (extra requests and charges)")
                  : (zh ? "上传后运行离线核对，不调用模型" : "Run offline checks after upload without calling AI")}
              </label>
            ) : null}

          </fieldset>
          {error ? <div role="alert" className="banner-error">{error}</div> : null}

          <div className="modal-foot">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
              {t(locale, "cancel")}
            </button>
            <button type="submit" className="btn-primary" disabled={busy || !canSubmit}>
              {busy ? position === null ? t(locale, "creating")
                : position ? (zh ? "导入中 " : "Importing ") + position + "/" + files.length
                : (zh ? "正在核对数字…" : "Checking figures…")
                : !create && !existing ? (zh ? "请选择归档位置" : "Choose destination")
                : existing ? file ? (zh ? "补充到所选项目" : "Add to selected deal") : (zh ? "打开项目" : "Open deal")
                : file ? t(locale, "createAndUpload") : t(locale, "createOnly")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
