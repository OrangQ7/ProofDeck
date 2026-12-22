import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractAllClaimFields, reportedStep } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const facts = text => extractAllClaimFields(text).filter(c => c.metricKey)
  .map(c => [c.metricKey, c.normalizedValueNumeric, c.normalizedUnit, c.periodLabel]);
const cn = [["revenue", 1_200_000, "CNY", "2026-11"]];
const us = [["revenue", 1_200_000, "USD", "2026-11"]];

test("Invoicing, receipts, contract and budget totals cannot substitute for recognised revenue in either order", () => {
  for (const label of ["开票收入","已收款收入","现金收入","合同总收入","合同收入","签约收入","预算收入","预算总收入","目标为营业收入","营业收入预算","收入目标","目标收入","预计营业收入"]) {
    const other = label + "480万元";
    const actual = "已确认收入120万元";
    assert.deepEqual(facts("2026年11月" + other + "。"), [], label);
    for(const pair of [[other,actual],[actual,other]]){
      const q = "2026年11月" + pair.join("，") + "。";
      assert.deepEqual(facts(q), cn, q);
    }
  }
  for (const label of ["invoiced revenue","billed revenue","contracted revenue","contract revenue","budgeted revenue","revenue budget","target revenue","revenue forecast","projected revenue"]) {
    const other = label + " USD 4.8m";
    assert.deepEqual(facts("November 2026 " + other + "."), [], label);
    for (const actual of ["recognized revenue USD 1.2m","recognised revenue USD 1.2m"]) {
      for(const pair of [[other,actual],[actual,other]]) {
        const q = "November 2026 " + pair.join(", ") + ".";
        assert.deepEqual(facts(q), us, q);
      }
    }
  }
});

test("The actual amount keeps its own period and currency even if the other period appears first", () => {
  for(const other of ["invoiced revenue", "contract value", "deferred revenue", "projected revenue", "contracted revenue", "budgeted revenue"]){
    const q = "December 2026 "+other+" GBP 4.8m, November 2026 recognised revenue USD 1.2m.";
    assert.deepEqual(facts(q),us,q);
    assert.deepEqual(facts("November 2026 recognised revenue USD 1.2m, December 2026 "+other+" GBP 4.8m."),us);
  }
  assert.deepEqual(facts("2026年12月预算收入480万美元，2026年11月实际收入120万元。"), cn);
  assert.deepEqual(facts("2026年11月实际收入120万元，2026年12月开票收入480万美元。"), cn);
  assert.deepEqual(facts("November 2026 projected revenue USD 4.8m, projected profit USD 1.2m."),[]);
  assert.deepEqual(facts("2026年11月预算收入480万元，净利润120万元。"),[]);
  assert.deepEqual(facts("2026年11月预算收入480万元；实际收入120万元。"),cn);
  assert.deepEqual(facts("2026年11月预算收入480万元、实际收入120万元。"),cn);
  assert.deepEqual(facts("2026年11月实际收入120万元，收入480万元（预算）。"),cn);
  assert.deepEqual(facts("2026年11月营业收入120万元，会计估计变更影响为零。"),cn);
  assert.deepEqual(facts("November 2026 revenue USD 1.2m, marketing budget USD 400k."),us);
  assert.deepEqual(facts("November 2026 actual revenue USD 1.2m, revenue USD 4.8m (budget)."),us);
  assert.deepEqual(facts("2026年11月收入480万元（开票），已确认收入120万元。"),cn);
  assert.deepEqual(facts("2026年11月收入480万元（预算），已确认收入120万元。"),cn);
  assert.deepEqual(facts("In November 2026 projected revenue USD 4.8m, actual revenue USD 1.2m."),us);
  assert.deepEqual(facts("November 2026 revenue USD 4.8m (invoiced), recognized revenue USD 1.2m."),us);
});

test("A contract can still support explicitly recognised revenue", () => {
  for (const q of [
    "2026年11月合同中的已确认收入120万元。", "2026年11月已确认的合同收入120万元。",
    "2026年11月合同总额480万元，已确认合同收入120万元。", "2026年11月营业收入120万元，较预算低20%。",
  ]) assert.deepEqual(facts(q),cn,q);
  for(const q of [
    "November 2026 recognized contract revenue USD 1.2m.",
    "November 2026 recognised revenue from contracts with customers USD 1.2m.",
    "November 2026 revenue recognized under the contract USD 1.2m.",
    "November 2026 revenue USD 1.2m, below budget.",
  ]) assert.deepEqual(facts(q),us,q);
  for(const q of ["November 2026 unrecognized contract revenue USD 4.8m.", "2026年11月尚未确认的合同收入480万元。"])
    assert.deepEqual(facts(q),[],q);
});

test("Not-yet-live contracts are not current recurring balances", () => {
  for (const q of [
    "November 2026 ARR USD 1.2m contracted but not yet live.",
    "November 2026 ARR USD 1.2m, not yet live.",
    "2026年11月已签约未生效 ARR 120万元。",
    "November 2026 ARR USD 1.2m, of which USD 200k is not yet live.",
    "November 2026 contractually committed ARR USD 1.2m.",
    "2026年11月ARR 120万元，含尚未生效的合同。",
  ])assert.deepEqual(facts(q),[],q);
  assert.deepEqual(facts("November 2026 ARR USD 1.2m excluding contracts not yet live."),
    [["arr",1_200_000,"USD/year","2026-11"]]);
});

test("Uppercase MM requires an explicit, consistent currency and retains printed precision", () => {
  for(const q of [
    "Our pre-money valuation is £20 MM. We are raising £4 MM.",
    "Pre-money: £20MM, round size: £4MM.",
    "We are raising £4 MM at £20 MM pre-money.",
  ])assert.deepEqual(facts(q),[
    ["funding_raised",4_000_000,"GBP","unspecified"],["valuation",20_000_000,"GBP","unspecified"],
  ],q);
  assert.deepEqual(facts("2026年11月投前估值 $20 MM，本轮融资 $4 MM。"), [
    ["funding_raised",4_000_000,"USD","2026-11"],["valuation",20_000_000,"USD","2026-11"],
  ]);
  assert.deepEqual(facts("November 2026 revenue 1.2 MM USD."),us);
  assert.deepEqual(facts("November 2026 MRR $4 MM."),[["mrr",4_000_000,"USD/month","2026-11"]]);
  assert.deepEqual(facts("November 2026 ARR USD 4MM."),[["arr",4_000_000,"USD/year","2026-11"]]);
  assert.equal(reportedStep("November 2026 revenue $1.20 MM.",1_200_000),10_000);
  for(const q of ["MRR £4 mm", "MRR $4Mm", "MRR 12000mm", "MRR £4 MM USD", "MRR 4 MM", "ARR 20 MM",
    "Pre-money valuation $20 MM to $25 MM.", "We are raising $4 MM-$6 MM.", "MRR $4-6 MM.", "ARR $4 MM–6 MM."])
    assert.deepEqual(facts(q),[],q);
});

test("From uploaded documents to the IC memo, only contrary actuals should block the deal", async t => {
  const dir = await mkdtemp(join(tmpdir(),"pd8-revenue-"));
  const server = await buildServer(dir);
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true})});
  const actor = "Analyst";
  async function request(url,payload) {
    const r = await server.inject({url,method:payload?"POST":"GET",payload,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(r.statusCode>=200 && r.statusCode<300,url+" "+r.statusCode);
    return r.json();
  }
  for (const [name,deck,finance,blocked] of [
    ["Elm","2026年11月开票收入480万元，实际确认收入120万元。","2026年11月营业收入120万元。",false],
    ["Oak","November 2026 invoiced revenue USD 4.8m, recognized revenue USD 1.2m.","November 2026 revenue USD 1.2m.",false],
    ["Ash","2026年11月目标收入480万元，实际收入120万元。","2026年11月营业收入90万元。",true],
    ["Pine","November 2026 projected revenue USD 4.8m, recognized revenue USD 1.2m.","November 2026 revenue USD 900,000.",true],
  ]) {
    const {dealId} = await request("/v1/vc/companies",{name,stage:"Seed",actor});
    const call=(path,payload)=>request("/v1/vc/deals/"+dealId+path,payload);
    for(const [filename,text] of [["Deck.md",deck],["Finance.md",finance]]) {
      const doc = await call("/materials",{filename,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:actor});
      assert.equal(doc.processingStatus,"ready");
      await call("/claims/analyze",{actor});
    }
    await call("/dd-requests/sync",{});
    await call("/dd-risks/import",{});
    const ws=await call("/workspace"), dd=await call("/dd-workflow");
    const memo=buildMarkdownMemo("en",ws,null,(await call("/valuation")).output,await call("/diagnostics"),dd);
    const claims=(await call("/claim-intelligence")).claims.filter(c=>c.metricKey==="revenue");
    const actual=claims.find(c=>c.evidence.some(e=>e.quotedText===deck));
    assert.equal(actual?.normalizedValueNumeric,1_200_000,name);
    assert.equal(actual?.periodLabel,"2026-11",name);
    assert.equal(ws.conflicts.length,Number(blocked),name);
    assert.equal(dd.requests.filter(r=>r.source==="conflict").length,Number(blocked),name);
    assert.equal(dd.risks.length,Number(blocked),name);
    assert.equal(dd.riskGate.gate,blocked?"blocked":"clear",name);
    assert.match(memo,blocked?/Blocked \(1 open critical risk\)/:/No blockers on record/);
  }
});
