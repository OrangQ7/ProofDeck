import { vcApi, type MemoSnapshotDto } from "./api";
import { sameMemoSources } from "./memo-evidence";

export type MemoSnapshot = MemoSnapshotDto;

// Preview and export must each read one revision. Never reconstruct a memo
// from independently timed requests after a missing or failed snapshot.
export async function loadMemoSnapshot(dealId:string, api:Pick<typeof vcApi,"memoSnapshot">=vcApi) {
  const snapshot=await api.memoSnapshot(dealId);
  const {workspace,workflow,diagnostics,draft,decision,materials,valuation,waterfall,followup}=snapshot;
  if (workspace.deal.id!==dealId || [workflow,diagnostics,draft,decision,...materials].some(s=>s.dealId!==dealId))
    throw Error("memo_deal_mismatch");
  if (!valuation?.output || (waterfall!==null && !waterfall?.input) || typeof followup!=="string")
    throw Error("memo_incomplete");
  return snapshot;
}

export function sameMemoSnapshot(previous: MemoSnapshot, current: MemoSnapshot): boolean {
  if (!sameMemoSources(previous.workspace, current.workspace)) return false;
  // Diagnostics are generated on each read. Retain all substantive changes,
  // including timestamps on saved judgments, approvals and verification records.
  const comparable = ({ workspace, diagnostics, ...rest }: MemoSnapshot) =>
    JSON.stringify({ ...rest, diagnostics: { ...diagnostics, generatedAt: undefined } });
  return comparable(previous) === comparable(current);
}
