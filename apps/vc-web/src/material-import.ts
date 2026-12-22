import type { vcApi } from "./api";
import { webTrial } from "./case-mode";

// Keep in sync with VcImportService. A match prompts a choice, never an automatic merge.
export const companyKey = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase().replace(/[\s._-]+/g, " ");

export function validateMaterials(files: File[], zh: boolean, trial = webTrial): string | null {
  // Base64 and JSON must fit the trial’s 112 MiB request limit or the desktop’s 140 MiB limit.
  const maxMiB = trial ? 80 : 100;
  for (const file of files) {
    if (!/\.(pdf|pptx|docx|xlsx|csv|md|markdown|txt|text)$/i.test(file.name))
      return file.name + (zh ? " 格式不支持。请选择 PDF、PPTX、DOCX、XLSX、CSV、MD 或 TXT。" : " is unsupported. Choose PDF, PPTX, DOCX, XLSX, CSV, MD or TXT.");
    if (!file.size) return file.name + (zh ? " 是空文件，请检查下载是否完整。" : " is empty. Check the download.");
    if (file.size > maxMiB * 1024 * 1024)
      return file.name + (zh ? ` 超过 ${maxMiB} MiB，请拆分后上传。` : ` exceeds ${maxMiB} MiB. Split the file first.`);
  }
  return null;
}

export interface ImportResult {
  added: number;
  duplicates: number;
  unreadable: string[];
  unconfirmed: string[];
  analysisFailed: boolean;
  screeningFailed: boolean;
  modeChanged?: boolean;
}
export const incompleteImport = (r: ImportResult) =>
  Boolean(r.modeChanged || r.unreadable.length || r.unconfirmed.length || r.analysisFailed || r.screeningFailed);

type MaterialApi = Pick<typeof vcApi, "uploadMaterial" | "analyzeClaims" | "startScreening"> &
  Partial<Pick<typeof vcApi, "runtimeConfig">>;
const changed = (error: unknown) => (error as {code?: string} | null)?.code === "stale_config";

export async function importMaterials(api: MaterialApi, dealId: string, files: File[], screen: boolean,
  progress?: (position: number) => void, replaceFailedId?: string, revision?: string): Promise<ImportResult> {
  const result: ImportResult = { added: 0, duplicates: 0, unreadable: [], unconfirmed: [], analysisFailed: false, screeningFailed: false };
  // Never infer consent for a paid import from the currently active provider.
  // Direct callers without a review may only proceed in an offline session.
  if (!revision && !webTrial && api.runtimeConfig) {
    const rt = await api.runtimeConfig();
    if (rt.provider !== "local" || rt.hasApiKey || !rt.revision) {
      return { ...result, modeChanged: true, unconfirmed: files.map(f => f.name) };
    }
    revision = rt.revision;
  }
  for (const [i, file] of files.entries()) {
    progress?.(i + 1);
    try {
      const item = await api.uploadMaterial(dealId, file, files.length === 1 ? replaceFailedId : undefined, revision);
      // A successful HTTP response can also represent a stored but unreadable file.
      if (item.processingStatus === "failed") result.unreadable.push(file.name);
      else if (item.processingStatus !== "ready") result.unconfirmed.push(file.name);
      else if (item.duplicate) result.duplicates++;
      else result.added++;
    } catch (error) {
      if (changed(error)) {
        result.modeChanged = true;
        result.unconfirmed.push(...files.slice(i).map(f => f.name));
        break;
      }
      result.unconfirmed.push(file.name);
    }
  }
  // Re-check duplicates too, so retrying after a failed analysis can repair the evidence.
  if (result.added + result.duplicates > 0) {
    progress?.(0);
    try { await api.analyzeClaims(dealId); }
    catch { result.analysisFailed = true; }
    if (screen && !incompleteImport(result)) {
      try { await api.startScreening(dealId, revision ? { revision } : undefined); }
      catch (error) {
        result.screeningFailed = true;
        if (changed(error)) result.modeChanged = true;
      }
    }
  }
  return result;
}

export function importMessage(r: ImportResult, zh: boolean): string {
  const parts = [
    r.modeChanged ? (zh ? "模式已更改，后续操作已停止。请先核对当前模式。" : "Settings changed. Remaining actions stopped. Check the active mode.") : "",
    r.added ? (zh ? "已读取 " + r.added + " 份材料。" : "Files read: " + r.added + ".") : "",
    r.duplicates ? (zh ? "已跳过 " + r.duplicates + " 份重复材料。" : "Duplicates skipped: " + r.duplicates + ".") : "",
    r.unreadable.length ? (zh ? "未读出内容，请上传可读取的版本：" : "Unreadable. Upload a readable version of: ") + r.unreadable.join(", ") : "",
    r.unconfirmed.length ? (zh ? "未确认导入，请核对材料库后重试：" : "Check the library and retry unconfirmed files: ") + r.unconfirmed.join(", ") : "",
    r.analysisFailed ? (zh ? "数字核查未完成。请在本项目重新上传相同材料以重试，重复内容不会再添加。" : "Checks incomplete. Upload the same files here to retry without duplicates.") : "",
    r.screeningFailed && !r.modeChanged ? (zh ? "初筛未确认，请刷新核对后再运行。" : "Screening unconfirmed. Refresh before trying again.") : "",
  ];
  return parts.filter(Boolean).join(" ");
}
