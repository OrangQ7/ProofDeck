// Build the offline case from an isolated run of the same importer and memo used by the app.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { contentHashOf } from "../apps/gateway/src/modules/files/storage.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const seed = "Brackenfield-Seed.pdf";
const finance = "Brackenfield-Finance.pdf";
const uk = "/v1/demo/uk";

async function collect(server) {
  const token = process.env.PROOFDECK_API_TOKEN?.trim();
  const headers = { "x-proofdeck-client": "vc-web", ...(token && { "x-proofdeck-token": token }) };
  async function request(path, payload) {
    const response = await server.inject({
      url: uk + path, method: payload ? "POST" : "GET", headers, payload,
    });
    assert.equal(response.statusCode, 200, path + " " + response.body.slice(0, 180));
    return response.json();
  }

  const { dealId } = await request("/open", {});
  const root = "/vc/deals/" + dealId;
  const initial = await request(root + "/workspace");
  assert.equal(initial.conflicts.length, 0);
  assert.equal(initial.deal.fundFit, "pass");
  await request(root + "/demo-finance", {});
  const [ws, dd, valuation, diagnostics, draft, decision, materials] = await Promise.all([
    "workspace", "dd-workflow", "valuation", "diagnostics", "valuation-draft", "decision-analysis", "materials",
  ].map(path => request(root + "/" + path)));

  const { companyName: company, requestedCheckSize: cheque } = ws.deal;
  const { pre: preMoney, round } = ws.originalTransaction;
  assert.equal(company, "Brackenfield Systems Ltd");
  assert.equal(ws.runs[0]?.status, "completed");
  assert.equal(preMoney.currency, "GBP");
  assert.equal(round.currency, "GBP");
  const pre = preMoney.amount, raise = round.amount;
  assert.deepEqual([pre, raise, cheque], [12_000_000, 3_000_000, 1_500_000]);
  assert.deepEqual(ws.mrrHistory.map(p => [p.period, p.currency, p.amount]), [
    ["2026-09", "GBP", 80_000], ["2026-10", "GBP", 90_000], ["2026-11", "GBP", 100_000],
  ]);
  const mrr = ws.mrrHistory.map(p => p.amount);

  assert.equal(ws.conflicts.length, 1);
  const [conflict] = ws.conflicts;
  assert.deepEqual([conflict.metricKey, conflict.normalizedUnit, conflict.periodLabel], ["arr", "GBP/year", "2026-11"]);
  assert.equal(dd.riskGate.gate, "blocked");
  // Attribute each figure by its cited document, independently of extraction order.
  const [reported, matched] = [seed, finance].map(title => {
    const figures = conflict.members.filter(m => m.evidence.some(e => e.materialTitle === title));
    assert.equal(figures.length, 1, title);
    return figures[0].normalizedValueNumeric;
  });
  assert.deepEqual([reported, matched], [1_200_000, 900_000]);
  assert.equal(mrr.at(-1) * 12, reported);

  const pages = [], docs = [];
  assert.equal(materials.items.length, 2);
  for (const [title, count] of [[seed, 3], [finance, 1]]) {
    const material = materials.items.find(m => m.title === title);
    assert.equal(material?.processingStatus, "ready", title);
    // Check the original bytes against the imported version before packaging them.
    const pdf = await readFile(new URL("../examples/" + title, import.meta.url));
    assert.equal(contentHashOf(pdf), material.contentHash, title);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    docs.push(pdf.toString("base64"));
    for (let number = 1; number <= count; number++) {
      const citation = ws.evidence.find(e => !e.disabledAt && e.materialId === material.id &&
        e.locationType === "page" && Number(e.locationValue) === number);
      assert.ok(citation, title + " p." + number);
      const page = await request("/vc/evidence/" + citation.id + "/original-page");
      assert.deepEqual([page.pageNo, page.pageCount], [number, count]);
      assert.match(page.png, /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/);
      pages.push(page.png);
    }
  }

  const memo = buildMarkdownMemo("en", ws, ws.runs[0], valuation.output, diagnostics, dd, null, draft, decision);
  assert.ok(memo.includes(company));
  assert.match(memo, /Blocked \(1 open critical risk\)/);
  assert.match(memo, /GBP 1\.2M\/yr .*Seed p\.2/);
  assert.match(memo, /GBP 900K\/yr .*Finance p\.1/);
  assert.doesNotMatch(memo, /[\u4e00-\u9fff：；（）【】]|System Verdict|\[object Object\]|undefined/);
  return { company, mrr, pre, raise, cheque, reported, matched, pages, docs, memo };
}

async function buildData() {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-uk-share-"));
  let server;
  try {
    server = await buildServer(dir, true);
    return await collect(server);
  } finally {
    try { await server?.close(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
}

const template = await readFile(new URL("./uk-case.html", import.meta.url), "utf8");
const slot = "__PROOFDECK_DATA__";
assert.equal(template.split(slot).length, 2, "Expected one data placeholder in uk-case.html");
const output = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../ProofDeck-Demo.html", import.meta.url));
const data = await buildData();
const json = JSON.stringify({...data,memo:undefined}).replaceAll("<", "\\u003c");
await mkdir(dirname(output), { recursive: true });
await writeFile(output, template.replace(slot, () => json), "utf8");
console.log("Created " + output);
