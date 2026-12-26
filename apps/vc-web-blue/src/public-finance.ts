// Only the pure calculation engines run here. All input and output stays in the current tab.
import {
  evaluateValuationModel, validValuationAssumptions, type ValuationModelInput,
} from "../../gateway/src/modules/vc-screening/valuation-engine";
import {
  baselineDilutionRounds, evaluateWaterfallModel, termEvidenceFields, waterfallDilutionPct, type WaterfallModelInput,
} from "../../gateway/src/modules/vc-screening/waterfall-engine";
import {
  evaluateFinancialForensics, type FinancialForensicsInput,
} from "../../gateway/src/modules/vc-screening/financial-forensics-engine";
import {
  evaluateCognitiveBiases, evaluateDecisionTree, portfolioInputIssue, simulateVcPortfolio, type DealDecisionModelInput,
} from "../../gateway/src/modules/vc-screening/decision-portfolio-engine";
import { refreshReadiness } from "./public-review";

type Snapshot = Record<string, any>;
const transactionFields = ["askingPreMoney", "roundRaiseAmount", "investmentAmount"] as const;
const inRange = (n: number, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(n) && n >= min && n <= max;

function valuation(current: Snapshot, patch: Snapshot) {
  const old: ValuationModelInput = current.input;
  const input: ValuationModelInput = {
    ...old, ...patch,
    screeningScore: old.screeningScore, scorecardDimensions: old.scorecardDimensions, fundSize: old.fundSize,
    vcm: { ...old.vcm, ...patch.vcm }, comps: { ...old.comps, ...patch.comps },
    transactionSources: { ...old.transactionSources! }, arrBasis: old.arrBasis,
  };
  if (patch.roundRaiseAmount !== undefined && !Number.isFinite(patch.roundRaiseAmount))
    throw new Error("请填写整轮募资金额。 / Enter the total round size.");
  for (const field of transactionFields) {
    if (input[field] !== old[field]) input.transactionSources![field] = { kind: "analyst" };
  }
  if (input.currentArr !== old.currentArr) {
    if (old.arrBasis?.kind === "unverified_conflict" || old.arrBasis?.kind === "fx_missing")
      throw new Error("请先核对收入依据。 / Reconcile the revenue sources first.");
    input.arrBasis = input.currentArr == null ? { kind: "analyst_cleared", metric: old.arrBasis?.metric ?? "arr" }
      : { kind: "analyst", metric: old.arrBasis?.metric === "revenue" ? "revenue" : "arr" };
    if (input.comps.metricBasis !== "forward" && old.comps.metricValue === old.currentArr &&
        input.comps.metricValue === old.comps.metricValue) input.comps.metricValue = input.currentArr;
  }
  if (input.currentArr == null) input.comps = { ...input.comps, metricValue: null, forecastEntered: false };
  if (!validValuationAssumptions(input)) throw new Error("请核对估值参数。 / Check the valuation inputs.");
  return { input, output: evaluateValuationModel(input), persisted: true, version: crypto.randomUUID() };
}

function waterfall(current: Snapshot, model: Snapshot, patch: Snapshot | null, evidence: Snapshot[]) {
  const { currency, askingPreMoney, investmentAmount, vcm, transactionSources } = model.input;
  const { roundRaiseAmount, reverseAsk } = model.output;
  const baseline = vcm.expectedFutureDilution;
  const baselineRounds = baselineDilutionRounds(baseline);
  const input: WaterfallModelInput = {
    ...current.input, ...patch, currency, preMoneyValuation: askingPreMoney, investmentAmount, roundRaiseAmount,
    dilutionMode: patch?.dilutionMode ?? (patch?.futureRounds ? "local" : current.input.dilutionMode),
  };
  if (input.dilutionMode === "baseline") input.futureRounds = baselineRounds;
  else if (input.dilutionMode === "local") {
    if (!patch?.futureRounds && current.input.dilutionMode !== "local")
      input.futureRounds = current.input.localFutureRounds ?? current.input.futureRounds;
    input.localFutureRounds = input.futureRounds;
  } else throw new Error("请选择稀释情景。 / Select a dilution scenario.");
  if (!["entered", "hypothetical", "verified"].includes(input.termsStatus ?? ""))
    throw new Error("请选择条款状态。 / Select a terms status.");
  // Existing evidence only supports the terms that were actually checked.
  if (input.termsStatus === "verified" && patch) {
    const fields = ["seniority", "liquidationMultiple", "participating", "participationCapMultiple", "safeNote",
      "priorLiquidationStack", "annualDividendPct", "esopPoolPct", "esopTiming", "holdingYears", "existingInvestorPct"] as const;
    const changed = fields.some(key => JSON.stringify(input[key]) !== JSON.stringify(current.input[key]));
    if (changed && patch.termsStatus !== "verified") {
      input.termsStatus = "entered";
      input.termEvidence = {};
    } else if (changed && !patch.termEvidence) {
      throw new Error("请重新核对修改后的条款。 / Review the amended terms against their sources.");
    }
  }
  if (input.termsStatus === "verified") {
    const eligible = new Set(evidence.filter(e => !e.disabledAt && !e.publicLead && e.evidenceType !== "analyst_note").map(e => e.id));
    if (!termEvidenceFields.every(field => eligible.has(input.termEvidence?.[field])))
      throw new Error("请为所有条款选择依据。 / Cite the source for each term.");
  }
  let output: ReturnType<typeof evaluateWaterfallModel>;
  try {
    output = evaluateWaterfallModel(input);
  } catch (error) {
    if (error instanceof Error && error.message === "vc_waterfall_equity_exceeds_100")
      throw new Error("本轮融资、转换及期权池的股比合计超过 100%，请核对交易金额和条款。 / The round, conversions and option pool exceed 100% ownership.");
    if (error instanceof Error && error.message.startsWith("vc_invalid_waterfall_"))
      throw new Error("请核对分配条款及股比。 / Check the terms and ownership inputs.");
    throw error;
  }
  return {
    input, output, persisted: Boolean(patch || current.persisted), version: crypto.randomUUID(),
    scenario: {
      assumedFields: transactionFields.filter(k => !transactionSources?.[k] || transactionSources[k].kind === "assumption"),
      baselineVersion: [currency, askingPreMoney, roundRaiseAmount, investmentAmount, baseline * 100].join("/"),
      baselineRounds, baselineDilutionPct: waterfallDilutionPct(baselineRounds),
      baselineExitOwnershipPct: reverseAsk.dilutedOwnershipAtExitPct, activeDilutionPct: waterfallDilutionPct(input.futureRounds),
    },
  };
}

function forensics(current: Snapshot, model: ValuationModelInput, patch: Snapshot | null) {
  const input: FinancialForensicsInput = { ...current.input, ...patch };
  for (const key of ["commercial", "moat", "evBridge", "workingCapital", "maExit"] as const)
    input[key] = { ...current.input[key], ...patch?.[key] };
  const { evBridge: bridge, commercial: c, workingCapital, maExit } = input;
  const check = (n: number | null, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    if (n !== null && !inRange(n, min, max)) throw new Error("请核对财务参数。 / Check the financial inputs.");
  };
  for (const [key, value] of Object.entries(bridge)) {
    if (key !== "shareCountMethod") check(value, key.endsWith("SharesM") ? 1e-6 : 0);
  }
  if (bridge.undilutedSharesM != null && bridge.dilutedSharesM != null && bridge.dilutedSharesM < bridge.undilutedSharesM)
    throw new Error("稀释股数不能小于未稀释股数。 / Diluted shares must cover undiluted shares.");
  for (const [key, value] of Object.entries(workingCapital)) check(value, key === "netOperatingAssets" ? -Number.MAX_SAFE_INTEGER : 0);
  for (const n of [c.gmv, c.netRevenue, maExit.claimedCostSynergyPct, maExit.claimedRevenueSynergyPct]) check(n);
  for (const n of [c.volumeGrowthPct, c.priceMixGrowthPct, c.reportedGrowthPct, maExit.assumedPremiumPct, input.longTermGrowthPct]) check(n, -100);
  for (const n of [c.maImpactPct, c.fxImpactPct, c.accountingImpactPct, input.assumedRoicPct]) check(n, -Number.MAX_SAFE_INTEGER);
  check(c.threePRevenueShare, 0, 1);
  return {
    ...current, input, output: evaluateFinancialForensics(input, model), persisted: Boolean(patch || current.persisted),
    valuationCurrency: model.currency, currentArr: model.currentArr, arrBasis: model.arrBasis,
  };
}

function decision(current: Snapshot, patch: Snapshot, notes: Snapshot[]) {
  const old: DealDecisionModelInput = current.input;
  const input: DealDecisionModelInput = {
    ...old, ...patch,
    tree: { ...old.tree, ...patch.tree, stages: structuredClone(old.tree.stages),
      outcomeMultiples: { ...old.tree.outcomeMultiples, ...patch.tree?.outcomeMultiples } },
    zeusFrontPage: { ...old.zeusFrontPage, ...patch.zeusFrontPage },
    biasResolutions: { ...old.biasResolutions, ...patch.biasResolutions },
  };
  if (!input.isFollowOn) input.cleanSheetTestPassed = null;
  const assumptions = input.tree;
  for (const [stage, matrix] of Object.entries(assumptions.stages)) {
    for (const [dimension, node] of Object.entries(matrix)) {
      Object.assign(node, patch.tree?.stages?.[stage]?.[dimension]);
      if (!inRange(node.probability, 0, 1) || !inRange(node.uncertainty, 0, .45) || (node.rationale?.length ?? 0) > 500)
        throw new Error("请核对阶段概率。 / Check stage probabilities.");
    }
  }
  if (!inRange(assumptions.hurdlePwMoi, .5) || !inRange(assumptions.leaderShareOfMassMarket, 0, 1) ||
      !inRange(assumptions.alsoRanShareOfChasmOnly, 0, 1) || Object.values(assumptions.outcomeMultiples).some(v => !inRange(v)))
    throw new Error("请核对回报假设。 / Check the return assumptions.");
  if (Object.values(input.biasResolutions).some(r => r?.status !== "open" && !r?.note?.trim()) ||
      input.zeusFrontPage.catalysts.some(c => !c.event?.trim() || !c.horizon?.trim()))
    throw new Error("请补全复核记录。 / Complete the review notes.");
  const economics = (value: typeof assumptions) => JSON.stringify(value, (k, v) => k === "rationale" ? undefined : v);
  const previous = economics(old.tree) === economics(input.tree) ? current.previous
    : { tree: old.tree, pwMoi: current.tree.pwMoi, initial: !current.persisted };
  const signals = { ...current.signals, notesText: notes.map(n => n.text).join("\n") };
  const tree = evaluateDecisionTree(input.tree);
  return { ...current, input, previous, signals, tree, biases: evaluateCognitiveBiases(input, tree, signals),
    persisted: true, savedBy: "Demo Analyst", savedAt: new Date().toISOString() };
}

export function financeUpdate(routes: Record<string, any>, path: string, method: string, body: any, dealId: string): unknown {
  if (method !== "PUT" || !routes[path] || !body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const base = "/v1/vc/deals/" + dealId;
  const val = base + "/valuation", wf = base + "/waterfall", fin = base + "/forensics";
  if (![val, wf, fin, base + "/decision-analysis", "/v1/vc/portfolio-simulator"].includes(path)) return undefined;
  const current = routes[path];
  const { expectedVersion, ...patch } = body;
  if (expectedVersion !== undefined && expectedVersion !== current.version)
    throw new Error("模型已变更，请重新打开。 / Reopen the model to load the latest inputs.");
  if (patch.currency !== undefined && patch.currency !== current.input.currency)
    throw new Error("不能直接更改币种。 / The sample currency is fixed.");
  const evidence = routes[base + "/workspace"]?.evidence ?? [];
  switch (path) {
    case val: {
      // Compute dependent models first, so a rejected scenario cannot partially overwrite the case.
      const next = valuation(current, patch);
      const terms = waterfall(routes[wf], next, null, evidence);
      const analysis = forensics(routes[fin], next.input, null);
      Object.assign(routes, { [val]: next, [wf]: terms, [fin]: analysis });
      refreshReadiness(routes, dealId);
      return next;
    }
    case wf:
      routes[path] = waterfall(current, routes[val], patch, evidence);
      refreshReadiness(routes, dealId);
      return routes[path];
    case fin:
      return routes[path] = forensics(current, routes[val].input, patch);
    case base + "/decision-analysis":
      return routes[path] = decision(current, patch, routes[base + "/notes"]?.items ?? []);
    case "/v1/vc/portfolio-simulator": {
      const input = { ...current.input, ...patch };
      if (portfolioInputIssue(input)) throw new Error("请核对基金参数。 / Check portfolio assumptions.");
      const output = simulateVcPortfolio(input);
      if (!output.currentScenario.feasible) throw new Error("持股比例不可行。 / Check ownership assumptions.");
      return routes[path] = { ...current, input, output, persisted: true };
    }
    default:
      return undefined;
  }
}
