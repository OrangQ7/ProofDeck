import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeSamples } from "../scripts/public-samples.mjs";
import { caseRequest } from "../apps/vc-web-blue/src/site-api.ts";
import {
  arrBasisLabel, comparableValues, currencyUnit, entryPreview, fmtMoneyM, groundedRange,
  groundedTransaction, peerInputs, percentValue, valuationGrounding,
} from "../apps/vc-web-blue/src/transaction-display.ts";
import { describeDilution, switchDilutionMode } from "../apps/vc-web-blue/src/waterfall-scenario.ts";
import { evaluateValuationModel, buildDefaultValuationInput } from "../apps/gateway/src/modules/vc-screening/valuation-engine.ts";

test("Release finance: invalid peer data never silently becomes a smaller sample", () => {
  assert.deepEqual(peerInputs(" 5.5， 8.12, 10 "), [5.5, 8.12, 10]);
  for (const text of ["3, 5, typo", "6, -2, 4", "2, 0, 8", "7", "1, Infinity, 5"]) {
    assert.equal(peerInputs(text), null, text);
  }
  assert.equal(percentValue(.333351), 33.3351);
  assert.equal(entryPreview({ askingPreMoney: 20, investmentAmount: 3, roundRaiseAmount: 2 }), "—");
});

test("Release finance: a missing bridge is not zero equity and a historical metric is not a forecast", () => {
  const input = buildDefaultValuationInput({ currency: "GBP", stage: "Seed", requestedCheckSize: 2_000_000 });
  input.currentArr = 2;
  input.arrBasis = { kind: "analyst", metric: "arr" };
  Object.assign(input.comps, { metricValue: 2, peerMultiples: [4, 6], illiquidityDiscountPct: 0 });
  const values = () => comparableValues(evaluateValuationModel(input).comps, "GBP");
  assert.deepEqual(values(), { enterprise: "£10M", equity: "—" });
  input.comps.preRoundNetCash = -1;
  assert.deepEqual(values(), { enterprise: "£10M", equity: "£9M" });
  input.comps.preRoundNetCash = 0;
  assert.deepEqual(values(), { enterprise: "£10M", equity: "£10M" });
  input.comps.metricBasis = input.comps.multipleBasis = "forward";
  assert.deepEqual(values(), { enterprise: "—", equity: "—" });
  input.comps.forecastEntered = true;
  assert.deepEqual(values(), { enterprise: "£10M", equity: "£10M" });
  input.comps.multipleBasis = "ltm";
  assert.deepEqual(values(), { enterprise: "—", equity: "—" });
});

test("Release finance: both sample workspaces protect the saved deal through valuation, dilution and exit", async t => {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-finance-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  await writeSamples(dir);
  for (const [region, zh, unit] of [["uk", false, "£"], ["cn", true, "$"]]) {
    await t.test(region, async () => {
      const sample = JSON.parse(await readFile(join(dir, region + ".json"), "utf8"));
      const base = "/v1/vc/deals/" + sample.dealId + "/";
      const get = name => caseRequest(sample, base + name, {method: "GET"});
      const put = (name, data) => caseRequest(sample, base + name, {method: "PUT", body: JSON.stringify(data)});
      const initial = await get("valuation");
      const start = await get("waterfall");
      assert.equal(currencyUnit(initial.output.currency), unit);
      assert.equal(fmtMoneyM(.000001, initial.output.currency), unit + "0.000001M");
      assert.equal(initial.output.currentArr, null);
      assert.match(arrBasisLabel(initial.output.arrBasis, zh), zh ? /请先对账/ : /Reconcile/);
      assert.deepEqual(comparableValues(initial.output.comps, initial.output.currency), { enterprise: "—", equity: "—" });
      assert.equal(valuationGrounding(initial.output, zh).range, false);
      assert.match(groundedRange(initial.output, zh), zh ? /冲突/ : /conflicting/);
      const assumed = structuredClone(initial.output);
      assumed.transactionSources.roundRaiseAmount.kind = "assumption";
      assert.doesNotMatch(groundedTransaction(assumed, zh), /Post-money|投后|%/);
      await assert.rejects(put("valuation", { currentArr: 2 }), /Reconcile/);
      await assert.rejects(put("valuation", { roundRaiseAmount: null }), /total round size/);
      assert.equal((await get("valuation")).version, initial.version);

      const patch = { askingPreMoney: 490, roundRaiseAmount: 10, investmentAmount: .015, vcm: { expectedFutureDilution: .4 } };
      const pricing = await put("valuation", { ...patch, expectedVersion: initial.version });
      assert.equal(entryPreview(patch), "0.003%");
      assert.equal(pricing.output.reverseAsk.ownershipAtAskPct, .003);
      const terms = await get("waterfall");
      assert.equal(terms.output.newInvestorPostRoundPct, .003);
      assert.equal(terms.output.newInvestorFinalExitPct, .0018);
      await assert.rejects(put("waterfall", { ...start.input, expectedVersion: start.version }), /latest inputs/);
      const pool = await put("waterfall", { ...terms.input, esopTiming: "post_money", expectedVersion: terms.version });
      assert.equal(pool.output.newInvestorFinalExitPct, .00162);
      assert.match(describeDilution(pool, zh), zh ? /投后期权池 10%.*-0\.00018/ : /10% post-money option pool.*-0\.00018/);
      const latest = await put("valuation", { askingPreMoney: 20, investmentAmount: 2, roundRaiseAmount: 4, vcm: {expectedFutureDilution: .333351} });
      const wf = await get("waterfall");
      const local = await put("waterfall", { ...switchDilutionMode(wf.input, "local", wf), esopTiming: "pre_money" });
      const baseline = switchDilutionMode(local.input, "baseline", local);
      assert.deepEqual(baseline.futureRounds, wf.scenario.baselineRounds);
      assert.deepEqual(switchDilutionMode(baseline, "local", local).futureRounds, local.input.futureRounds);
      const restored = await put("waterfall", baseline);
      assert.equal(restored.output.newInvestorPostRoundPct, 8.33);
      assert.equal(restored.output.newInvestorFinalExitPct, latest.output.reverseAsk.dilutedOwnershipAtExitPct);

      const id = (await get("workspace")).evidence.find(e => !e.disabledAt && !e.publicLead && e.evidenceType !== "analyst_note").id;
      const cited = await put("waterfall", { termsStatus: "verified", termEvidence: {seniority:id, conversion:id, participation:id, cap:id} });
      assert.equal(cited.input.termsStatus, "verified");
      await assert.rejects(put("waterfall", { termsStatus: "verified", liquidationMultiple: 2 }), /amended terms/);
      const revised = await put("waterfall", { liquidationMultiple: 2 });
      assert.equal(revised.input.termsStatus, "entered");
      assert.deepEqual(revised.input.termEvidence, {});
      await assert.rejects(put("valuation", { askingPreMoney: .01, roundRaiseAmount: 10 }), /100%/);
      assert.equal((await get("valuation")).version, latest.version);
      assert.equal((await get("waterfall")).version, revised.version);
    });
  }
});
