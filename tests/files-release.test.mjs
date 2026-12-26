import test from "node:test";
import assert from "node:assert/strict";
import { appendDocuments, readDocument } from "../apps/vc-web-blue/src/public-files.ts";
import { compareFiles, describe, memo, sourceLocation } from "../apps/vc-web-blue/src/file-check.ts";
import { extractAllClaimFields } from "../apps/gateway/src/modules/vc-screening/claim-fields.ts";

const file = (name, content) => new File([content], name);
const plain = (name, text) => ({ name, size:text.length, rows:[{location:"Line 1",text}] });
const csv = async (text, name = "Finance.csv") => ({
  name, size:text.length, rows: await readDocument(file(name,text),false),
});

test("A single customer difference survives comparison, while rounded counts stay compatible", () => {
  for (const [a,b] of [
    ["2025年客户数为 19 家", "2025年客户数为 20 家"],
    ["2025: 19 paying customers", "2025: 20 paying customers"],
  ]) {
    const checks = compareFiles([plain("A.txt",a),plain("B.txt",b)],true);
    assert.equal(checks.length,1);
    assert.equal(checks[0].gap,true);
    assert.match(describe(checks[0],false),/^Customer count/);
    assert.match(describe(checks[0],true),/^客户数/);
  }
  const counts = compareFiles([plain("A","2025: 1.2k paying customers"),plain("B","2025: 1201 paying customers")],false);
  assert.deepEqual(counts[0].figures.map(f=>f.value),[1200,1201]);
  assert.equal(counts[0].gap,false);
});

test("CSV headers, sparse periods, quoted amounts and physical line numbers survive export", async () => {
  const sales = await csv('Metric,2025,2026,Unit,Notes\r\nARR,,"3,700,000",HKD,"a ""quote""\r\nARR 2025 USD 9m"\r\nCustomers,17,19,count,');
  const source = await csv("指标,年份,数值,单位\nARR,2026,120,万港元\n客户数,2026,20,家","BP.CSV");
  const checks = compareFiles([source,sales],true);
  const arr = checks.filter(g=>g.metric==="arr");
  assert.equal(arr.length,1);
  assert.equal(arr[0].period,"2026");
  assert.equal(arr[0].unit,"HKD/year");
  assert.equal(arr[0].gap,true);
  assert.deepEqual(arr[0].figures.map(f=>f.value),[1200000,3700000]);
  const customers = checks.find(g=>g.metric==="customer_count" && g.period==="2026");
  assert.equal(customers.gap,true);
  assert.equal(customers.figures[1].location,"Line 4");
  const output = memo([source,sales],checks,{},"",true);
  assert.ok(output.includes("Finance.csv · 第 4 行"));
  assert.ok(output.includes('Metric,2025,2026,Unit,Notes\n  ARR,,"3,700,000"'));
  assert.equal(sourceLocation("实际 · 第 4 行",false),"实际 · Row 4");
  assert.equal(sourceLocation("Page 2",true),"第 2 页");
  assert.equal(sourceLocation("第 12 张幻灯片",false),"Slide 12");
});

test("The spreadsheet parser does not label HKD as CNY or compare unknown currencies", async () => {
  for (const [unit,code,amount] of [
    ["港元","HKD",12], ["HKD","HKD",12], ["HK$","HKD",12], ["港币","HKD",12],
    ["万港元","HKD",120000], ["HKD M","HKD",12000000],
    ["人民币","CNY",12], ["万元","CNY",120000], ["万美元","USD",120000],
    ["新加坡元","SGD",12], ["GBP","GBP",12], ["€","EUR",12], ["韩元","currency_unspecified",12],
  ]) {
    const [claim] = extractAllClaimFields("Metric: ARR | 2026: 12 | Unit: "+unit);
    assert.equal(claim.normalizedUnit,code+"/year",unit);
    assert.equal(claim.normalizedValueNumeric,amount,unit);
  }
  const docs = await Promise.all(["港元","人民币","韩元","未知"].map((unit,i)=>csv(
    "指标,2025,单位\nARR,"+(i+1)*1000000+","+unit,i+".csv")));
  const checks = compareFiles(docs,true);
  assert.equal(checks.length,3);
  assert.ok(checks.every(g=>!g.gap));
});

test("Blank periods never move left and table context stops at worksheet boundaries", async () => {
  const report = await csv("Metric,2025,2026\nARR (GBP),,3700000");
  for (const r of report.rows) r.sheet="Actuals";
  report.rows.push({sheet:"Notes",location:"Notes · Row 1",text:"2025 ARR USD 1,200,000",cells:["2025 ARR USD 1,200,000"]});
  const checks=compareFiles([report],false);
  assert.deepEqual(checks.map(g=>[g.period,g.unit,g.figures[0].value]),[
    ["2026","GBP/year",3700000],["2025","USD/year",1200000],
  ]);
  assert.deepEqual(compareFiles([await csv("Metric,2025,2025,Unit\nARR,1200,1300,GBP")],false),[]);
});

test("Duplicate names and renamed copies do not drop other new files or mutate the active review", async () => {
  const original = file("A.txt","2025 ARR USD 1,200,000");
  const current = (await appendDocuments([], [original], true)).files;
  const copy = file("copy.txt","2025 ARR USD 1,200,000");
  const other = file("B.txt","2025 ARR USD 900,000");
  const {files,skipped} = await appendDocuments(current,[original,copy,other],false);
  assert.deepEqual(files.map(f=>f.name),["A.txt","B.txt"]);
  assert.deepEqual(skipped,["A.txt","copy.txt"]);
  assert.equal(compareFiles(files,false)[0].gap,true);
  await assert.rejects(appendDocuments(current,[other,file("A.txt","2025 ARR USD 1,200,001")],true),/A.txt.*同名/);
  assert.equal(current.length,1);
  assert.equal(current[0].rows[0].text,"2025 ARR USD 1,200,000");
});

test("Bad files fail explicitly with the correct name or row, without exposing binary content", async () => {
  await assert.rejects(readDocument(file("csv","junk"),false),/Choose a text PDF/);
  await assert.rejects(readDocument(file("bad.csv",'Metric,2025\nARR,"1200000'),false),/line 2/);
  await assert.rejects(readDocument(file("empty.txt",""),true),/文件为空/);
  await assert.rejects(readDocument(file("fake.txt",new Uint8Array([0,1,2,3])),false),/UTF-8/);
  await assert.rejects(readDocument(file("fake.xlsx","invalid"),false),/Office package/);
  await assert.rejects(readDocument(file("big.txt",new Uint8Array(12*1024*1024+1)),false),/12 MiB/);
  await assert.rejects(appendDocuments([],Array(9).fill(file("a.txt","hi")),false),/8 files/);
  assert.throws(()=>compareFiles([plain("long.txt","x".repeat(4097))],false),/long.txt · Line 1.*4,096/);
});
