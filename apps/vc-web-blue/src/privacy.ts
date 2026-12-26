import { vcApi } from "./api";
import type { Locale } from "./i18n";

/**
 * Checks whether cloud PDF vision is currently active and asks for explicit confirmation
 * before uploading PDF materials that may contain confidential deal pages.
 */
export async function confirmPdfVisionIfNeeded(files: Array<{ name: string }>, locale: Locale): Promise<boolean> {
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
    window.alert(locale === "zh"
      ? "无法确认 PDF 是否会发送到云端。已暂停上传，请检查本地服务后重试。"
      : "Could not verify whether PDF pages would be sent to the cloud. Upload paused. Check the local service and retry.");
    return false;
  }
}
