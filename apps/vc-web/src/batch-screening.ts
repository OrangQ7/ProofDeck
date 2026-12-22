import { ApiRequestError, type DashboardDeal, type RuntimeConfigDto, type vcApi } from "./api";
import { outsideEarlyTemplate } from "./stage-scope";

export type BatchStatus = "ready" | "sample" | "outside" | "empty" | "unread" | "restricted" | "ineligible" | "active" | "running" |
  "completed" | "reused" | "partial" | "failed" | "cancelled" | "stopped" | "submitted" | "unknown" | "changed";
export type BatchRow = { deal: DashboardDeal; status: BatchStatus; progress?: string };
type BatchApi = Pick<typeof vcApi, "materials" | "startScreening" | "screeningRun">;

// Only read lightweight metadata before confirmation. The server checks eligibility again at start.
export async function planScreening(api: Pick<BatchApi, "materials">, deals: DashboardDeal[]): Promise<BatchRow[]> {
  return Promise.all(deals.map(async (deal): Promise<BatchRow> => {
    if (/核验样本|\[DEMO\]/i.test(deal.companyName) || deal.model?.includes("回测导入"))
      return { deal, status: "sample" };
    if (outsideEarlyTemplate(deal)) return { deal, status: "outside" };
    const { items } = await api.materials(deal.id);
    if (!items.length) return { deal, status: "empty" };
    if (items.some(m => m.processingStatus !== "ready")) return { deal, status: "unread" };
    if (items.some(m => !m.aiProcessingAllowed || !m.storageAllowed)) return { deal, status: "restricted" };
    return { deal, status: "ready" };
  }));
}

export async function runScreeningBatch(
  api: Pick<BatchApi, "startScreening" | "screeningRun">, plan: BatchRow[], config: RuntimeConfigDto,
  report: (row: BatchRow) => void, stopAfterCurrent: () => boolean,
) {
  let halted = false;
  for (const { deal, status } of plan) {
    if (status !== "ready") continue;
    if (halted || stopAfterCurrent()) {
      report({ deal, status: "stopped" });
      continue;
    }
    if (!config.revision) {
      report({ deal, status: "changed" });
      halted = true;
      continue;
    }
    report({ deal, status: "running" });
    try {
      // One guarded POST includes the claims check. Never resend an unconfirmed start.
      const { id } = await api.startScreening(deal.id, config.revision);
      const deadline = Date.now() + 30 * 60_000;
      for (;;) {
        const run = await api.screeningRun(id);
        if (run.id !== id || run.dealId !== deal.id || Date.now() > deadline) throw Error("unconfirmed");
        const completed = run.modules.filter(m => m.status === "completed").length;
        const progress = completed + "/" + run.modules.length;
        if (run.status === "queued" || run.status === "running") {
          if (stopAfterCurrent()) {
            report({ deal, status: "submitted", progress });
            halted = true;
            break;
          }
          report({ deal, status: "running", progress });
          await new Promise(resolve => setTimeout(resolve, 1500));
          continue;
        }
        if (run.status === "completed" && completed > 0 && completed === run.modules.length) {
          report({ deal, status: run.modules.every(m => m.reused) ? "reused" : "completed", progress });
        } else {
          report({ deal, status: run.status === "cancelled" ? "cancelled" :
            run.status === "completed" && completed ? "partial" : "failed", progress });
          // A provider failure or cancellation should not incur further charges.
          halted = config.provider !== "local" || run.status === "cancelled";
        }
        break;
      }
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.code : undefined;
      if (code === "vc_screening_active") report({ deal, status: "active" });
      else if (code === "vc_screening_ineligible") report({ deal, status: "ineligible" });
      else {
        report({ deal, status: code === "stale_config" ? "changed" : "unknown" });
        halted = true;
      }
    }
  }
}
