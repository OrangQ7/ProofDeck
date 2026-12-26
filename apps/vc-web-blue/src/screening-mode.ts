import {vcApi, type RuntimeConfigDto} from "./api";
import type {Locale} from "./i18n";

// The settings can change in another tab while an upload form or a deal is open.
export async function confirmCurrentMode(shown:RuntimeConfigDto|null, update:(cfg:RuntimeConfigDto)=>void, locale:Locale) {
  const zh=locale==="zh";
  const current=await vcApi.runtimeConfig().catch(()=>null);
  if (!current) throw new Error(zh?"暂时无法确认初筛模式，请检查本地服务后重试。":"Cannot confirm screening mode. Check the local service and retry.");
  update(current);
  if (!shown || current.provider!==shown.provider || current.baseUrl!==shown.baseUrl || current.model!==shown.model ||
      current.pdfVisionMode!==shown.pdfVisionMode || current.hasApiKey!==shown.hasApiKey) {
    throw new Error(zh?"初筛配置已更新，请核对新模式后重试。":"Screening settings changed. Review the new mode and retry.");
  }
  if (current.provider!=="local" && !current.hasApiKey)
    throw new Error(zh?"请先在基金设置填写 API Key。":"Enter an API key in Fund Settings first.");
}

export function runLabel(mode:RuntimeConfigDto|null, rerun:boolean, locale:Locale) {
  const zh=locale==="zh";
  if (!mode) return zh?"确认初筛模式":"Check mode";
  if (mode.provider==="local") return zh ? (rerun?"重新离线核对":"离线核对") : (rerun?"Recheck offline":"Check offline");
  return zh ? (rerun?"重新 AI 初筛":"运行 AI 初筛") : (rerun?"Re-screen with AI":"Screen with AI");
}
