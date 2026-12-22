import type { VcEvidenceItem } from "./types.js";

export type StatementPassage = {
  item: Pick<VcEvidenceItem,"id"|"materialId"|"materialTitle"|"locationValue"|"locationType"|"sourceVersionId"|"contentHash">;
  text: string;
  ref: string;
};

export function source(p: StatementPassage, quote: string) {
  return { evidenceId: p.item.id, title: p.item.materialTitle, location: p.item.locationValue,
    locationType: p.item.locationType, quote, sourceVersionId:p.item.sourceVersionId,
    contentHash:p.item.contentHash, ref:p.ref };
}
