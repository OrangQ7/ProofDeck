// Materialise only the two built-in fictional cases. No listening socket or live workspace.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";

const shared = [
  "dashboard", "runtime-config", "workspace", "fund-settings", "portfolio-simulator", "memories",
  ...["candidate", "reviewed", "approved", "rejected", "superseded"].map(s => "memories?status=" + s),
];
const perDeal = [
  "workspace", "materials", "screening-runs", "dd-checklist", "notes", "valuation", "diagnostics",
  "dd-workflow", "dd-workflow/founder-request", "dd-workflow/founder-request?locale=zh",
  "dd-workflow/founder-request?locale=en", "valuation-draft", "waterfall", "forensics",
  "decision-analysis", "follow-up", "overview", "memo-snapshot", "timeline", "evidence",
  "claim-intelligence", "fund-fit", "reports", "similar-memories", "decision-overrides",
];

// Fail closed if a future API change adds a credential or a local path to a public response.
function publicJSON(data) {
  return JSON.stringify(data, (key, value) => {
    if (/^(api[_-]?key|access[_-]?token|token|secret|password|authorization|cookie|fullPath|storagePath|filePath|localPath)$/i.test(key)) {
      throw new Error("Unexpected private field in sample: " + key);
    }
    if (typeof value === "string" &&
        /(?:[a-z]:[\\/]|\\\\|file:\/\/|\/(?:tmp|private|home|Users|var|vercel|root|workspace)\/|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{15,}|\bBearer\s+[\w.-]{10,}|-----BEGIN .*PRIVATE KEY)/i.test(value)) {
      throw new Error("Unexpected private value in sample field: " + key);
    }
    return value;
  });
}

async function collect(server, region) {
  const uk = region === "uk";
  const prefix = uk ? "/v1/demo/uk" : "/v1/demo";
  const headers = { "x-proofdeck-client": "vc-web" };
  const token = process.env.PROOFDECK_API_TOKEN?.trim();
  if (token) headers["x-proofdeck-token"] = token;
  async function request(path, method = "GET") {
    const response = await server.inject({
      url: prefix + path, method, headers, ...(method === "POST" ? { payload: {} } : {}),
    });
    assert.equal(response.statusCode, 200, region + " " + method + " " + path + " failed: HTTP " + response.statusCode);
    return response;
  }
  const { dealId } = (await request("/open", "POST")).json();
  assert.match(dealId, /^[a-f0-9-]{36}$/i);
  const root = "/vc/deals/" + dealId;
  const finance = (await request(root + "/demo-finance", "POST")).json();
  assert.equal(finance.open, true, region + " sample has no ARR conflict");

  const routes = {};
  async function get(path) {
    const response = await request(path);
    assert.match(response.headers["content-type"], /^application\/json/, "Expected JSON for " + path);
    routes["/v1" + path] = response.json();
  }
  for (const key of shared) await get("/vc/" + key);
  await get(root);
  for (const key of perDeal) await get(root + "/" + key);
  await get("/vc/memories?dealId=" + dealId);
  for (const { id } of routes["/v1/vc/memories"].items) await get("/vc/memories/" + id);
  for (const { id } of routes["/v1" + root + "/screening-runs"].items) {
    await get("/vc/screening-runs/" + id);
    await get("/vc/screening-runs/" + id + "/reviews");
  }
  const cfg = routes["/v1/vc/runtime-config"];
  assert.ok(cfg.provider === "local" && cfg.hasApiKey === false && cfg.baseUrl === "", "Expected offline demo");
  const { items } = routes["/v1/vc/dashboard"];
  assert.deepEqual(items.map(item => item.id), [dealId], "Unexpected deals in " + region + " sample");
  const example = uk ? "Brackenfield" : "Chengchuan";
  const materials = routes["/v1" + root + "/materials"].items;
  assert.deepEqual(materials.map(m => m.title).sort(), [example + "-Finance.pdf", example + "-Seed.pdf"]);
  assert.ok(materials.every(m => m.processingStatus === "ready"), "Incomplete demo materials");
  const ws = routes["/v1" + root + "/workspace"];
  const arr = ws.conflicts.find(c => c.metricKey === "arr");
  assert.equal(arr?.normalizedUnit, uk ? "GBP/year" : "USD/year");
  assert.deepEqual(arr.members.map(m => m.normalizedValueNumeric).sort((a, b) => a - b), [900000, 1200000]);
  assert.deepEqual(routes["/v1" + root + "/overview"].failed, [], "Incomplete sample overview");
  for (const lang of ["en", "zh"]) {
    assert.ok(routes["/v1" + root + "/dd-workflow/founder-request?locale=" + lang].text.trim(), "Missing founder request");
  }
  // Compute the result of the two optional user actions only after capturing the initial state.
  await request(root + "/dd-requests/sync", "POST");
  await request(root + "/dd-risks/import", "POST");
  const { requests, risks, evidenceLabels } = (await request(root + "/dd-workflow")).json();
  routes["/v1" + root + "/suggestions"] = { requests, risks, evidenceLabels };

  let template;
  if (!uk) {
    const res = await request("/vc/valuation-template.xlsx");
    assert.match(res.headers["content-type"], /^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
    template = res.rawPayload;
    assert.equal(template.readUInt32LE(0), 0x04034b50, "Invalid valuation workbook");
  }
  return { dealId, json: publicJSON({ dealId, routes }), template };
}

export async function writeSamples(outDir) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-public-"));
  let server;
  try {
    server = await buildServer(dir, false, true);
    const cn = await collect(server, "cn");
    const uk = await collect(server, "uk");
    assert.ok(!cn.json.includes(uk.dealId) && !uk.json.includes(cn.dealId), "Demo data crossed workspaces");
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, "cn.json"), cn.json);
    await writeFile(join(outDir, "uk.json"), uk.json);
    await writeFile(join(outDir, "valuation-template.xlsx"), cn.template);
  } finally {
    try { await server?.close(); }
    finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
  }
}
