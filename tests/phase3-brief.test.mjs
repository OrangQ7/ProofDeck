import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { VcReportService } from "../apps/gateway/src/modules/vc-screening/report-service.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";
import { memoEvidence, sameMemoSources } from "../apps/vc-web/src/memo-evidence.ts";

const text = "Three customers renewed their contracts.";
function fixture() {
  const source = { id: "e", materialId: "m", sourceVersionId: "s", materialTitle: "Renewals.pdf",
    contentHash: "A", sourceVersion: 1, locationType: "page", locationValue: "8", quotedText: text,
    evidenceType: "founder_claim", disabledAt: null, aiProcessingAllowed: true, storageAllowed: true, publicLead: false };
  const run = { id: "r", status: "completed", model: "gpt-6.2-sol", rubricStage: "Seed",
    rubricVersion: 1, criteria: [{ criterionKey: "renewal", dimensionKey: "traction",
      label: "Retention", rawScore: 4, weightBps: 10000, inference: true, evidenceIds: ["e"],
      rationale: text, unavailableEvidenceCount: 0, conflictingEvidenceIds: [], verified: true }] };
  return { deal: { id: "d", companyName: "Fictional Spruce", stage: "Seed", sector: "Software",
      latestRunId: "r", screeningScore: 86, evidenceCoverage: 100, suggestedResult: "proceed",
      fundFit: "pass", redFlags: [], incompleteModules: 0 }, evidence: [source], runs: [run], conflicts: [] };
}

const report = (w, locale = "en") => buildMarkdownMemo(locale, w, w.runs[0]);
const expectHeld = (w) => {
  const md = report(w);
  assert.match(md, /recommendation withheld/);
  assert.doesNotMatch(md, /Proceed|86\.0|100%|Three customers|4\/4|Renewals\.pdf|999M/);
};

test("A current entire passage supports a labelled judgment with file, physical page and version", () => {
  const w = fixture(), prior = structuredClone(w);
  const en = report(w);
  assert.match(en, /screening judgments/);
  assert.match(en, /Three customers renewed their contracts\. \[Renewals.pdf · p\.8 · v1\]/);
  assert.match(en, /4\/4, unverified/);
  assert.match(report(w, "zh"), /第 8 页 · v1/);
  assert.deepEqual(w, prior);
});

for (const [name, delta] of Object.entries({
  withdrawn: { disabledAt: "2026-12-18" }, lead: { publicLead: true }, personalNote: { evidenceType: "analyst_note" },
  processingRevoked: { aiProcessingAllowed: false }, storageRevoked: { storageAllowed: false },
  emptyQuote: { quotedText: " " }, missingPage: { locationValue: "" }, impossiblePage: { locationValue: "0" },
})) test("Hold the stale assessment for " + name, () => {
  const w = fixture();
  Object.assign(w.evidence[0], delta);
  expectHeld(w);
});

test("Do not carry a historical, ambiguous or foreign reference into the memo", () => {
  for (const update of [
    w => w.evidence.push({ ...w.evidence[0], id: "next", sourceVersion: 2, sourceVersionId: "s2" }),
    w => w.evidence.push({ ...w.evidence[0], materialId: "other" }),
    w => w.evidence.push({ ...w.evidence[0], id: "new", supersedesId: "e" }),
    w => { w.runs[0].criteria[0].unavailableEvidenceCount = 1; },
    w => w.runs[0].criteria[0].evidenceIds.push("other-deal"),
    w => w.runs[0].criteria[0].conflictingEvidenceIds.push("e"),
    w => { w.deal.latestRunId = "another"; },
    w => { w.deal.mandateStale = true; },
  ]) { const w = fixture(); update(w); expectHeld(w); }
  const w = fixture();
  assert.throws(() => buildMarkdownMemo("en", w, null, null, null, { dealId: "another" }), /memo_deal_mismatch/);
  const other = structuredClone(w.runs[0]);
  other.criteria[0].rationale = "Foreign company";
  assert.doesNotMatch(buildMarkdownMemo("en", w, other), /Foreign company/);
});

test("Disputed figures remain in the discrepancy list but cannot produce a recommendation", () => {
  const w = fixture();
  w.evidence.push({ ...w.evidence[0], id: "b", materialId: "b", sourceVersionId: "b", materialTitle: "Note.pdf", quotedText: "Two renewals." });
  w.conflicts = [{ id: "conflict", metricKey: "customer_count", periodLabel: "2026", status: "open",
    members: w.evidence.map((e, i) => ({ normalizedValueNumeric: 3-i, normalizedUnit: "count", evidence: [e] })) }];
  const md = report(w);
  assert.match(md, /CONFLICT/);
  assert.match(md, /Renewals/);
  assert.match(md, /Note/);
  assert.doesNotMatch(md, /Proceed|Three customers|4\/4/);
});

test("A correct number cannot legitimize a fabricated conclusion or a freestanding warning", () => {
  const w = fixture();
  w.evidence[0].quotedText = "Three customers renewed their contracts. No prepayment was made.";
  w.deal.redFlags = ["Invented shortfall of 999M"];
  w.runs[0].criteria[0].rationale = "Three customers prepaid, so future revenue is guaranteed.";
  expectHeld(w);
  w.runs[0].criteria[0].rationale = text;
  expectHeld(w);
  assert.match(report(w, "zh"), /暂缓总分和建议/);
});

test("The export freshness check notices a replacement, permission change or new conflict", () => {
  const w = fixture();
  assert.ok(sameMemoSources(w, structuredClone(w)));
  for (const update of [
    a => { a.evidence[0].locationValue = "9"; },
    a => { a.evidence[0].contentHash = "changed"; },
    a => { a.evidence[0].storageAllowed = false; },
    a => { a.evidence[0].disabledAt = "now"; },
    a => a.conflicts.push({ id: "c" }),
    a => { a.deal.latestRunId = "n"; },
  ]) { const next = structuredClone(w); update(next); assert.equal(sameMemoSources(w, next), false); }
});

test("Do not export stale disclosure, valuation or an opted-in exit calculation", () => {
  const data = fixture();
  data.evidence[0].disabledAt = "now";
  data.originalTransaction = { pre: { evidenceId: "e", amount: 999000000, currency: "GBP" } };
  const valuation = { transactionSources: { askingPreMoney: { kind: "company_stated", evidenceId: "e" } } };
  const md = buildMarkdownMemo("en", data, null, valuation, null, null, "Stale dilution scenario");
  assert.match(md, /Valuation withheld/);
  assert.doesNotMatch(md, /Stale dilution|999,000,000|Renewals.pdf/);
  const source = { evidenceId: "e", quote: text, locationValue: "8" };
  const diagnostics = { dealId: "d", termSheetFlags: [{ evidence: source }], sanityChecks: [],
    cashValley: { status: "covered", evidence: [source], summaryEn: "stale" } };
  const out = memoEvidence({ data, run: null, diagnostics }, false);
  assert.equal(out.diagnostics.termSheetFlags.length, 0);
  assert.match(out.diagnostics.cashValley.summaryEn, /withheld/);
});

test("Archived reports recheck current file versions, leads and deal membership", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE deals(id TEXT, deleted_at INTEGER);
    CREATE TABLE deal_materials(id TEXT, deal_id TEXT, title TEXT, source_kind TEXT, current_version INTEGER,
      deleted_at INTEGER, ai_processing_allowed INTEGER, storage_allowed INTEGER);
    CREATE TABLE source_versions(id TEXT, deal_material_id TEXT, version INTEGER);
    CREATE TABLE evidence_items(id TEXT, source_version_id TEXT, quoted_text TEXT, location_type TEXT, location_value TEXT, evidence_type TEXT, content_hash TEXT, disabled_at INTEGER);
    INSERT INTO deals VALUES('d',NULL);
    INSERT INTO deal_materials VALUES('m','d','Report.pdf','upload',1,NULL,1,1);
    INSERT INTO source_versions VALUES('s','m',1);
    INSERT INTO evidence_items VALUES('e','s','Text','page','4','founder_claim','hash',NULL);`);
  const service = new VcReportService(db);
  assert.equal(service.citation("d","e",0).locationValue, "4");
  assert.throws(() => service.citation("different","e",0), /vc_report_evidence_unavailable/);
  db.exec("UPDATE deal_materials SET source_kind='web'");
  assert.throws(() => service.citation("d","e",0), /vc_report_evidence_unavailable/);
  db.exec("UPDATE deal_materials SET source_kind='upload',current_version=2");
  assert.throws(() => service.citation("d","e",0), /vc_report_evidence_unavailable/);
});

test("A revised verification label can survive. Edits to the quote or page cannot", () => {
  const w = fixture();
  w.evidence[0].disabledAt = "old";
  w.evidence.push({ ...w.evidence[0], id: "rev", disabledAt: null, supersedesId: "e", evidenceType: "verified_fact" });
  w.runs[0].criteria[0].evidenceIds = ["rev"];
  assert.match(report(w), /Three customers renewed/);
  for (const patch of [{ locationValue: "9" }, { quotedText: "Three customers prepaid." },
    { supersedesId: "rev" }, { supersedesId: "missing" }, { blockIndex: 8 }, { sourceVersionId: "another" }]) {
    const changed = structuredClone(w);
    Object.assign(changed.evidence[1], patch);
    changed.runs[0].criteria[0].rationale = changed.evidence[1].quotedText;
    expectHeld(changed);
  }
});

test("Vision transcription and mismatched PDF or cell metadata never certify a memo", () => {
  for (const patch of [
    { quotedText: "[AI 视觉转写，请核对原页] " + text }, { locatorMetadata: { aiTranscribed: true } },
    { locatorMetadata: { page: 4 } }, { locationType: "cell", locationValue: "Income!C8", locatorMetadata: { startCell: "C9" } }
  ]) {
    const w = fixture();
    Object.assign(w.evidence[0], patch);
    w.runs[0].criteria[0].rationale = w.evidence[0].quotedText;
    expectHeld(w);
  }
});

test("Recheck text, transcription status and revision lineage even when the file hash stays unchanged", () => {
  const before = fixture();
  assert.ok(sameMemoSources(before, structuredClone(before)));
  for (const patch of [{ quotedText: "No customers renewed." }, { locatorMetadata: { aiTranscribed: true } },
    { evidenceType: "analyst_note" }, { supersedesId: "retracted" }, { blockIndex: 11 }]) {
    const after = structuredClone(before);
    Object.assign(after.evidence[0], patch);
    assert.equal(sameMemoSources(before, after), false);
  }
});

test("Closed discrepancies do not suppress current supported findings", () => {
  const w = fixture();
  w.conflicts = [{ status: "closed", metricKey: "customer_count", members: [{ evidence: [w.evidence[0]] }] }];
  assert.match(report(w), /Three customers renewed/);
  assert.doesNotMatch(report(w), /recommendation withheld|CONFLICT/);
});

test("UK-style offline output keeps the mandate check separate from the investment decision", () => {
  const w = fixture();
  w.runs[0].model = "local-evidence-constrained-v1";
  w.evidence[0].quotedText = "Total raise GBP 3,000,000.";
  w.originalTransaction = { round: { evidenceId: "e", amount: 3000000, currency: "GBP" } };
  const md = report(w);
  assert.match(md, /Source review only/);
  assert.match(md, /Meets mandate rules/);
  assert.match(md, /Reported round\s+3,000,000 GBP/);
  assert.doesNotMatch(md, /Proceed|System Verdict|4\/4|Three customers/);
});
