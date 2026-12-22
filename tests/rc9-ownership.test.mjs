import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { buildDefaultValuationInput, evaluateValuationModel } from "../apps/gateway/src/modules/vc-screening/valuation-engine.ts";
import { baselineDilutionRounds, buildDefaultWaterfallInput, evaluateWaterfallModel } from "../apps/gateway/src/modules/vc-screening/waterfall-engine.ts";
import { consistentBaseline } from "../apps/vc-web/src/ic-snapshot.ts";
import * as scenario from "../apps/vc-web/src/waterfall-scenario.ts";

test("small fund stakes stay nonzero across valuation, cap table, payoff curve and memo checks", () => {
  const base = buildDefaultValuationInput({ stage: "Seed", currency: "GBP", requestedCheckSize: 15_000 });
  const valuation = evaluateValuationModel({
    ...base, askingPreMoney: 490, roundRaiseAmount: 10, vcm: { ...base.vcm, expectedFutureDilution: 0.4 },
  });
  const input = {
    ...buildDefaultWaterfallInput({ currency: "GBP", preMoneyValuation: 490, investmentAmount: 0.015 }),
    roundRaiseAmount: 10, futureRounds: baselineDilutionRounds(0.4),
  };
  const output = evaluateWaterfallModel(input);
  assert.equal(valuation.reverseAsk.ownershipAtAskPct, 0.003);
  assert.equal(valuation.reverseAsk.dilutedOwnershipAtExitPct, 0.0018);
  assert.equal(output.newInvestorPostRoundPct, 0.003);
  assert.equal(output.newInvestorFinalExitPct, 0.0018);
  assert.equal(output.capTable.find(row => row.key === "new_investor").finalExitPct, 0.0018);
  assert.equal(output.roundByRoundDilution.at(-1).newInvestorPct, 0.0018);
  assert.equal(output.curve.at(-1).newInvestorEffectivePct, 0.0018);
  assert.equal(output.curve.at(-1).newInvestorPayoff, 0.036);
  const snapshot = { input, output, scenario: { baselineExitOwnershipPct: 0.0018, baselineDilutionPct: 40, activeDilutionPct: 40 } };
  assert.equal(consistentBaseline(snapshot, valuation), true);
  assert.equal(consistentBaseline({ ...snapshot, scenario: { ...snapshot.scenario, baselineExitOwnershipPct: 0 } }, valuation), false);
  const withPool = { ...input, esopTiming: "post_money" };
  const text = scenario.describeDilution({ ...snapshot, input: withPool, output: evaluateWaterfallModel(withPool) }, true);
  assert.match(text, /投后期权池 10%.*0\.00162%.*-0\.00018 个百分点/);
});

test("a reopened local waterfall switches to the exact valuation schedule before and after save", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pd-ownership-"));
  const server = await buildServer(dir, true);
  t.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const actor = "Ownership QA";
  async function request(path, method = "GET", payload) {
    const result = await server.inject({ url: "/v1/vc/" + path, method, payload,
      headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor } });
    assert.ok(result.statusCode < 300, path + " " + result.body.slice(0, 160));
    return result.json();
  }
  const { dealId } = await request("companies", "POST", { name: "Tiny Stakes", stage: "Seed", actor, requestedCheckSize: 8_000_000 });
  const path = "deals/" + dealId + "/";
  const val = await request(path + "valuation");
  const priced = await request(path + "valuation", "PUT", {
    ...val.input, expectedVersion: val.version, askingPreMoney: 11, roundRaiseAmount: 9,
    vcm: { ...val.input.vcm, expectedFutureDilution: 0.333351 },
  });
  assert.equal(priced.output.reverseAsk.dilutedOwnershipAtExitPct, 26.67);
  const initial = await request(path + "waterfall");
  const custom = [{ name: "A", dilutionPct: 0.22 }, { name: "B", dilutionPct: 0.15 }];
  await request(path + "waterfall", "PUT", { ...initial.input, expectedVersion: initial.version, dilutionMode: "local", futureRounds: custom });
  const local = await request(path + "waterfall");
  assert.deepEqual(local.scenario.baselineRounds, initial.input.futureRounds);
  assert.match(scenario.describeDilution(local, false), /33\.3351%.*26\.67%.*33\.7%.*26\.52%/);
  const draft = scenario.switchDilutionMode(local.input, "baseline", local);
  const preview = evaluateWaterfallModel(draft);
  assert.equal(preview.newInvestorFinalExitPct, 26.67);
  const saved = await request(path + "waterfall", "PUT", { ...draft, expectedVersion: local.version });
  assert.deepEqual(saved.output, preview);
  assert.deepEqual(scenario.switchDilutionMode(saved.input, "local", saved).futureRounds, custom);
});
