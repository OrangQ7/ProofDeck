import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { rankBriefPriorities } from "../apps/vc-web/src/brief-priorities.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const actor = "Analyst";
const disclosure = "Our prospective customers signed non-binding letters of intent for £14 million in equipment purchases.";
const languages = ["en", "zh"];

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-review-"));
  const app = await buildServer(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function api(path, payload, expected) {
    const res = await app.inject({
      url: "/v1/vc/" + path, method: payload ? "POST" : "GET", payload,
      headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor },
    });
    assert.ok(expected ? res.statusCode === expected : res.statusCode < 300,
      path + " " + res.statusCode + " " + res.body.slice(0, 200));
    return res.body ? res.json() : null;
  }
  async function create(name) {
    const { dealId } = await api("companies", { name, actor, stage: "Seed" });
    const call = (path, ...args) => api("deals/" + dealId + "/" + path, ...args);
    async function upload(filename, text) {
      const material = await call("materials", { filename, uploadedBy: actor,
        contentBase64: Buffer.from(text).toString("base64") });
      assert.equal(material.processingStatus, "ready");
      await call("claims/analyze", { actor });
    }
    await upload("Commercial.txt", disclosure);
    return { call, upload };
  }
  return { api, create };
}

function memo(locale, snapshot, workflow = snapshot.workflow) {
  return buildMarkdownMemo(locale, snapshot.workspace, null, snapshot.valuation.output,
    snapshot.diagnostics, workflow, null, snapshot.draft, snapshot.decision);
}

test("Non-binding interest raises a sourced question while a conflicting customer count takes priority", async t => {
  const { create } = await setup(t);
  const { call, upload } = await create("Oakbridge Equipment");
  await call("dd-requests/sync", {});
  await call("dd-risks/import", {});
  const snapshot = await call("memo-snapshot");
  const { workflow, workspace } = snapshot;
  assert.equal(workflow.riskGate.gate, "clear");
  assert.deepEqual(workflow.decisionChecks.map(c => c.code), ["loi"]);
  const [check] = workflow.decisionChecks;
  assert.equal(check.line, "commercial");
  assert.equal(workspace.evidence.find(e => e.id === check.evidenceId)?.quotedText, disclosure);
  assert.equal(check.quote, disclosure.slice(0, -1));
  assert.ok(!workflow.requests.some(r => r.itemKey === check.itemKey));
  for (const lang of languages) {
    const zh = lang === "zh";
    const [first] = rankBriefPriorities(workflow, zh).items;
    assert.equal(first.check.evidenceId, check.evidenceId);
    assert.equal(first.blocking, false);
    assert.equal(first.missing, zh ? check.askZh : check.askEn);
    const draft = memo(lang, snapshot);
    assert.ok(draft.includes(first.missing));
    assert.ok(draft.includes(check.materialTitle));
    const { text } = await call("dd-workflow/founder-request?locale=" + lang);
    assert.ok(!text.includes(first.missing));
  }

  await upload("Deck.txt", "November 2026: 212 customers.");
  await upload("Ledger.txt", "November 2026: 198 customers.");
  const blocked = await call("dd-workflow");
  assert.equal(blocked.riskGate.gate, "blocked");
  const priorities = rankBriefPriorities(blocked, false).items;
  assert.equal(priorities[0].blocking, true);
  assert.equal(priorities[0].id, "conflict:" + blocked.unregisteredConflicts[0].id);
  assert.ok(priorities.findIndex(i => i.id === check.itemKey) > 0);
});

test("Only a deliberate request for this deal publishes the bilingual question, until its source is withdrawn", async t => {
  const { api, create } = await setup(t);
  const { call } = await create("Alder Controls");
  const other = await create("Fir Automation");
  const founder = async lang => (await call("dd-workflow/founder-request?locale=" + lang)).text;
  const [check] = (await call("dd-workflow")).decisionChecks;
  const body = { reviewKey: check.itemKey, priority: "P1", line: "legal",
    title: "Untrusted title", purpose: "Untrusted purpose" };
  const stale = async request => {
    const rejected = await request("dd-requests", body, 409);
    assert.equal(rejected.error, "vc_dd_review_stale");
  };
  // Even an identical sentence in another deal cannot authorise this review key.
  await stale(other.call);
  assert.equal((await other.call("dd-workflow")).requests.length, 0);
  for (const lang of languages) assert.ok(!(await founder(lang)).includes(lang === "zh" ? check.askZh : check.askEn));

  const item = await call("dd-requests", body);
  assert.equal(item.existing, false);
  assert.equal(item.source, "manual");
  assert.equal(item.line, "commercial");
  assert.equal(item.priority, "P0");
  assert.equal(item.titleZh, check.askZh);
  assert.equal(item.titleEn, check.askEn);
  assert.equal(item.purposeZh, check.whyZh);
  assert.equal(item.purposeEn, check.whyEn);
  const again = await call("dd-requests", { ...body, title: "Retry" });
  assert.equal(again.existing, true);
  assert.equal(again.id, item.id);
  const before = await call("memo-snapshot");
  assert.equal(before.workflow.requests.filter(r => r.itemKey === check.itemKey).length, 1);
  const priorities = rankBriefPriorities(before.workflow, false, 100).items;
  assert.equal(priorities.filter(i => i.id === check.itemKey || i.id === item.id).length, 1);
  for (const lang of languages) {
    const ask = lang === "zh" ? check.askZh : check.askEn;
    const text = await founder(lang);
    assert.equal(text.split(ask).length, 2);
    assert.ok(!text.includes("Untrusted"));
    assert.ok(memo(lang, before).includes(ask));
  }

  await api("evidence/" + check.evidenceId + "/disable", { actor, reason: "Superseded commercial disclosure." });
  await stale(call);
  const after = await call("memo-snapshot");
  assert.deepEqual(after.workflow.decisionChecks, []);
  assert.ok(!after.workflow.requests.some(r => r.id === item.id));
  assert.ok(!rankBriefPriorities(after.workflow, false).items.some(i => i.id === check.itemKey));
  for (const lang of languages) {
    // Also cover an older workflow supplied with a newly read workspace.
    for (const text of [await founder(lang), memo(lang, after), memo(lang, after, before.workflow)]) {
      for (const fragment of [check.titleEn, check.titleZh, check.askEn, check.askZh, check.quote]) {
        assert.ok(!text.includes(fragment), "Withdrawn disclosure resurfaced in " + lang + ": " + fragment);
      }
    }
  }
});
