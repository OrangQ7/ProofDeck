import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { LocalInbox } from "../apps/gateway/src/modules/vc-screening/local-inbox.ts";
import { findLarkCli } from "../apps/gateway/src/modules/vc-screening/intake-service.ts";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-inbox-"));
  const [data, home, folder] = ["data", "home", "Deal inbox 甲"].map(name => join(dir, name));
  for (const path of [data, home, folder]) await mkdir(path);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, data, home, folder, inbox: new LocalInbox(data, home) };
}

const seed = "公司名称：云桥协作\n融资阶段：Seed\n2026 年 10 月 MRR 为 USD 80,000。\n";
test("Windows and macOS attachment layouts work without wx-cli; chat media is excluded", async t => {
  const { home, inbox } = await fixture(t);
  const mac = "Library/Containers/com.tencent.xinWeChat/Data";
  const legacy = mac + "/Library/Application Support/com.tencent.xinWeChat/2.0b4.0.9/acct/Message/MessageTemp/chat";
  const paths = [
    "Documents/xwechat_files/a/msg/file/2026-11",
    "Documents/WeChat Files/b/FileStorage/File/2026-10",
    mac + "/Documents/xwechat_files/c/msg/file/2026-12",
    legacy + "/File", legacy + "/Image",
  ];
  for (const [i, path] of paths.entries()) {
    const dir = join(home, path);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, i + ".TXT"), seed);
  }
  const result = await inbox.list();
  assert.equal(result.roots.length, 4);
  assert.deepEqual(result.items.map(i => i.name).sort(), ["0.TXT","1.TXT","2.TXT","3.TXT"]);
  for (const file of result.items) assert.equal((await inbox.read(file.fullPath)).toString(), seed);
});

test("one persistent custom folder, refresh, missing drive, validation and reset", async t => {
  const { dir, home, data, folder, inbox } = await fixture(t);
  const auto = join(home, "Documents/xwechat_files/a/msg/file");
  await mkdir(auto, { recursive: true });
  await writeFile(join(auto, "private.txt"), seed);
  await inbox.configure(['"' + folder + '"']);
  const reloaded = new LocalInbox(data, home);
  assert.equal((await reloaded.list()).items.length, 0);
  await writeFile(join(folder, "new.md"), seed);
  assert.equal((await reloaded.list()).items[0].name, "new.md");
  for (const bad of [data, home, dir, ".", "", join(folder,"new.md"), join(dir,"missing")]) {
    await assert.rejects(inbox.configure([bad]), /invalid_folder/);
  }
  assert.equal((await inbox.list()).items[0].name, "new.md");
  await rm(folder, { recursive: true });
  const res = await reloaded.list();
  assert.ok(res.unavailable);
  assert.deepEqual(res.items, []);
  await reloaded.configure([]);
  assert.equal((await inbox.list()).items[0].name, "private.txt");
});

test("imports recheck file type, location, size, folder changes and hidden files", async t => {
  const { folder, home, inbox } = await fixture(t);
  for (const name of ["deck.txt","~$draft.xlsx",".internal.md","skip.exe","empty.pdf"]) {
    await writeFile(join(folder, name), name === "empty.pdf" ? "" : seed);
  }
  const outside = join(home, "outside.txt");
  await writeFile(outside, seed);
  await inbox.configure([folder]);
  assert.deepEqual((await inbox.list()).items.map(i => i.name), ["deck.txt"]);
  for (const path of [outside, folder + sep + ".." + sep + "home" + sep + "outside.txt", ...["skip.exe","~$draft.xlsx","empty.pdf",".internal.md"].map(n => join(folder,n))]) {
    await assert.rejects(inbox.read(path), /path_not_allowed/);
  }
  await inbox.configure([]);
  await assert.rejects(inbox.read(join(folder, "deck.txt")), /path_not_allowed/);
});

test("links to folders outside the selected directory are neither listed nor imported", async t => {
  const { home, folder, inbox } = await fixture(t);
  await inbox.configure([folder]);
  await writeFile(join(home, "outside.txt"), seed);
  try {
    await symlink(home, join(folder, "linked"), process.platform === "win32" ? "junction" : "dir");
  } catch (e) {
    if (e.code === "EPERM" || e.code === "ENOTSUP") return t.skip("The host does not allow creating a directory link");
    throw e;
  }
  assert.deepEqual((await inbox.list()).items, []);
  await assert.rejects(inbox.read(join(folder,"linked","outside.txt")), /path_not_allowed/);
});

test("recent files remain visible past 500 older attachments", async t => {
  const { folder, inbox } = await fixture(t);
  await inbox.configure([folder]);
  for (let i=0;i<505;i++) await writeFile(join(folder, "z-old-" + i + ".csv"), "a,b");
  const latest = join(folder,"a-new.csv");
  await writeFile(latest,"x,y");
  await utimes(latest, 2200000000, 2200000000);
  const result = await inbox.list(1);
  assert.ok(result.truncated);
  assert.equal(result.items[0].name,"a-new.csv");
});

test("Feishu without a CLI is unavailable and never starts a listener", async t => {
  const { data, folder } = await fixture(t);
  assert.equal(findLarkCli(folder), null);
  const oldPath = process.env.PATH;
  const app = await buildServer(data);
  try {
    process.env.PATH = folder;
    const res = await app.inject({ method: "POST", url: "/v1/vc/intake/feishu/start", payload: {}, headers: {"x-proofdeck-client":"vc-web"} });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().cliAvailable, false);
    assert.equal(res.json().running, false);
  } finally {
    process.env.PATH = oldPath;
    await app.close();
  }
});

test("inbox routes enforce client and demo boundaries, deduplicate, and separate commands from questions", async t => {
  const { data, folder } = await fixture(t);
  const app = await buildServer(data);
  const client = { "x-proofdeck-client": "vc-web" };
  const wx = "/v1/vc/intake/wechat/";
  const call = async (url, method="GET", payload, status=200, headers=client) => {
    const res = await app.inject({url,method,payload,headers});
    assert.equal(res.statusCode, status, url+" "+res.body.slice(0,140));
    return res.json();
  };
  try {
    await call(wx+"roots","POST",{customRoots:[folder]},403,{});
    await call("/v1/demo/open","POST",{});
    await call("/v1/demo/vc/intake/wechat/roots","POST",{customRoots:[folder]},403);
    await call(wx+"roots","POST",{customRoots:[folder]});
    await call(wx+"roots","POST",{customRoots:["."]},400);
    assert.equal((await call(wx+"files")).items.length,0);
    const path = join(folder,"Bridge.txt");
    await writeFile(path,seed);
    const fullPath = (await call(wx+"files")).items[0].fullPath;
    const a = await call(wx+"import","POST",{fullPath},201);
    const b = await call(wx+"import","POST",{fullPath},201);
    assert.equal(a.dealId, b.dealId);
    assert.equal(a.digest.score,null);
    assert.ok(a.screeningRunId);
    assert.equal((await call("/v1/vc/dashboard")).items.length,1);
    const propose = instruction => call("/v1/vc/copilot/propose","POST",{instruction,dealIds:[a.dealId],locale:"zh"});
    assert.deepEqual((await propose("请分析该公司的竞争优势与主要风险")).proposals, []);
    const note = (await propose("添加项目备注：下周核对合同")).proposals[0];
    assert.equal(note.payload.text, "下周核对合同");
    await call(wx+"roots","POST",{customRoots:[]});
  } finally { await app.close(); }
});

test("quick triage accepts large uploads and doesn't invent a Seed round or score for filings", async t => {
  const { data } = await fixture(t);
  const app = await buildServer(data);
  try {
    for (const [filename,text] of [["Public.txt","公司名称：上市样本\n融资阶段：已上市\n"],["Unknown.txt","公司名称：尚待确认\n"]]) {
      const payload = {filename,contentBase64:Buffer.from(text + " ".repeat(1100000)).toString("base64")};
      const res = await app.inject({method:"POST",url:"/v1/vc/intake/quick-triage",payload,headers:{"x-proofdeck-client":"vc-web"}});
      assert.equal(res.statusCode,201,res.body.slice(0,110));
      const {digest,screeningRunId} = res.json();
      assert.equal(screeningRunId,null);
      assert.equal(digest.coverage,null);
      assert.equal(digest.score,null);
      assert.doesNotMatch(digest.markdown,/null%|Seed/);
    }
  } finally { await app.close(); }
});

test("model setup is optional and routes questions only when explicitly configured", async t => {
  const { data } = await fixture(t);
  const app = await buildServer(data);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    const call = async (url, payload, method = "POST") => {
      const res = await app.inject({ url, method, payload, headers: {"x-proofdeck-client":"vc-web"} });
      assert.ok(res.statusCode < 300, url + " " + res.statusCode);
      return res.json();
    };
    const { dealId } = await call("/v1/vc/companies", { name:"Example", stage:"Seed", actor:"Test" });
    globalThis.fetch = async (url, options) => {
      calls++;
      assert.equal(String(url), "http://127.0.0.1:1/v1/chat/completions");
      assert.equal(options.headers.authorization, "Bearer test-placeholder");
      const content = JSON.stringify({reply:"Test response",proposals:[]});
      return Response.json({model:"gpt-6.2-sol",choices:[{message:{content}}]});
    };
    const ask = instruction => call("/v1/vc/copilot/propose", { instruction, dealIds:[dealId], locale:"en" });
    assert.equal((await ask("Explain the risks")).engine,"local-parser");
    assert.equal(calls,0);
    const settings = await call("/v1/vc/runtime-config", {provider:"openai", apiKey:"test-placeholder",
      baseUrl:"http://127.0.0.1:1/v1",model:"gpt-6.2-sol",pdfVisionMode:"off"}, "PUT");
    assert.equal(settings.apiKey,undefined);
    assert.equal((await ask("Explain the risks")).reply,"Test response");
    assert.equal((await ask("Add note: Read contracts")).engine,"local-parser");
    assert.equal(calls,1);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test("multiple roots and a Feishu webhook coexist and pushes require an explicit success code", async t => {
  const { data, folder, home } = await fixture(t);
  const second = join(home, "Other deals");
  await mkdir(second);
  await writeFile(join(folder, "test.txt"), seed);
  await writeFile(join(second, "test.txt"), "Second company");
  const app = await buildServer(data);
  const before = globalThis.fetch;
  let attempts = 0, reply = {};
  try {
    const post = async (api, payload, status = 200) => {
      const res = await app.inject({method:"POST", url:"/v1/vc/intake/"+api, headers:{"x-proofdeck-client":"vc-web"}, payload});
      assert.equal(res.statusCode,status,res.body.slice(0,180));
      return res.json();
    };
    globalThis.fetch = async (url, options) => {
      attempts++;
      assert.equal(options.redirect, "error");
      assert.doesNotMatch(options.body, /127[.]0[.]0[.]1/);
      return Response.json(reply);
    };
    const webhookUrl = "https://open.feishu.cn/open-apis/bot/v2/hook/placeholder-only";
    await Promise.all([post("wechat/roots",{customRoots:[folder,second,folder]}), post("feishu/webhook",{webhookUrl})]);
    const list = await app.inject({url:"/v1/vc/intake/wechat/files",headers:{"x-proofdeck-client":"vc-web"}});
    assert.equal(list.json().items.length,2);
    assert.equal(list.json().customRoots.length,2);
    assert.ok(!list.body.includes("placeholder-only"));
    const {dealId} = await post("wechat/import",{fullPath:join(folder,"test.txt")},201);
    assert.equal(attempts,0);
    await post("feishu/push-digest", {dealId},502);
    reply = {code: 1001};
    await post("feishu/push-digest",{dealId},502);
    reply = {code: 0};
    assert.ok((await post("feishu/push-digest",{dealId})).ok);
    assert.equal(attempts,3);
  } finally {
    globalThis.fetch = before;
    await app.close();
  }
});
