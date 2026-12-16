import type { CompanyWorkspace, EvidenceItem } from "./api";

// Put the precise passages used on the brief first. Other keyword hits support
// navigation only; they must not be used to calculate or verify a figure.
export function metricEvidence(data: Pick<CompanyWorkspace, "filingFacts" | "mrrHistory" | "originalTransaction">,
  active: EvidenceItem[], key: "arr" | "margin" | "funding", basisId?: string): EvidenceItem[] {
  const ids = new Set<string>();
  if (key === "arr") {
    if (basisId) ids.add(basisId);
    for (const row of data.mrrHistory ?? []) ids.add(row.evidenceId);
  }
  for (const f of data.filingFacts ?? []) {
    if ((key === "arr" && f.metric === "revenue") ||
        (key === "margin" && /^(?:net_income(?:_parent|_adjusted)?|gross_margin)$/.test(f.metric)))
      ids.add(f.evidenceId);
  }
  if (key === "funding") {
    for (const term of Object.values(data.originalTransaction ?? {})) if (term) ids.add(term.evidenceId);
  }
  const patterns = {
    arr: /\b(?:ARR|MRR|revenues?)\b|\b(?:total|net)\s+(?:net\s+)?sales\b|年化|营收|收入/i,
    margin: /毛利|margin|\bEBITDA\b|净利|成本|亏损|\b(?:net (?:income|loss|profit)|gross profit|operating income)\b/i,
    funding: /估值|融资|现金|跑道|(?:pre|post)[- ]?money|valuation|burn|runway|融资轮|\bcash and cash equivalents\b|\braised?\b|\bseries [a-l]\b/i,
  };
  const matches = (s: string) => patterns[key].test(key === "arr"
    ? s.replace(/(?:deferred|unearned)\s+revenues?|(?:递延|预收)收入|net revenue retention/gi, "")
    : s);
  const items = active.filter(e => !e.disabledAt && !e.publicLead);
  return [
    ...items.filter(e => ids.has(e.id)),
    ...items.filter(e => !ids.has(e.id) && matches(e.quotedText)),
  ];
}
