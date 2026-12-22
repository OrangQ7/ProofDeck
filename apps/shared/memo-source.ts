interface MemoSource {
  id: string;
  sourceVersionId: string;
  locationType: string;
  locationValue: string;
  quotedText: string;
  supersedesId?: string | null;
  blockIndex?: number | null;
  locatorMetadata?: Record<string, unknown>;
}

export function validLocator(source: MemoSource) {
  const { locationType: type, locationValue: value, quotedText: quote, locatorMetadata: meta } = source;
  if (!source.id || !source.sourceVersionId || !quote?.trim() || !value?.trim() ||
    meta?.aiTranscribed || /\[AI\s*视觉转写/u.test(quote)) return false;
  if (type === "page") return /^[1-9]\d*$/.test(value) && (meta?.page == null || String(meta.page) === value);
  if (type === "cell") {
    const parts = /^(.+)!([A-Z]+[1-9]\d*)(?::([A-Z]+[1-9]\d*))?$/.exec(value);
    return !!parts && (meta?.sheet == null || meta.sheet === parts[1]) &&
      (meta?.startCell == null || meta.startCell === parts[2]) &&
      (meta?.endCell == null || meta.endCell === (parts[3] ?? parts[2]));
  }
  return ["paragraph", "timestamp", "url-fragment"].includes(type);
}

// A verification label may change. The quote, version and locator must still
// describe the original passage. Historical rows only establish lineage.
export function memoSourceMatches(source: MemoSource, previous: (id: string) => MemoSource | undefined): boolean {
  if (!validLocator(source)) return false;
  if (!source.supersedesId) return true;
  const seen = new Set([source.id]);
  let current = source;
  while (current.supersedesId) {
    if (seen.has(current.supersedesId)) return false;
    const parent = previous(current.supersedesId);
    if (!parent || !validLocator(parent) || parent.sourceVersionId !== source.sourceVersionId ||
      parent.blockIndex !== source.blockIndex || parent.locationType !== source.locationType ||
      parent.locationValue !== source.locationValue || parent.quotedText !== source.quotedText) return false;
    seen.add(parent.id);
    current = parent;
  }
  return true;
}

// The workspace also includes historical evidence for the review drawer. Build a
// fresh, deal-scoped view for all exports without changing that audit history.
export function activeEvidence<T extends MemoSource & {
  materialId: string; materialTitle: string; sourceVersion: number; evidenceType: string;
  disabledAt: string | null; publicLead: boolean; aiProcessingAllowed: boolean; storageAllowed?: boolean;
}>(data: {evidence: T[]}) {
  const latest = new Map<string, number>();
  const retired = new Set<string>();
  const history = new Map<string, T>();
  for (const e of data.evidence) {
    latest.set(e.materialId, Math.max(e.sourceVersion, latest.get(e.materialId) ?? 0));
    if (e.supersedesId) retired.add(e.supersedesId);
    if (history.has(e.id)) retired.add(e.id);
    history.set(e.id, e);
  }
  return data.evidence.filter(e => e.id && e.materialId && e.sourceVersionId && e.sourceVersion > 0 &&
    latest.get(e.materialId) === e.sourceVersion && !retired.has(e.id) &&
    !e.disabledAt && !e.publicLead && e.evidenceType !== "analyst_note" &&
    e.aiProcessingAllowed && e.storageAllowed !== false &&
    e.materialTitle?.trim() && memoSourceMatches(e, id => history.get(id)));
}
