import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { extractAllClaimFields } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { extractDealProfile } from "../apps/gateway/src/modules/vc-screening/deal-profile.ts";
import { extractQuotedTransaction, originalTransaction } from "../apps/gateway/src/modules/vc-screening/transaction-terms.ts";
import { passages, transaction } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { transactionGrounded } from "../apps/vc-web/src/transaction-display.ts";
import { eligibleForMemo } from "../apps/vc-web/src/ic-snapshot.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const issuer = { companyName: "Newcross Analytics", stage: "Seed" };
const actor = "QA";
const source = quotedText => ({ id:"e1", materialId:"m1", sourceVersionId:"v1", materialTitle:"Terms",
  locationValue:"1", locationType:"paragraph", aiProcessingAllowed:true, quotedText });
const live = "We are raising £4M at £20M pre-money.";
const model = text => extractQuotedTransaction([source(text)], "GBP");
const disclosure = text => originalTransaction([source(text)], issuer);
const ask = text => transaction(passages([source(text)]));

test("Hypothetical, withdrawn and peer terms stay out of issuer disclosures, previews and analyst calculations", () => {
  for (const line of [
    "假设投前估值为 GBP 2000 万，本轮融资 GBP 400 万。",
    "Illustrative terms only: pre-money valuation £20M and total raise £4M.",
    "Assuming £20M pre-money; round size £4M.",
    "Our competitor is raising £4M at a £20M pre-money valuation.",
    "Rejected terms: £20M pre-money valuation and a total raise of £4M.",
    "对标公司本轮融资 GBP 400 万，投前估值 GBP 2000 万。",
    "已撤回的方案：本轮融资 GBP 400 万，投前估值 GBP 2000 万。",
    "We are not raising £4M at a £20M pre-money valuation.",
    "Last year our round size was £4M at a £20M pre-money valuation.",
  ]) {
    assert.deepEqual(model(line), { askingPreMoney:undefined, roundRaiseAmount:undefined }, line);
    assert.deepEqual(disclosure(line), { pre:undefined, round:undefined }, line);
    assert.equal(extractDealProfile("Newcross Analytics\nFunding stage: Seed\n" + line, "deck.md").roundSize, null, line);
    assert.equal(ask(line).status, "missing_or_inconsistent_terms", line);
  }
});

test("An actual quote stays usable next to another issuer, a rejected price, or an illustrative term", () => {
  for (const line of [
    "Our competitor is raising £9M at £40M pre-money. " + live,
    "We assume a £50M pre-money valuation; " + live,
    "We are raising £4M at £20M pre-money. Superseded terms: round size £5M at £30M pre-money.",
    "友商本轮融资 GBP 900 万，投前估值 GBP 4000 万。本轮融资 GBP 400 万，投前估值 GBP 2000 万。",
    "Our 30% growth rate is an assumption. " + live,
  ]) {
    assert.equal(model(line).askingPreMoney?.amount, 20, line);
    assert.equal(model(line).roundRaiseAmount?.amount, 4, line);
    assert.equal(disclosure(line).pre?.amount, 20_000_000, line);
    assert.equal(disclosure(line).round?.amount, 4_000_000, line);
  }
  const closed = "We closed a £4m seed round.";
  assert.equal(disclosure(closed).round.amount, 4_000_000);
  assert.equal(model(closed).roundRaiseAmount, undefined);
});

test("A missing or unusable fund cheque leaves ownership blank without suppressing post-money", () => {
  for (const text of [live, "£4m seed round at £20m pre-money.", live + " Fund cheque: £5M.",
    live + " Our investment: USD 2M.", live + " Fund cheque: £1M. Fund cheque: £2M."]) {
    const answer = ask(text);
    assert.equal(answer.status, "same_price_equity_scenario", text);
    assert.equal(answer.postMoney, 24_000_000);
    assert.equal(answer.fundCheck, null);
    assert.equal(answer.entryPct, null);
  }
  // A full evidence item can span several excerpts. Repeated figures in an
  // illustration must not draw the citation away from the actual terms.
  const long = "Illustrative terms: pre-money valuation £20M and total raise £4M. " + "Text. ".repeat(240) + live;
  assert.deepEqual(ask(long).refs, ["E2"]);
  assert.equal(ask(live + " Fund cheque: £2M.").entryPct, 8.33);
  assert.equal(ask(live + " Post-money: £30M.").status, "missing_or_inconsistent_terms");
});

async function project(t, text, requestedCheckSize) {
  const dir = await mkdtemp(join(tmpdir(), "pd-term-scope-"));
  const server = await buildServer(dir, true);
  t.after(async () => { await server.close(); await rm(dir, { recursive:true, force:true }); });
  const req = async (path, payload, method = payload ? "POST" : "GET") => {
    const result = await server.inject({ method, url:"/v1/vc/" + path, payload,
      headers:{ "x-proofdeck-client":"vc-web", "x-proofdeck-actor":actor } });
    assert.ok(result.statusCode < 300, path + " " + result.body.slice(0, 200));
    return result.json();
  };
  assert.equal((await req("runtime-config")).provider, "local");
  const { dealId } = await req("companies", { name:issuer.companyName, stage:issuer.stage, requestedCheckSize, actor });
  const call = (path, ...args) => req("deals/" + dealId + "/" + path, ...args);
  const upload = async (content, filename = "deck.md") => {
    await call("materials", { filename, uploadedBy:actor, contentBase64:Buffer.from(content).toString("base64") });
    await call("claims/analyze", { actor });
  };
  await upload(text);
  return { dir, dealId, call, upload };
}

test("A term assumption stays opt-in even in a draft, and cannot fund runway, an IC memo or a waterfall", async t => {
  const { call } = await project(t, "Cash balance: £100,000.\n\nMonthly net burn: £50,000.\n\n" +
    "Illustrative terms only: pre-money valuation £20M and total raise £4M.", 2_000_000);
  const ws = await call("workspace"), valuation = await call("valuation"), waterfall = await call("waterfall");
  assert.deepEqual(ws.originalTransaction, {});
  assert.equal(transactionGrounded(valuation.output), false);
  assert.deepEqual(waterfall.scenario.assumedFields, ["askingPreMoney","roundRaiseAmount"]);
  assert.equal(eligibleForMemo(waterfall, valuation.output), false);
  const diag = await call("diagnostics");
  assert.equal(diag.cashValley.runwayMonths, 2);
  assert.equal(diag.cashValley.postRoundRunwayMonths, null);
  assert.doesNotMatch(buildMarkdownMemo("en",ws,null,valuation.output,diag), /GBP (?:20|24)M|8\.33%|Reported pre-money/);
  const pre = draft => draft.fields.find(f => f.key === "preMoney");
  const draft = await call("valuation-draft/sources", { project:true });
  assert.equal(pre(draft).effective, null);
  const candidate = pre(draft).candidates[0];
  assert.equal(candidate.nature, "assumption");
  const picked = await call("valuation-draft/fields/preMoney", { action:"confirm", author:actor, candidateId:candidate.id }, "PUT");
  assert.equal(pre(picked).effective.kind, "assumption");
  assert.equal(transactionGrounded((await call("valuation")).output), false);
});

test("Seed transaction stays aligned with the waterfall and IC memo, while analysis uses only an evidenced fund cheque", async t => {
  const { call } = await project(t, live, 2_000_000);
  const val = await call("valuation"), wf = await call("waterfall"), ws = await call("workspace");
  assert.equal(val.output.askingPostMoney, 24);
  assert.equal(val.output.reverseAsk.ownershipAtAskPct, 8.33);
  assert.equal(val.output.reverseAsk.dilutedOwnershipAtExitPct, 5.17);
  assert.equal(wf.output.newInvestorFinalExitPct, 5.17);
  assert.equal(wf.scenario.baselineExitOwnershipPct, 5.17);
  assert.match(buildMarkdownMemo("en", ws, null, val.output), /Post-money GBP 24M.*8\.33%/);
  const answer = await call("analysis", { mode:"ask", locale:"en", question:"Pre-money valuation and ownership?" });
  assert.equal(answer.terms.postMoney, 24_000_000);
  assert.equal(answer.terms.entryPct, null);
  assert.equal(answer.terms.fundCheck, null);
  assert.ok(answer.terms.sources.length);
});

test("Older company disclosures and draft confirmations cannot resurrect an excluded quotation; manual decisions persist", async t => {
  const { dir, dealId, call, upload } = await project(t, "Our competitor is raising £4M at £20M pre-money.", 2_000_000);
  const [evidence] = (await call("workspace")).evidence;
  const initial = (await call("valuation")).input;
  const linked = { kind:"company_stated", evidenceId:evidence.id };
  const formerlySaved = { ...initial, askingPreMoney:20, roundRaiseAmount:4,
    transactionSources:{ ...initial.transactionSources, askingPreMoney:linked, roundRaiseAmount:linked } };
  const confirmed = { amount:20_000_000, currency:"GBP", evidenceId:evidence.id, candidateId:evidence.id + ":preMoney:0", author:actor };
  await call("valuation-draft/sources", { project:true });
  const db = new Database(join(dir, "vc-web.sqlite"));
  try {
    db.prepare("INSERT INTO vc_deal_financial_models (deal_id,valuation_input_json,updated_at) VALUES (?,?,?)")
      .run(dealId, JSON.stringify(formerlySaved), Date.now());
    db.prepare("UPDATE vc_valuation_drafts SET state_json=? WHERE deal_id=?")
      .run(JSON.stringify({ project:true, reports:[], confirmed:{ preMoney:confirmed }, assumed:{} }), dealId);
  } finally { db.close(); }
  const saved = await call("valuation");
  assert.equal(saved.persisted, true);
  assert.equal(saved.input.askingPreMoney, initial.askingPreMoney);
  assert.equal(saved.input.transactionSources.askingPreMoney.kind, "assumption");
  assert.equal(saved.input.transactionSources.roundRaiseAmount.kind, "assumption");
  assert.equal(transactionGrounded(saved.output), false);
  const old = (await call("valuation-draft")).fields.find(f => f.key === "preMoney");
  assert.equal(old.withdrawn, true);
  assert.equal(old.effective, null);
  await call("valuation", { askingPreMoney:18, roundRaiseAmount:3 }, "PUT");
  await upload(live, "current.md");
  const revised = await call("valuation");
  assert.equal(revised.input.transactionSources.askingPreMoney.kind, "analyst");
  assert.equal(revised.input.transactionSources.roundRaiseAmount.kind, "analyst");
  assert.equal(revised.output.askingPostMoney, 21);
  assert.equal((await call("waterfall")).output.headlinePostMoney, 21);
  const draft = await call("valuation-draft/fields/preMoney", { action:"confirm", author:actor, amount:18_000_000, currency:"GBP" }, "PUT");
  assert.equal(draft.fields.find(f => f.key === "preMoney").effective.kind, "confirmed");
});

test("The claim register uses the same issuer scope as valuation, including when terms appear together", async t => {
  const { call,upload } = await project(t,"2026年11月友商本轮融资400万元，投前估值2000万元。");
  await upload("2026年11月假设本轮融资600万元，投前估值2500万元。","Sample.md");
  await upload("2026年11月本轮融资800万元，投前估值3000万元。","Live.md");
  const facts=(await call("claim-intelligence")).claims.filter(c=>c.metricKey);
  assert.deepEqual(facts.map(c=>[c.metricKey,c.normalizedValueNumeric,c.periodLabel]).sort(),
    [["funding_raised",8_000_000,"2026-11"],["valuation",30_000_000,"2026-11"]]);
  assert.equal((await call("workspace")).conflicts.length,0);
  await call("dd-requests/sync",{});
  await call("dd-risks/import",{});
  const dd=await call("dd-workflow");
  assert.equal(dd.requests.some(r=>r.source==="conflict"),false);
  assert.equal(dd.riskGate.gate,"clear");
  const fields=text=>extractAllClaimFields(text).filter(f=>f.metricKey).map(f=>[f.metricKey,f.normalizedValueNumeric,f.periodLabel]);
  assert.deepEqual(fields("投前估值为 GBP 2000 万，本轮融资 GBP 400 万。"),
    [["funding_raised",4_000_000,"unspecified"],["valuation",20_000_000,"unspecified"]]);
  assert.deepEqual(fields("November 2026: our competitor is raising £4M at a £20M pre-money valuation. We are raising £3M at £15M pre-money."),
    [["funding_raised",3_000_000,"2026-11"],["valuation",15_000_000,"2026-11"]]);
});
