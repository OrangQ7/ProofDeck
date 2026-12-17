import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

describe("Interactive case and personal pipeline", () => {
  const client = { "x-proofdeck-client": "vc-web" };
  const demo = "/v1/demo";
  let dir, server;
  async function call(url, payload, status = 200, headers = client, method = payload ? "POST" : "GET") {
    const response = await server.inject({ url, method, headers, payload });
    assert.equal(response.statusCode, status, url + " " + response.body.slice(0, 230));
    return response.json();
  }
  const open = () => call(demo + "/open", {});
  const reset = dealId => call(demo + "/reset", { dealId });
  const base = id => demo + "/vc/deals/" + id;
  const personal = () => call("/v1/vc/dashboard");

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "proofdeck-integration-"));
    server = await buildServer(dir);
  });
  after(async () => {
    await server?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  it("starts empty, rejects legacy batch seeding and requires an app request to open the case", async () => {
    assert.deepEqual((await personal()).items, []);
    await call("/v1/vc/seed", {}, 404);
    await call(demo + "/open", {}, 403, {});
    assert.deepEqual((await personal()).items, []);
  });
  it("opens one deal on simultaneous visits and indexes real PDF pages", async () => {
    const [one, two] = await Promise.all([open(), open()]);
    assert.equal(one.dealId, two.dealId);
    const root = base(one.dealId);
    const ws = await call(root + "/workspace");
    assert.equal((await call(demo + "/vc/dashboard")).items.length, 1);
    assert.match(ws.deal.companyName, /DEMO/);
    assert.equal(ws.runs[0].status, "completed");
    assert.equal(ws.deal.fundFit, "pass");
    assert.deepEqual(ws.mrrHistory.map(p => [p.period, p.amount, p.currency]), [
      ["2026-09", 80000, "USD"], ["2026-10", 90000, "USD"], ["2026-11", 100000, "USD"]
    ]);
    const page = await call(demo + "/vc/evidence/" + ws.mrrHistory[1].evidenceId + "/original-page");
    assert.equal(page.pageNo, 2);
    assert.equal(page.pageCount, 3);
    assert.ok(page.png.length > 1000);
    assert.ok(page.lines.some(l => /October 2026 MRR: USD 90,000/.test(l.text)));
    assert.equal(ws.originalTransaction.pre.amount, 12000000);
    assert.equal(ws.originalTransaction.round.amount, 3000000);
    assert.equal(ws.deal.requestedCheckSize, 1500000);
    const val = await call(root + "/valuation");
    assert.equal(val.input.askingPreMoney / val.input.currentArr, 10);
    assert.equal(val.input.investmentAmount / (val.input.askingPreMoney + val.input.roundRaiseAmount), 0.1);
    for (const tool of ["decision-analysis", "waterfall", "forensics"]) await call(root + "/" + tool);
    assert.deepEqual((await personal()).items, []);
  });
  it("keeps both disclosures, an open request and the risk gate in the memo", async () => {
    const root = base((await open()).dealId);
    await Promise.all([1, 2].map(() => call(root + "/demo-finance", {})));
    assert.equal((await call(root + "/materials")).items.length, 2);
    const ws = await call(root + "/workspace");
    assert.deepEqual(ws.conflicts.map(c => [c.metricKey, c.periodLabel]), [["arr", "2026-11"]]);
    assert.deepEqual(ws.conflicts[0].members.map(m => m.normalizedValueNumeric).sort((a,b) => a-b), [900000,1200000]);
    const val = await call(root + "/valuation");
    assert.equal(val.input.arrBasis.kind, "unverified_conflict");
    const dd = await call(root + "/dd-workflow");
    assert.equal(dd.riskGate.gate, "blocked");
    assert.equal(dd.requests.filter(item => item.source === "conflict").length, 1);
    const memo = buildMarkdownMemo("en", ws, ws.runs[0], val.output, null, dd);
    assert.match(memo, /DEMO/);
    assert.match(memo, /blocked/i);
    assert.match(memo, /900,000|900K/i);
    assert.match(memo, /1,200,000|1\.2M/i);
    assert.doesNotMatch(memo, /vUSD\/|local-parser|ic_note|Rank.*50\.0/);
  });
  it("isolates even a namesake company and rejects importing renamed demo files into the personal workspace", async () => {
    const {dealId} = await open();
    const {companyName} = (await call(base(dealId)+"/workspace")).deal;
    const real = await call("/v1/vc/companies", {name:companyName,stage:"Seed",actor:"Test"}, 201);
    await call(base(real.dealId)+"/workspace", undefined, 404);
    await call("/v1/vc/deals/"+dealId+"/workspace", undefined, 404);
    for (const file of ["Chengchuan-Seed.pdf", "Chengchuan-Finance.pdf"]) {
      const payload = { filename:"renamed.pdf", contentBase64:(await readFile(new URL("../examples/"+file, import.meta.url))).toString("base64") };
      await call("/v1/vc/imports/profile-preview",payload,409);
      await call("/v1/vc/deals/"+real.dealId+"/materials",{...payload, uploadedBy:"Test"},409);
    }
    await call("/v1/vc/deals/"+real.dealId+"/materials", {
      filename:"subscription.txt",contentBase64:Buffer.from("October 2026 MRR: USD 42,000.").toString("base64"),uploadedBy:"Test"
    }, 201);
    await call("/v1/vc/deals/"+real.dealId+"/claims/analyze",{actor:"Test"},201);
    const own = await personal();
    assert.equal(own.items.length, 1);
    const resetDeal = await reset(dealId);
    assert.notEqual(resetDeal.dealId, dealId);
    assert.deepEqual(await personal(), own);
    assert.equal((await call("/v1/vc/deals/"+real.dealId+"/materials")).items[0].title, "subscription.txt");
    assert.equal((await call(base(resetDeal.dealId)+"/materials")).items.length, 1);
    assert.deepEqual((await call(base(resetDeal.dealId)+"/workspace")).conflicts, []);
    await call(demo + "/reset",{dealId},409);
    assert.equal((await open()).dealId, resetDeal.dealId);
  });
  it("keeps intake, external DD, credentials and extra companies out of the demo", async () => {
    const root = base((await open()).dealId);
    await call(demo+"/vc/companies",{name:"Extra",stage:"Seed",actor:"Test"},403);
    await call(demo+"/vc/intake/wechat/files",undefined,403);
    await call(root+"/external-dd",{},403);
    await call(demo+"/vc/runtime-config",{provider:"local"},403,client,"PUT");
    assert.equal((await call(demo+"/vc/runtime-config")).hasApiKey,false);
  });
  it("supports zero-CLI custom local watch folders and validated Feishu group webhooks", async () => {
    const watchDir = await mkdtemp(join(tmpdir(), "proofdeck-watch-"));
    try {
      const sampleFile = join(watchDir, "NovaCloud_BP.md");
      await writeFile(sampleFile, "# NovaCloud\nSeed round raising $2M.\nARR is $480,000 in 2026.\n", "utf8");
      const saved = await call("/v1/vc/intake/wechat/roots", { customRoots: [watchDir] });
      assert.ok(saved.customRoots.includes(watchDir));
      const listed = await call("/v1/vc/intake/wechat/files?limit=100");
      assert.ok(listed.items.some((item) => item.fullPath === sampleFile));
      const imported = await call("/v1/vc/intake/wechat/import", { fullPath: sampleFile, autoScreen: false, actor: "Test" }, 201);
      assert.equal(imported.companyName, "NovaCloud");

      // Feishu webhook validation rejects arbitrary non-Feishu hosts (SSRF guard) and accepts official Feishu/Lark hook URLs
      await call("/v1/vc/intake/feishu/webhook", { webhookUrl: "https://evil.example/hook/12345678" }, 400);
      const hookUrl = "https://open.feishu.cn/open-apis/bot/v2/hook/12345678-abcd-efgh";
      const status = await call("/v1/vc/intake/feishu/webhook", { webhookUrl: hookUrl });
      assert.equal(status.webhookConfigured, true);
      assert.equal(typeof status.cliAvailable, "boolean");
      assert.ok(status.webhookMasked && status.webhookMasked.startsWith("https://open.feishu.cn/"));
      const cleared = await call("/v1/vc/intake/feishu/webhook", { webhookUrl: null });
      assert.equal(cleared.webhookConfigured, false);
    } finally {
      await rm(watchDir, { recursive: true, force: true });
    }
  });

  it("keeps real same-period differences, ignores growth and resyncs a single founder request", async () => {
    const deal = await call("/v1/vc/companies", {name:"列示精度测试",stage:"Seed",actor:"Test"}, 201);
    const root = "/v1/vc/deals/" + deal.dealId;
    const add = async (filename, text) => {
      await call(root+"/materials", {filename,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:"Test"},201);
      await call(root+"/claims/analyze",{actor:"Test"},201);
    };
    await add("first.md","2025 年营业收⼊ 3.93 亿元\n\nEmployees 100 December 2025\n\nSeries E Sep 2024 $20M");
    await add("second.md","2025 年营收 3.92 亿元\n\n410 total employees May 2026\n\nSeries D Sep 2024 $10M");
    const state = await call(root+"/workspace");
    assert.deepEqual(state.conflicts.map(c => c.metricKey), ["revenue"]);
    await call(root+"/dd-requests/sync",{},200);
    const repeated = await call(root+"/dd-requests/sync",{},200);
    assert.equal(repeated.added, 0);
    const {text} = await call(root+"/dd-workflow/founder-request?locale=zh");
    assert.equal(text.split("在材料中存在差异").length, 2);
    assert.match(text,/3\.93亿/);
    assert.match(text,/3\.92亿/);
  });

  it("retains independent current metrics when sales are disputed and rejects ungrounded headline figures", async () => {
    const deal = await call("/v1/vc/companies", {name:"Operating metrics",stage:"Series C",actor:"Test"},201);
    const root = "/v1/vc/deals/" + deal.dealId;
    for (const [filename,text] of [
      ["report.md", "2024 年营业收入 3.93 亿元\n\n2024 年毛利率 44.22%\n\n2025 年营业收入 16.99 亿元\n\n2025 年毛利率 60.13%\n\nFortune 500 customers nearly doubled."],
      ["comments.md", "2025 年营业收入 17.08 亿元\n\n融资时有 16 家机构入场。\n\nMaintaining non-GAAP subscription gross margins above 80%."],
    ]) {
      await call(root+"/materials", {filename,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:"Test"},201);
      await call(root+"/claims/analyze",{actor:"Test"},201);
    }
    const w = await call(root+"/workspace");
    assert.deepEqual(w.conflicts.map(c => c.metricKey), ["revenue"]);
    assert.deepEqual(w.filingFacts.map(f => [f.metric,f.period,f.amount]), [["gross_margin","2025",60.13]]);
    assert.match(w.evidence.find(e => e.id===w.filingFacts[0].evidenceId).quotedText, /60\.13%/);
    assert.equal(w.operatingFacts.some(f => ["gross_margin","customer_count","revenue"].includes(f.metric)),false);
  });

  it("shows the newer standalone quarter even when an older YTD report is imported last", async () => {
    const deal = await call("/v1/vc/companies",{name:"Comparative fiscal quarters",stage:"Seed",actor:"Test"},201);
    const root = "/v1/vc/deals/" + deal.dealId;
    for (const [filename, lines] of [
      ["later.txt",["Three Months Ended","December 28,","2024","December 30,","2023","Total net sales 125 110","Net income 20 15"]],
      ["earlier.txt",["Three Months Ended Nine Months Ended","June 29,","2024","June 30,","2023","Total net sales 90 80 290 250","Net income 18 12 68 55"]],
    ]) {
      const text = ["CONDENSED CONSOLIDATED STATEMENTS OF OPERATIONS","(In millions of USD)",...lines].join("\n\n");
      await call(root+"/materials",{filename,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:"Test"},201);
      await call(root+"/claims/analyze",{actor:"Test"},201);
    }
    const state = await call(root+"/workspace");
    assert.deepEqual(state.filingFacts.map(f => [f.period,f.amount]),[["2024-12-3M",125000000],["2024-12-3M",20000000]]);
    assert.equal((await call(root+"/valuation")).input.arrBasis.kind, "assumption");
  });

  it("cites the announced round in the original currency without importing a post-money valuation or assuming FX", async () => {
    const announcement = "# North AI raises 1.7B€ for research\n\nWe are announcing a Series C funding round of 1.7B€ at a 11.7B€ post-money valuation.";
    const profile = await call("/v1/vc/imports/profile-preview",{filename:"round.md",contentBase64:Buffer.from(announcement).toString("base64")});
    assert.deepEqual(profile.roundSize,{amount:1700000000,currency:"EUR"});
    const {dealId} = await call("/v1/vc/companies",{name:profile.name,stage:profile.stage,actor:"Test"},201);
    const root = "/v1/vc/deals/"+dealId;
    const add = async (filename, text) => {
      await call(root+"/materials",{filename,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:"Test"},201);
      await call(root+"/claims/analyze",{actor:"Test"},201);
      return call(root+"/workspace");
    };
    const state = await add("round.md",announcement);
    const evidence = state.evidence.find(e=>e.quotedText.includes("funding round of"));
    assert.deepEqual(state.originalTransaction,{round:{...profile.roundSize,evidenceId:evidence.id}});
    const val = await call(root+"/valuation");
    assert.equal(val.input.currency,"USD");
    assert.equal(val.input.transactionSources.roundRaiseAmount.kind,"assumption");
    assert.equal(val.input.transactionSources.askingPreMoney.kind,"assumption");
    const memo = buildMarkdownMemo("en",state,null,val.output);
    assert.match(memo,/Reported round\s+1,700,000,000 EUR · round\.md · \d+/);
    assert.doesNotMatch(memo,/11,700,000,000|1,700,000,000 USD|USD 1700M|Reported pre-money/);
    const history = await add("context.md", [
      "We are announcing a Series B funding round of €90M.",
      "We are announcing a Series C round of over €300M.",
      "We are announcing a Series C round of €300M–€350M.",
      "We are announcing a Series C round of €300M+.",
      "We are announcing a Series C round at a €650M post-money valuation.",
      "Another startup announces a €900M Series C funding round.",
    ].join("\n\n"));
    assert.deepEqual(history.originalTransaction,state.originalTransaction);
    const disputed = await add("revision.md","We are announcing a Series C funding round of 1.8B€.");
    assert.deepEqual(disputed.originalTransaction,{});
  });

  it("links the selected series even when a later announcement is in the same document", async () => {
    const {dealId} = await call("/v1/vc/companies",{name:"Code Studio",stage:"Series B",actor:"Test"},201);
    const root = "/v1/vc/deals/"+dealId;
    const text = [
      "To help us get there, we’re announcing today that we’ve raised $105m in Series B funding from our investors.",
      "Today, we’re pleased to announce a new round of financing: our Series D of $2.3B at a $29.3B post-money valuation.",
    ].join("\n\n");
    await call(root+"/materials",{filename:"updates.md",contentBase64:Buffer.from(text).toString("base64"),uploadedBy:"Test"},201);
    await call(root+"/claims/analyze",{actor:"Test"},201);
    const state = await call(root+"/workspace");
    const source = state.evidence.find(e=>e.quotedText.includes("Series B"));
    assert.deepEqual(state.originalTransaction,{round:{amount:105000000,currency:"USD",evidenceId:source.id}});
  });

  it("keeps a corrected document in the failed slot and avoids counting prior evidence twice", async () => {
    const {dealId} = await call("/v1/vc/companies",{name:"Replacement workflow",stage:"Series E",actor:"Test"},201);
    const root = "/v1/vc/deals/"+dealId;
    const send=(filename,content,materialId,status=201)=>call(root+"/materials",{
      filename,contentBase64:Buffer.from(content).toString("base64"),uploadedBy:"Test",materialId
    },status);
    const first = await send("source.txt","Recurring revenue was not disclosed.");
    const failed = await send("empty.txt","  \n  ");
    assert.equal(failed.processingStatus,"failed");
    await send("again.txt","Recurring revenue was not disclosed.",failed.id,409);
    const corrected=await send("corrected.txt","The full contract is under review.",failed.id);
    assert.equal(corrected.processingStatus,"ready");
    assert.equal(corrected.id,failed.id);
    assert.equal(corrected.currentVersion,2);
    const files=(await call(root+"/materials")).items;
    assert.equal(files.length,2);
    assert.ok(files.some(f=>f.id===first.id&&f.currentVersion===1));
    assert.equal((await send("another-name.txt","The full contract is under review.")).duplicate,true);
    const state=await call(root+"/workspace");
    const warning="Unreadable originals: 1";
    const memo=buildMarkdownMemo("en",state,null,null,null,null,null,null,null,warning);
    assert.ok(memo.includes(warning));
    assert.ok(!buildMarkdownMemo("en",state,null).includes(warning));
  });
});
