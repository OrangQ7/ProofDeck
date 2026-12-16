import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";
import { humanizeRiskText, reviewTime } from "../apps/vc-web/src/judgment-display.ts";

describe("UK investment committee and founder exports", () => {
  let dir, server;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "proofdeck-uk-memo-"));
    server = await buildServer(dir);
  });
  after(async () => {
    await server?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function request(url, payload) {
    const response = await server.inject({
      url, payload, method: payload ? "POST" : "GET",
      headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": "Analyst" },
    });
    assert.ok(response.statusCode < 300, url + " " + response.body.slice(0, 230));
    return response.json();
  }

  async function exportMemo(root) {
    const [ws, dd, valuation, diagnostics, draft, decision] = await Promise.all([
      "workspace", "dd-workflow", "valuation", "diagnostics", "valuation-draft", "decision-analysis",
    ].map(path => request(root + "/" + path)));
    const markdown = buildMarkdownMemo("en", ws, ws.runs[0] ?? null, valuation.output, diagnostics, dd, null, draft, decision);
    assert.doesNotMatch(markdown, /[\u4e00-\u9fff：；（）【】]|\[object Object\]|undefined/);
    assert.doesNotMatch(markdown, /System Verdict|Score \/ Coverage|Rank \/ Raw|reject\b|total raise is missing|no toxic/i);
    assert.match(markdown, /Generated \| \d{1,2} [A-Z][a-z]{2,3} \d{4}, \d\d:\d\d (?:GMT|BST)/);
    assert.match(markdown, /Source review only/);
    assert.match(markdown, /Valuation range withheld/);
    return { markdown, dd };
  }

  it("distinguishes mandate rules from an investment decision and keeps both PDF citations after the finance upload", async () => {
    const { dealId } = await request("/v1/demo/uk/open", {});
    const root = "/v1/demo/uk/vc/deals/" + dealId;
    const before = await exportMemo(root);
    assert.match(before.markdown, /Brackenfield Systems Ltd/);
    assert.match(before.markdown, /Meets mandate rules/);
    assert.match(before.markdown, /No blockers on record/);
    assert.match(before.markdown, /Reported round\s+3,000,000 GBP/);
    await request(root + "/demo-finance", {});
    const after = await exportMemo(root);
    assert.match(after.markdown, /Blocked \(1 open critical risk\)/);
    assert.match(after.markdown, /GBP 1\.2M\/yr .*Seed p\.2/);
    assert.match(after.markdown, /GBP 900K\/yr .*Finance p\.1/);
    assert.match(after.markdown, /Awaiting review\. Both figures remain on record/);
    assert.doesNotMatch(after.markdown, /No blockers on record/);
  });

  it("keeps imported conflicts in English and separates the founder checklist from the internal memo", async () => {
    const { dealId } = await request("/v1/vc/companies", {
      name: "Alder Quay Ltd", stage: "Seed", sector: "B2B SaaS", geography: "United Kingdom", actor: "Analyst",
    });
    const root = "/v1/vc/deals/" + dealId;
    for (const [filename, value] of [["Deck.md", "1,200,000"], ["Finance.md", "900,000"]]) {
      const text = "Alder Quay Ltd\n\nNovember 2026 ARR: GBP " + value + ".";
      await request(root + "/materials", {
        filename, contentBase64: Buffer.from(text).toString("base64"), uploadedBy: "Analyst",
      });
      await request(root + "/claims/analyze", { actor: "Analyst" });
    }
    await request(root + "/dd-requests/sync", {});
    await request(root + "/dd-risks/import", {});
    const { markdown, dd } = await exportMemo(root);
    assert.match(markdown, /\[CRITICAL\].*ARR \(2026-11\)/);
    assert.match(markdown, /No mitigation recorded/);
    assert.match(humanizeRiskText(dd.risks[0].title, false), /ARR \(2026-11\)/);
    assert.doesNotMatch(humanizeRiskText(dd.risks[0].observation, false), /[\u4e00-\u9fff]/);
    const { text } = await request(root + "/dd-workflow/founder-request?locale=en");
    assert.match(text, /Deck reports GBP 1\.2M\/yr and Finance reports GBP 900K\/yr/);
    assert.match(text, /Please reconcile/);
    assert.match(text, /anonymised/);
    assert.doesNotMatch(text, /[\u4e00-\u9fff：；（）【】]|Blocked|CRITICAL|IC readiness|\. please\b|\bP[012]\b/);
  });

  it("uses London local time with the correct summer and winter offset", () => {
    assert.equal(reviewTime("2026-07-01T23:15:00Z", false), "2 Jul 2026, 00:15 BST");
    assert.equal(reviewTime("2026-12-01T23:15:00Z", false), "1 Dec 2026, 23:15 GMT");
  });

  it("preserves analyst wording and quoted source text", () => {
    const note = "Analyst review of 材料 — verify against the contract.";
    assert.equal(humanizeRiskText(note, false), note);
  });
});
