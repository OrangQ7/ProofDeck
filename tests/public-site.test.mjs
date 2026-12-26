import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeSamples } from "../scripts/public-samples.mjs";
import { caseRequest } from "../apps/vc-web-blue/src/site-api.ts";
import { compareFiles, memo, question } from "../apps/vc-web-blue/src/file-check.ts";
import { siteLocale } from "../apps/vc-web-blue/src/sample.ts";

test("Public locale respects explicit choices before the browser language", () => {
  for (const [path, language, expected] of [
    ["/", "zh-Hant", "zh"], ["/", "fr", "en"], ["/cn", "en-US", "zh"], ["/en", "zh", "en"],
    ["/?sample=uk", "zh", "en"], ["/?sample=cn", "en", "zh"], ["/en?lang=zh", "en", "zh"],
  ]) assert.equal(siteLocale(new URL(path, "https://example.test"), language), expected, path);
});

test("Both public workspaces support isolated edits, requests and finance", async t => {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-site-test-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  await writeSamples(dir);
  for (const [region, locale, currency] of [["cn", "zh", "USD"], ["uk", "en", "GBP"]]) {
    await t.test(region, async () => {
      const snapshot = JSON.parse(await readFile(join(dir, region + ".json"), "utf8"));
      const base = "/v1/vc/deals/" + snapshot.dealId + "/";
      const call = (path, method = "GET", data) => caseRequest(snapshot, path.startsWith("/") ? path : base + path,
        { method, body: JSON.stringify(data) });
      assert.equal((await call("/v1/demo/open", "POST")).dealId, snapshot.dealId);
      assert.equal((await call("/v1/vc/dashboard")).items[0].id, snapshot.dealId);
      assert.equal((await call("/v1/vc/runtime-config")).hasApiKey, false);
      const ws = await call("workspace");
      assert.ok(ws.conflicts.some(c => c.metricKey === "arr" && c.normalizedUnit === currency + "/year"));
      const before = await call("dd-workflow");
      const founder = () => call("dd-workflow/founder-request?locale=" + locale);
      const title = locale === "zh" ? "请提供逐周签约台账" : "Please share the weekly contract register";
      const request = await call("dd-requests", "POST", { line: "financial", title, purpose: "internal only" });
      const exported = (await founder()).text;
      assert.ok(exported.includes(title) && !exported.includes("internal only"));
      assert.ok(!before.requests.some(r => r.id === request.id), "GET responses must stay detached");
      const patch = body => call("/v1/vc/dd-requests/" + request.id, "PATCH", body);
      await assert.rejects(patch({ status: "verified" }));
      await patch({ status: "received", materialId: before.materials[0].id });
      assert.ok(!(await founder()).text.includes(title));
      assert.deepEqual((await call("dd-workflow")).riskGate, before.riskGate);

      const { version } = await call("valuation");
      const edit = { askingPreMoney: 20, roundRaiseAmount: 4, investmentAmount: 2, expectedVersion: version };
      const saved = await call("valuation", "PUT", edit);
      assert.equal(saved.output.askingPostMoney, 24);
      assert.equal(saved.output.reverseAsk.ownershipAtAskPct, 8.33);
      assert.equal((await call("waterfall")).output.headlinePostMoney, 24);
      await assert.rejects(call("valuation", "PUT", { ...edit, askingPreMoney: 21 }));
      assert.equal((await call("valuation")).version, saved.version);
    });
  }
});

const doc = (name, text) => ({ name, size: text.length, rows: [{ location: "p.2", text }] });
test("Comparable cross-document figures, edited questions and sources reach the memo", () => {
  for (const zh of [true, false]) {
    const files = [
      doc("Deck.pdf", zh ? "2026年11月 ARR 为 120 万美元" : "November 2026 ARR: GBP 1,200,000"),
      doc("Finance.pdf", zh ? "2026年11月 ARR 为 90 万美元" : "November 2026 ARR: GBP 900,000"),
    ];
    const checks = compareFiles(files, zh);
    const gaps = checks.filter(g => g.gap);
    assert.equal(gaps.length, 1);
    assert.deepEqual(gaps[0].figures.map(f => f.value), [1200000, 900000]);
    const edited = zh ? "请逐户解释差额" : "Reconcile each account";
    const note = zh ? "尚未完成核对" : "Review pending";
    const output = memo(files, checks, { [gaps[0].key]: edited }, note, zh);
    assert.ok(output.includes(edited) && output.includes(note) && !output.includes(question(gaps[0], zh)));
    for (const file of files) assert.ok(output.includes(file.name + " · p.2") && output.includes(file.rows[0].text));
  }
});

test("Different periods, currencies or two lines in one document never create a cross-file gap", () => {
  const deck = doc("Deck.pdf", "November 2026 ARR: GBP 1,200,000");
  for (const other of [doc("Finance.pdf", "October 2026 ARR: GBP 900,000"),
    doc("Finance.pdf", "November 2026 ARR: USD 900,000"), doc("Deck.pdf", "November 2026 ARR: GBP 900,000")]) {
    const checks = compareFiles([deck, other], false);
    assert.equal(checks.flatMap(g => g.figures).length, 2);
    assert.ok(checks.every(g => !g.gap));
  }
});
