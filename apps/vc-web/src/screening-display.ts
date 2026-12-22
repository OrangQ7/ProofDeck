import type { RuntimeConfigDto, WorkspaceRun } from "./api";
import { isOfflineScreen } from "./brief-priorities";

// Keep the action tied to the exact configuration displayed by ModelStrip.
export type ScreeningMode = Pick<RuntimeConfigDto, "revision" | "provider" | "model">;

export function screeningDisplay(
  mode: ScreeningMode | undefined,
  run: Pick<WorkspaceRun, "model" | "status"> | null,
  zh: boolean,
) {
  const local = mode?.provider === "local";
  const action = !mode ? (zh ? "运行初筛" : "Run screening")
    : local ? (zh ? "离线核对" : "Check offline") : (zh ? "运行 AI 初筛" : "Run AI screening");
  const model = run?.status === "completed" ? run.model?.trim() : undefined;
  const offlineResult = isOfflineScreen(model);
  const source = !model ? "" : offlineResult ? (zh ? "离线规则" : "Offline rules")
    : model === "manual-rubric-engine" ? (zh ? "人工量表" : "Manual review") : model;
  const changed = !!mode && !!source && (local ? !offlineResult : offlineResult || model !== mode.model);
  const note = !changed ? "" : local
    ? (zh ? "切换模式后仍显示上次结果。离线核对只检查材料，不生成投资评分。"
        : "The previous result is still shown. Offline checks review evidence without assigning a score.")
    : (zh ? "切换模式后仍显示上次结果。运行 AI 初筛才会按当前模型更新，可能产生费用。"
        : "The previous result is still shown. Run AI screening to update it with the selected model. API fees may apply.");
  return { action, source, note, offlineResult };
}
