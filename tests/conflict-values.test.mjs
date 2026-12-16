import { test } from "node:test";
import assert from "node:assert/strict";
import { rawConflictValue } from "../apps/shared/conflict-values.ts";
import { runDealDiagnostics } from "../apps/gateway/src/modules/vc-screening/deal-diagnostics-service.ts";
import { rankBriefPriorities } from "../apps/vc-web/src/brief-priorities.ts";
import { conflictSummary, gateSummary, sourceLines } from "../apps/vc-web/src/judgment-display.ts";

function claim(amount, file, normalizedUnit = "CNY") {
  return { normalizedValueNumeric: amount, normalizedUnit, evidence: [{ materialTitle: file }] };
}

test("repeated figures retain all sources but appear once in each comparison", () => {
  const members = [claim(393e6, "BP.pdf"), claim(393e6, "BP.pdf"), claim(392e6, "news.md"), claim(393e6, "audit.pdf")];
  const conflict = { id: "sales", metricKey: "revenue", periodLabel: "2024", conflictKind: "value_mismatch", members, values: members.map(rawConflictValue) };
  const sources = members.map(m => ({value:rawConflictValue(m), materialTitle:m.evidence[0].materialTitle, quote:"excerpt"}));
  const flow = { risks: [], requests: [], unregisteredConflicts: [conflict], riskGate:{ gate:"blocked", openCritical:1 } };
  assert.equal(conflictSummary(conflict, true, true), "3.93 亿元 (BP.pdf, audit.pdf) vs 3.92 亿元 (news.md)");
  assert.equal(conflictSummary(conflict, false).split(" vs ").length, 2);
  assert.match(rankBriefPriorities(flow, true).items[0].why, /3.93 亿元 与 3.92 亿元。/);
  assert.ok(gateSummary(flow,true).blockers[0].endsWith("3.93 亿元 vs 3.92 亿元"));
  const diagnostic = runDealDiagnostics({dealId:"test", requestedCheckSize:null, evidence:[], claims:[], openConflicts:[conflict], latestRunCriteria:[]});
  assert.match(diagnostic.sanityChecks[0].detailZh, /3.93 亿元 vs 3.92 亿元。/);
  const registered = { ...flow, unregisteredConflicts:[], judgment:[{ open:true, key:"conflict:sales", sources }],
    risks:[{ title:"Sales", residualRating:"critical", sourceKey:"conflict:sales", mitigations:[] }] };
  assert.ok(rankBriefPriorities(registered,true).items[0].why.endsWith("3.93 亿元 与 3.92 亿元"));
  assert.equal(sourceLines(registered.judgment[0],true).length, 4);
  assert.equal(members.length, 4);
});

test("currency, reporting basis and meaningful digits survive compact formatting", () => {
  const members = ["CNY","USD","USD/year","USD/month"].map(unit => claim(393e6, "BP.pdf", unit));
  assert.equal(conflictSummary({members},true).split(" vs ").length, 4);
  const close = [claim(393000000.01,"a"),claim(393000000.02,"b")];
  assert.equal(conflictSummary({members:close},true), "393,000,000.01 CNY vs 393,000,000.02 CNY");
});
