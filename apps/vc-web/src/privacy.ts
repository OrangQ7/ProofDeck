import { webTrial } from "./case-mode";
import { vcApi } from "./api";
import type { Locale } from "./i18n";

/**
 * Checks whether cloud PDF vision is currently active and asks for explicit confirmation
 * before uploading PDF materials that may contain confidential deal pages.
 */
export async function confirmPdfVisionIfNeeded(files: Array<{ name: string }>, locale: Locale): Promise<boolean> {
  if(webTrial) return window.confirm(locale==="zh"
    ? "将向网页服务提交所选材料。请仅使用公开或脱敏文件，勿上传保密 BP 或个人信息。工作区闲置一小时后清理。确认继续？"
    : "Send selected files to the trial server for processing? Use only public or redacted documents. No confidential or personal data. The workspace expires after one hour of inactivity.");
  const hasPdf = files.some((f) => /\.pdf$/i.test(f.name));
  if (!hasPdf) return true;
  try {
    const rt = await vcApi.runtimeConfig();
    if (rt.provider === "local" || rt.pdfVisionMode === "off" || !rt.hasApiKey) return true;
    const target = rt.baseUrl || rt.provider;
    return window.confirm(
      locale === "zh"
        ? `隐私提示：当前已开启云端 PDF 识图（${rt.pdfVisionMode}），上传的 PDF 图表/扫描页会发往「${target}」进行视觉解析。确认继续上传吗？（可在「基金设置 → 模型配置」关闭 PDF 多模态）`
        : `Privacy notice: Cloud PDF vision (${rt.pdfVisionMode}) is active. Scanned/chart pages from this PDF will be sent to "${target}". Continue? (Disable in Fund Settings → Runtime)`
    );
  } catch {
    window.alert(locale === "zh" ? "暂时无法核实 PDF 识图设置，未上传文件。请检查本地服务后重试。" : "Could not verify PDF privacy settings. No files were sent. Check the local service and retry.");
    return false;
  }
}
