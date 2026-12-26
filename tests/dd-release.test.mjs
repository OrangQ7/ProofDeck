import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { writeSamples } from "../scripts/public-samples.mjs";
import { caseRequest } from "../apps/vc-web-blue/src/site-api.ts";
import { riskObservation } from "../apps/vc-web-blue/src/judgment-display.ts";

// Use the actual published components. The CLI test runner has no CSS loader.
const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
const { ProjectBriefSummary } = await import("../apps/vc-web-blue/src/components/ProjectBriefSummary.tsx");
const { DdWorkflowPanel } = await import("../apps/vc-web-blue/src/components/DdWorkflowPanel.tsx");
hooks.deregister();

const originalReact = globalThis.React;
let dir;
before(async () => {
  globalThis.React = React;
  dir = await mkdtemp(join(tmpdir(), "proofdeck-dd-release-"));
  await writeSamples(dir);
});
after(async () => {
  if (originalReact === undefined) delete globalThis.React;
  else globalThis.React = originalReact;
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props))
  .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

async function openCase(region) {
  const locale = region === "cn" ? "zh" : "en";
  const sample = JSON.parse(await readFile(join(dir, region + ".json"), "utf8"));
  const { dealId } = sample;
  const base = "/v1/vc/deals/" + dealId + "/";
  const call = (path, method = "GET", body) => caseRequest(sample, path.startsWith("/") ? path : base + path,
    { method, body: JSON.stringify(body) });
  const data = await call("workspace");
  const valuation = (await call("valuation")).output;
  return {
    call, data,
    brief: workflow => render(ProjectBriefSummary, { locale, data, valuation, workflow, isOffline: true, hasMaterials: true }),
    review: workflow => render(DdWorkflowPanel, { dealId, view: "ic", workflow, locale, mandate: "standard" }),
  };
}

test("Overview honours rejected cohorts, sourced totals and withdrawn evidence", async () => {
  const { data, call, brief } = await openCase("cn");
  const workflow = await call("dd-workflow");
  data.evidence[0].quotedText = "前 5 家客户收入占比 58%";
  data.evidence[1].quotedText = "客户总数为 212 家。";
  assert.doesNotMatch(brief(workflow), /5 家客户|初筛 50\.0/);
  data.operatingFacts = [{ metric: "customer_count", period: "2026-11", amount: 212, unit: "count",
    evidenceId: data.evidence[1].id }];
  assert.match(brief(workflow), /客户规模 2026-11 · Chengchuan-Seed\.pdf · p\.1 212 家/);
  data.evidence[1].disabledAt = "2026-12-26";
  assert.doesNotMatch(brief(workflow), /212 家|5 家客户/);
});

for (const region of ["cn", "uk"]) {
  const zh = region === "cn";
  test(region + " keeps the discrepancy, sources and language when a risk is logged or deleted", async () => {
    const { call, brief, review } = await openCase(region);
    const gap = zh ? /相差 300,000 USD\/年/ : /differ by £300k\/yr/;
    const before = await call("dd-workflow");
    assert.match(review(before), gap);
    assert.doesNotMatch(brief(before), /(?:初筛|Screening) \d+\.\d/);
    await call("dd-risks/import", "POST", {});
    await call("dd-requests/sync", "POST", {});
    const logged = await call("dd-workflow");
    assert.equal(logged.riskGate.openCritical, 1);
    assert.equal(logged.unregisteredConflicts.length, 0);
    const rendered = review(logged);
    assert.match(rendered, gap);
    for (const src of logged.judgment[0].sources) {
      assert.ok(rendered.includes(src.materialTitle.replace(".pdf", "") + " p." + src.location.split(":")[1]));
    }
    if (!zh) {
      assert.doesNotMatch(rendered + brief(logged), /[\u4e00-\u9fff]/);
      assert.match(rendered, /Exclude one-off implementation fees from ARR/);
      const manual = { ...logged.risks[0], sourceKey: null };
      assert.equal(riskObservation(manual, false), manual.observation);
    }
    await call("/v1/vc/dd-risks/" + logged.risks[0].id, "DELETE", {});
    const restored = await call("dd-workflow");
    assert.equal(restored.riskGate.gate, "blocked");
    assert.equal(restored.unregisteredConflicts.length, 1);
    assert.match(review(restored), gap);
  });

  test(region + " only presents received documents as responses and founder-only findings as provisional", async () => {
    const { call, review } = await openCase(region);
    const before = await call("dd-workflow");
    const subject = before.judgment[0];
    const row = before.requests.find(r => r.itemKey === subject.key);
    const patch = changes => call("/v1/vc/dd-requests/" + row.id, "PATCH", changes);
    await patch({ materialId: before.materials[0].id });
    assert.equal((await call("dd-workflow")).judgment[0].receivedEvidence.length, 0);
    await patch({ status: "received" });
    assert.ok((await call("dd-workflow")).judgment[0].receivedEvidence.length > 0);
    const exported = (await call("dd-workflow/founder-request?locale=zh")).text;
    assert.equal((await call("dd-workflow/founder-request")).text, exported);
    assert.doesNotMatch(exported, /ARR/);
    const note = { subjectKey: subject.key, status: "verified", verifiedValue: "900,000",
      finding: "Ledger pending", author: "Analyst", icImpact: "defer_ic", priceImpact: "no_change",
      evidenceIds: [subject.sources[1].evidenceId] };
    const saved = await call("judgment-notes", "POST", note);
    assert.equal(saved.independent, false);
    const workflow = await call("dd-workflow");
    assert.deepEqual(workflow.riskGate, before.riskGate);
    assert.match(review(workflow), zh ? /暂用，待独立核实/ : /ARR \(2026-11\) Provisional/);
    workflow.judgment[0].latest.evidenceWithdrawn = true;
    assert.match(review(workflow), zh ? /待重新核实/ : /Recheck required/);
  });

  test(region + " partner brief includes saved fund support and unnamed exit rationales", async () => {
    const { call, review } = await openCase(region);
    const fundSupport = zh ? ["客户引荐", "财务负责人招聘"] : ["Customer introductions", "CFO recruitment"];
    const rationale = zh ? "潜在买家尚待访谈" : "Interview potential buyers";
    await call("ic-plan", "PUT", {
      useOfFunds: "", milestones: [], fundSupport, exitOptions: [{ route: "strategic", name: "", rationale, verified: false }],
    });
    const text = review(await call("dd-workflow"));
    for (const item of [...fundSupport, rationale]) assert.ok(text.includes(item), item);
  });
}
