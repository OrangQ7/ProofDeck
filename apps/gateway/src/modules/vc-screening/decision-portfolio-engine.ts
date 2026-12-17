/**
 * IFTE0015 — Portfolio Management & Asset Allocation in PE & VC
 * Pure deterministic engines (zero overlap with IFTE0010/0011/0012):
 *   A. Clint Korver / Ulu Ventures 3-Stage Multiplicative Risk Tree + PW-MOI + Value of Information (VoI)
 *   B. Power-Law VC Portfolio Construction & Pro-Rata Reserve Trade-off Simulator
 *   C. IC 7-Bias Behavioural Finance Guardrail + Zeus Research Note Executive Front Page
 */

export type DecisionStageKey = "earlyStage" | "crossChasm" | "massMarket";
export type DecisionDimensionKey = "market" | "product" | "team" | "financial";

export interface RiskNodeInput {
  probability: number; // 0..1
  uncertainty: number; // half-width delta 0..0.45 (higher when unverified)
  rationale?: string;
}

export type StageRiskMatrix = Record<DecisionDimensionKey, RiskNodeInput>;

export interface DecisionTreeInput {
  stages: Record<DecisionStageKey, StageRiskMatrix>;
  leaderShareOfMassMarket: number; // e.g. 0.35 -> Market Leader vs Challenger
  alsoRanShareOfChasmOnly: number; // e.g. 0.45 -> Also Ran vs Niche Only
  outcomeMultiples: {
    marketLeader: number; // default 50x
    challenger: number; // default 15x
    alsoRan: number; // default 3x
    nicheOnly: number; // default 1x
    failAtChasm: number; // default 0.2x
    failEarly: number; // default 0x
  };
  hurdlePwMoi: number; // gross return hurdle, default 5x
}

export interface DecisionOutcome {
  key: "market_leader" | "challenger" | "also_ran" | "niche_only" | "fail_at_chasm" | "fail_early";
  labelZh: string;
  labelEn: string;
  probability: number;
  multiple: number;
  weightedContribution: number;
}

export interface VoIRankedNode {
  stage: DecisionStageKey;
  dimension: DecisionDimensionKey;
  labelZh: string;
  labelEn: string;
  probability: number;
  uncertainty: number;
  pwMoiLow: number;
  pwMoiHigh: number;
  voiSwing: number; // pwMoiHigh - pwMoiLow
  evpi: number; // Expected Value of Perfect Information around hurdlePwMoi
  recommendedDdZh: string;
  recommendedDdEn: string;
}

export interface DecisionTreeOutput {
  stageProbabilities: Record<DecisionStageKey, number>;
  cumulativeProbabilities: Record<DecisionStageKey, number>;
  outcomes: DecisionOutcome[];
  pwMoi: number;
  hurdlePwMoi: number;
  passesHurdle: boolean;
  nominalUpsideMultiple: number;
  upsideToPwMoiRatio: number | null;
  voiRanking: VoIRankedNode[];
  methodologyNoteZh: string;
  methodologyNoteEn: string;
}

export interface ZeusFrontPageInput {
  whatChanged: string;
  variantPerception: string;
  marketMissing: string;
  catalysts: Array<{ event: string; horizon: string; impact: "high" | "medium" }>;
  isCheapLooking: boolean;
  valueTrapDefense: string;
}

export type CognitiveBiasKey =
  | "confirmation_bias"
  | "loss_aversion"
  | "bandwagon_effect"
  | "framing_effect"
  | "availability_cascade"
  | "gamblers_fallacy"
  | "dunning_kruger";

export interface BiasResolutionInput {
  status: "open" | "mitigated" | "accepted";
  note: string;
}

export interface DealDecisionModelInput {
  tree: DecisionTreeInput;
  zeusFrontPage: ZeusFrontPageInput;
  isFollowOn: boolean;
  cleanSheetTestPassed: boolean | null; // Failure Policy: "Would we invest today with a blank sheet?"
  biasResolutions: Partial<Record<CognitiveBiasKey, BiasResolutionInput>>;
}

export interface CognitiveBiasFlag {
  key: CognitiveBiasKey;
  nameZh: string;
  nameEn: string;
  severity: "high" | "medium" | "low";
  triggered: boolean;
  reasonZh: string;
  reasonEn: string;
  guardrailPromptZh: string;
  guardrailPromptEn: string;
  resolution: BiasResolutionInput;
}

export interface BiasGuardrailOutput {
  flags: CognitiveBiasFlag[];
  triggeredCount: number;
  openHighCount: number;
  zeusCompletenessPct: number;
  icGateStatus: "ready" | "needs_review" | "blocked_bias";
}

export interface DealContextSignals {
  overallScore: number | null;
  coveragePct: number; // 0..100
  unresolvedRedFlags: number;
  conflictCount: number;
  publicLeadCount: number;
  verifiedEvidenceCount: number;
  totalEvidenceCount: number;
  notesText: string;
  dimScores: Partial<Record<string, number | null>>;
}

export interface PortfolioSimulatorInput {
  fundSize: number; // e.g. 50_000_000
  portfolioCount: number; // N, e.g. 50
  reserveRatio: number; // 0..0.85, e.g. 0.40
  outlierRate: number; // p, default 0.025 (1 in 40)
  writeOffRate: number; // default 0.62
  avgEntryPostMoney: number; // default 10_000_000
  followOnStepUp: number; // default 3.5x step-up valuation for pro-rata
  outlierExitMultiple: number; // default 100x on initial entry
  moderateExitMultiple: number; // default 3x on initial entry
  managementFeePct: number; // default 0.02
  fundLifeYears: number; // default 10
  carryPct: number; // default 0.20
  subscriptionLineMonths: number; // default 0
}

export interface ReserveScenarioResult {
  key: "current" | "no_reserve" | "classical_60_40" | "heavy_pro_rata";
  labelZh: string;
  labelEn: string;
  reserveRatio: number;
  initialCapital: number;
  reserveCapital: number;
  initialCheckSize: number;
  feasible: boolean;
  initialOwnershipPct: number;
  grossTotalValue: number;
  grossMoic: number;
  netTvpi: number;
  lossRatioPct: number;
}

export interface OutlierCapturePoint {
  portfolioCount: number;
  probAtLeastOne: number;
  probAtLeastTwo: number;
}

export interface PortfolioSimulatorOutput {
  currentScenario: ReserveScenarioResult;
  comparisonScenarios: ReserveScenarioResult[];
  outlierCaptureCurve: OutlierCapturePoint[];
  stageSurvivalFunnel: Array<{ stage: string; survivalPct: number }>;
  subscriptionLineAlert: null | {
    severity: "warning" | "info";
    estimatedIrrBoostBps: number;
    unleveredIrrPct: number;
    withSubLineIrrPct: number;
    messageZh: string;
    messageEn: string;
  };
  iidAssumptionNoteZh: string;
  iidAssumptionNoteEn: string;
  netMultipleDisclaimerZh: string;
  netMultipleDisclaimerEn: string;
  strategyArchetype: "concentrated_standard" | "balanced_hybrid" | "systematic_power_law";
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function round(v: number, digits = 2): number {
  const factor = Math.pow(10, digits);
  return Math.round(v * factor) / factor;
}

const STAGE_LABELS: Record<DecisionStageKey, { zh: string; en: string }> = {
  earlyStage: { zh: "早期验证", en: "Early Stage" },
  crossChasm: { zh: "跨越鸿沟", en: "Crossing the Chasm" },
  massMarket: { zh: "大众规模化", en: "Mass-Market Scale" },
};

const DIM_LABELS: Record<DecisionDimensionKey, { zh: string; en: string; ddZh: string; ddEn: string }> = {
  market: {
    zh: "市场需求",
    en: "Market",
    ddZh: "补做自下而上客户访谈与真实采购预算核验",
    ddEn: "Run bottom-up customer discovery & budget validation calls",
  },
  product: {
    zh: "产品壁垒",
    en: "Product",
    ddZh: "安排技术尽调，分批次核对客户留存并实测产品",
    ddEn: "Conduct technical DD, live product demo & retention cohort audit",
  },
  team: {
    zh: "团队执行",
    en: "Team",
    ddZh: "独立核实核心创始人的履历与合作记录",
    ddEn: "Run back-channel reference checks on founders & key hires",
  },
  financial: {
    zh: "财务/融资",
    en: "Financial",
    ddZh: "核查银行流水、单位经济模型与下一轮融资里程碑",
    ddEn: "Verify bank statements, unit economics & next-round runway",
  },
};

function scoreToProb(score: number | null | undefined, fallback: number): number {
  if (score == null || !Number.isFinite(score)) return fallback;
  // Rubric scores are 1..4; map linearly to sensible VC stage survival probabilities
  return clamp(0.35 + (score / 4) * 0.55, 0.25, 0.95);
}

export function buildDefaultDecisionModel(signals: DealContextSignals): DealDecisionModelInput {
  const baseUncertainty = signals.coveragePct >= 75 ? 0.08 : signals.coveragePct >= 50 ? 0.14 : 0.20;
  const mProb = scoreToProb(signals.dimScores.market, 0.72);
  const pProb = scoreToProb(signals.dimScores.product_moat ?? signals.dimScores.product, 0.70);
  const tProb = scoreToProb(signals.dimScores.team, 0.75);
  const fProb = scoreToProb(signals.dimScores.financing_deal, 0.68);

  return {
    tree: {
      stages: {
        earlyStage: {
          market: { probability: round(clamp(mProb + 0.08, 0.3, 0.95)), uncertainty: baseUncertainty },
          product: { probability: round(clamp(pProb + 0.05, 0.3, 0.95)), uncertainty: baseUncertainty },
          team: { probability: round(clamp(tProb + 0.08, 0.3, 0.95)), uncertainty: round(baseUncertainty * 0.85) },
          financial: { probability: round(clamp(fProb + 0.05, 0.3, 0.95)), uncertainty: baseUncertainty },
        },
        crossChasm: {
          market: { probability: round(clamp(mProb - 0.04, 0.25, 0.92)), uncertainty: round(clamp(baseUncertainty + 0.04, 0.08, 0.35)) },
          product: { probability: round(clamp(pProb - 0.02, 0.25, 0.92)), uncertainty: round(clamp(baseUncertainty + 0.04, 0.08, 0.35)) },
          team: { probability: round(clamp(tProb - 0.05, 0.25, 0.92)), uncertainty: baseUncertainty },
          financial: { probability: round(clamp(fProb - 0.05, 0.25, 0.92)), uncertainty: round(clamp(baseUncertainty + 0.05, 0.08, 0.35)) },
        },
        massMarket: {
          market: { probability: round(clamp(mProb - 0.08, 0.2, 0.9)), uncertainty: round(clamp(baseUncertainty + 0.06, 0.1, 0.35)) },
          product: { probability: round(clamp(pProb - 0.06, 0.2, 0.9)), uncertainty: round(clamp(baseUncertainty + 0.05, 0.1, 0.35)) },
          team: { probability: round(clamp(tProb - 0.08, 0.2, 0.9)), uncertainty: round(clamp(baseUncertainty + 0.05, 0.1, 0.35)) },
          financial: { probability: round(clamp(fProb - 0.06, 0.2, 0.9)), uncertainty: round(clamp(baseUncertainty + 0.06, 0.1, 0.35)) },
        },
      },
      leaderShareOfMassMarket: 0.35,
      alsoRanShareOfChasmOnly: 0.45,
      outcomeMultiples: {
        marketLeader: 50,
        challenger: 15,
        alsoRan: 3,
        nicheOnly: 1,
        failAtChasm: 0.2,
        failEarly: 0,
      },
      hurdlePwMoi: 5,
    },
    zeusFrontPage: {
      whatChanged: "",
      variantPerception: "",
      marketMissing: "",
      catalysts: [],
      isCheapLooking: false,
      valueTrapDefense: "",
    },
    isFollowOn: false,
    cleanSheetTestPassed: null,
    biasResolutions: {},
  };
}

function computePwMoiOnly(input: DecisionTreeInput): {
  p1: number;
  p2: number;
  p3: number;
  pwMoi: number;
  outcomes: DecisionOutcome[];
} {
  const stageProd = (stage: StageRiskMatrix): number =>
    clamp(stage.market.probability, 0, 1) *
    clamp(stage.product.probability, 0, 1) *
    clamp(stage.team.probability, 0, 1) *
    clamp(stage.financial.probability, 0, 1);

  const p1 = stageProd(input.stages.earlyStage);
  const p2 = stageProd(input.stages.crossChasm);
  const p3 = stageProd(input.stages.massMarket);

  const leaderShare = clamp(input.leaderShareOfMassMarket, 0, 1);
  const alsoRanShare = clamp(input.alsoRanShareOfChasmOnly, 0, 1);

  const pMass = p1 * p2 * p3;
  const pChasmOnly = p1 * p2 * (1 - p3);
  const pFailChasm = p1 * (1 - p2);
  const pFailEarly = 1 - p1;

  const m = input.outcomeMultiples;
  const rawOutcomes: Array<{
    key: DecisionOutcome["key"];
    labelZh: string;
    labelEn: string;
    probability: number;
    multiple: number;
  }> = [
    { key: "market_leader", labelZh: "行业龙头", labelEn: "Market Leader", probability: pMass * leaderShare, multiple: Math.max(0, m.marketLeader) },
    { key: "challenger", labelZh: "头部挑战者", labelEn: "Challenger", probability: pMass * (1 - leaderShare), multiple: Math.max(0, m.challenger) },
    { key: "also_ran", labelZh: "腰部跟跑者", labelEn: "Also Ran", probability: pChasmOnly * alsoRanShare, multiple: Math.max(0, m.alsoRan) },
    { key: "niche_only", labelZh: "细分利基", labelEn: "Niche Only", probability: pChasmOnly * (1 - alsoRanShare), multiple: Math.max(0, m.nicheOnly) },
    { key: "fail_at_chasm", labelZh: "鸿沟折戟", labelEn: "Fail at Chasm", probability: pFailChasm, multiple: Math.max(0, m.failAtChasm) },
    { key: "fail_early", labelZh: "早期失败", labelEn: "Fail Early", probability: pFailEarly, multiple: Math.max(0, m.failEarly) },
  ];

  const outcomes: DecisionOutcome[] = rawOutcomes.map((o) => ({
    ...o,
    // Keep full precision until display. Rare outcomes can contribute materially.
    weightedContribution: o.probability * o.multiple,
  }));

  const pwMoi = rawOutcomes.reduce((sum, o) => sum + o.probability * o.multiple, 0);
  return { p1, p2, p3, pwMoi, outcomes };
}

export function evaluateDecisionTree(input: DecisionTreeInput): DecisionTreeOutput {
  const base = computePwMoiOnly(input);
  const hurdle = Math.max(0.5, input.hurdlePwMoi || 5);
  const evNoInfo = Math.max(0, base.pwMoi - hurdle);

  const stageKeys: DecisionStageKey[] = ["earlyStage", "crossChasm", "massMarket"];
  const dimKeys: DecisionDimensionKey[] = ["market", "product", "team", "financial"];
  const voiRanking: VoIRankedNode[] = [];

  for (const stage of stageKeys) {
    for (const dim of dimKeys) {
      const node = input.stages[stage][dim];
      const delta = clamp(node.uncertainty, 0, 0.45);
      const lowP = clamp(node.probability - delta, 0, 1);
      const highP = clamp(node.probability + delta, 0, 1);

      const cloneWith = (p: number): DecisionTreeInput => ({
        ...input,
        stages: {
          ...input.stages,
          [stage]: {
            ...input.stages[stage],
            [dim]: { ...node, probability: p },
          },
        },
      });

      const lowRes = computePwMoiOnly(cloneWith(lowP));
      const highRes = computePwMoiOnly(cloneWith(highP));
      // A lower survival probability can have the higher payout in a downside case.
      const voiSwing = Math.abs(highRes.pwMoi - lowRes.pwMoi);
      // When an endpoint clips to 0 or 1, equal weights would shift the prior.
      // PW-MOI is affine in a single node, so keep E[p] at the base probability.
      const highWeight = highP === lowP ? 0 : (node.probability - lowP) / (highP - lowP);
      const evWithInfo =
        highWeight * Math.max(0, highRes.pwMoi - hurdle) +
        (1 - highWeight) * Math.max(0, lowRes.pwMoi - hurdle);
      const evpi = Math.max(0, evWithInfo - evNoInfo);

      voiRanking.push({
        stage,
        dimension: dim,
        labelZh: `${STAGE_LABELS[stage].zh} · ${DIM_LABELS[dim].zh}`,
        labelEn: `${STAGE_LABELS[stage].en} · ${DIM_LABELS[dim].en}`,
        probability: node.probability,
        uncertainty: delta,
        pwMoiLow: Math.min(lowRes.pwMoi, highRes.pwMoi),
        pwMoiHigh: Math.max(lowRes.pwMoi, highRes.pwMoi),
        voiSwing,
        evpi: round(evpi, 10),
        recommendedDdZh: DIM_LABELS[dim].ddZh,
        recommendedDdEn: DIM_LABELS[dim].ddEn,
      });
    }
  }

  voiRanking.sort((a, b) => b.voiSwing - a.voiSwing || b.evpi - a.evpi);

  const nominalUpside = Math.max(0, input.outcomeMultiples.marketLeader);
  const upsideRatio = base.pwMoi > 0 ? nominalUpside / base.pwMoi : null;

  return {
    stageProbabilities: {
      earlyStage: base.p1,
      crossChasm: base.p2,
      massMarket: base.p3,
    },
    cumulativeProbabilities: {
      earlyStage: base.p1,
      crossChasm: base.p1 * base.p2,
      massMarket: base.p1 * base.p2 * base.p3,
    },
    outcomes: base.outcomes,
    pwMoi: base.pwMoi,
    hurdlePwMoi: hurdle,
    passesHurdle: base.pwMoi >= hurdle,
    nominalUpsideMultiple: nominalUpside,
    upsideToPwMoiRatio: upsideRatio,
    voiRanking,
    methodologyNoteZh:
      "每阶段假设四个因素条件独立，通过率相乘。累计概率还计入前序阶段。单因子变动范围限于 0% 至 100%，按期望倍数最高与最低值之差排序。信息价值按保持均值的两端情景估算，仅供比较。",
    methodologyNoteEn:
      "Note: Stages are sequential conditional probabilities; 4 dimensions within a stage are approximated as independent; terminal outcomes sum to 100%. Ranking shows one-way sensitivity (PW-MOI swing); EVPI is an upper bound for perfect information, not the realized value of one document.",
  };
}

export function evaluateCognitiveBiases(
  model: DealDecisionModelInput,
  treeOutput: DecisionTreeOutput,
  signals: DealContextSignals,
): BiasGuardrailOutput {
  const res = (k: CognitiveBiasKey): BiasResolutionInput => {
    const resolution = model.biasResolutions[k];
    return resolution?.note.trim() ? resolution : { status: "open", note: "" };
  };

  const notesLower = (signals.notesText || "").toLowerCase();
  const hasFomoKeywords = /sequoia|a16z|benchmark|hot deal|oversubscribed|领投|抢额度|明星基金|疯抢|fomo/.test(notesLower);

  // 1. Confirmation Bias
  const confTriggered =
    (signals.overallScore != null && signals.overallScore >= 70 && (signals.unresolvedRedFlags > 0 || signals.conflictCount > 0)) ||
    (model.zeusFrontPage.variantPerception.trim().length === 0 && signals.unresolvedRedFlags > 0);

  // 2. Loss Aversion / Sunk Cost (L5 Failure Policy)
  const lossTriggered = model.isFollowOn && model.cleanSheetTestPassed !== true;

  // 3. Bandwagon Effect
  const bandwagonTriggered = hasFomoKeywords && signals.verifiedEvidenceCount < 3;

  // 4. Framing Effect (headline multiple vs PW-MOI illusion)
  const framingTriggered = (treeOutput.upsideToPwMoiRatio ?? 0) >= 8 ||
    (treeOutput.pwMoi === 0 && treeOutput.nominalUpsideMultiple > 0) ||
    (!treeOutput.passesHurdle && treeOutput.nominalUpsideMultiple >= 30);

  // 5. Availability Cascade (unverified public leads outweighing primary evidence)
  const availTriggered = signals.publicLeadCount > 0 && signals.publicLeadCount >= signals.verifiedEvidenceCount;

  // 6. Gambler's Fallacy (always a standing check if market/timing assumptions lack catalyst)
  const gamblersTriggered = model.zeusFrontPage.catalysts.length === 0;

  // 7. Dunning-Kruger (low coverage but high score or low uncertainty set in tree)
  const avgUncertainty =
    treeOutput.voiRanking.reduce((s, n) => s + n.uncertainty, 0) / Math.max(1, treeOutput.voiRanking.length);
  const dkTriggered = signals.coveragePct < 60 && ((signals.overallScore != null && signals.overallScore >= 68) || avgUncertainty < 0.10);

  const flags: CognitiveBiasFlag[] = [
    {
      key: "confirmation_bias",
      nameZh: "反方论点核查（未回应红旗）",
      nameEn: "Bear-Case Check (Unaddressed Red Flags)",
      severity: confTriggered ? "high" : "low",
      triggered: confTriggered,
      reasonZh: confTriggered
        ? `当前综合评分 ${signals.overallScore ?? "—"}，仍有 ${signals.unresolvedRedFlags} 条红旗 / ${signals.conflictCount} 条数据冲突尚未记录证伪依据。`
        : "当前评分与反证记录基本匹配。",
      reasonEn: confTriggered
        ? `Score ${signals.overallScore ?? "—"} coexists with ${signals.unresolvedRedFlags} red flags and ${signals.conflictCount} unresolved conflicts.`
        : "Score aligns with recorded counter-evidence.",
      guardrailPromptZh: "请写出最可能让这个项目归零的 1 条反方论点，并指明哪条一手证据能推翻它。",
      guardrailPromptEn: "State the single strongest bear-case reason this deal goes to zero, and which primary evidence refutes it.",
      resolution: res("confirmation_bias"),
    },
    {
      key: "loss_aversion",
      nameZh: "跟投白纸测试（沉没成本隔离）",
      nameEn: "Follow-on Clean-Sheet Test",
      severity: lossTriggered ? "high" : "low",
      triggered: lossTriggered,
      reasonZh: lossTriggered
        ? "当前为已有持仓的跟投（Follow-on）决策，尚未完成“白纸重新决策”确认。"
        : "非跟投项目，或已通过白纸重新评估测试。",
      reasonEn: lossTriggered
        ? "Follow-on decision has not yet passed the Clean-Sheet Failure Policy test."
        : "Not a follow-on, or Clean-Sheet test passed.",
      guardrailPromptZh: "白纸测试：如果基金今天完全没有老股、且按本轮新条款重新决策，你还会投这笔钱吗？",
      guardrailPromptEn: "Clean-Sheet Test: If we owned 0% today, would we still write this check at current terms?",
      resolution: res("loss_aversion"),
    },
    {
      key: "bandwagon_effect",
      nameZh: "独立投资理由未记录（领投背书依赖）",
      nameEn: "Independent Thesis Check (Syndicate Reliance)",
      severity: bandwagonTriggered ? "high" : "low",
      triggered: bandwagonTriggered,
      reasonZh: bandwagonTriggered
        ? `备注中提及领投/抢额度信息，但已核实的一手证据仅 ${signals.verifiedEvidenceCount} 条。`
        : "未检测到过度依赖领投背书的信号。",
      reasonEn: bandwagonTriggered
        ? `Syndicate / lead-investor momentum noted while verified primary evidence is only ${signals.verifiedEvidenceCount} items.`
        : "No over-reliance on syndicate momentum detected.",
      guardrailPromptZh: "若无领投方背书、且没有其他机构抢额度，你还会按当前条款跟进吗？",
      guardrailPromptEn: "Without the lead investor's endorsement, would you still proceed on unit economics alone?",
      resolution: res("bandwagon_effect"),
    },
    {
      key: "framing_effect",
      nameZh: "名义回报 vs 概率加权口径对照",
      nameEn: "Headline Multiple vs PW-MOI Gap",
      severity: framingTriggered ? "medium" : "low",
      triggered: framingTriggered,
      reasonZh: framingTriggered
        ? `龙头情景为 ${treeOutput.nominalUpsideMultiple}x，概率加权毛回报为 ${treeOutput.pwMoi.toFixed(2)}x。请检查失败情景与后续稀释。`
        : `概率加权毛回报为 ${treeOutput.pwMoi.toFixed(2)}x。`,
      reasonEn: framingTriggered
        ? `Market leader multiple is ${treeOutput.nominalUpsideMultiple}x. Gross PW-MOI is ${treeOutput.pwMoi.toFixed(2)}x. Review failure cases and dilution.`
        : `Gross PW-MOI is ${treeOutput.pwMoi.toFixed(2)}x.`,
      guardrailPromptZh: "IC 汇报请将 PW-MOI 与全概率分布放在名义回报之前展示。",
      guardrailPromptEn: "Present PW-MOI and full outcome distribution ahead of headline upside in IC.",
      resolution: res("framing_effect"),
    },
    {
      key: "availability_cascade",
      nameZh: "一手核实证据 vs 公开线索占比",
      nameEn: "Primary Evidence vs Public Leads Balance",
      severity: availTriggered ? "medium" : "low",
      triggered: availTriggered,
      reasonZh: availTriggered
        ? `未核实公开线索（${signals.publicLeadCount} 条）不少于一手已核实证据（${signals.verifiedEvidenceCount} 条），请勿用公开报道替代原始财务核查。`
        : "一手核实证据占比高于外部公开线索。",
      reasonEn: availTriggered
        ? `Unverified public leads (${signals.publicLeadCount}) equal or exceed verified primary evidence (${signals.verifiedEvidenceCount}).`
        : "Primary verified evidence outweighs unverified public leads.",
      guardrailPromptZh: "请确认核心结论基于公司原始财务/客户数据，而非媒体报道或行业热词。",
      guardrailPromptEn: "Confirm core thesis rests on primary financials/customer data rather than press/hype.",
      resolution: res("availability_cascade"),
    },
    {
      key: "gamblers_fallacy",
      nameZh: "估值重估催化剂缺失",
      nameEn: "Missing Re-Rating Catalysts",
      severity: gamblersTriggered ? "medium" : "low",
      triggered: gamblersTriggered,
      reasonZh: gamblersTriggered
        ? "尚未填写未来 6–12 个月可客观观测的估值重估催化剂。"
        : `已明确 ${model.zeusFrontPage.catalysts.length} 条可验证催化剂。`,
      reasonEn: gamblersTriggered
        ? "No concrete 6–12 month observable catalysts documented yet."
        : `${model.zeusFrontPage.catalysts.length} concrete catalysts documented.`,
      guardrailPromptZh: "列出未来 6–12 个月至少 1 个可客观观测的事件催化剂。",
      guardrailPromptEn: "List at least 1 observable 6–12 month catalyst.",
      resolution: res("gamblers_fallacy"),
    },
    {
      key: "dunning_kruger",
      nameZh: "资料覆盖度与置信度匹配检查",
      nameEn: "Coverage vs Confidence Calibration",
      severity: dkTriggered ? "high" : "low",
      triggered: dkTriggered,
      reasonZh: dkTriggered
        ? `资料完整度仅 ${Math.round(signals.coveragePct)}%（<60%），但评分较高或决策树不确定度（±${Math.round(avgUncertainty * 100)}%）设得过于收窄。`
        : "证据覆盖度与判断置信度基本匹配。",
      reasonEn: dkTriggered
        ? `Evidence coverage is only ${Math.round(signals.coveragePct)}% (<60%), yet score is high or tree uncertainty (±${Math.round(avgUncertainty * 100)}%) is overly tight.`
        : "Evidence coverage aligns with stated confidence.",
      guardrailPromptZh: "在资料覆盖度达到 60% 之前，建议放宽不确定区间并先补齐最敏感的 2 项尽调。",
      guardrailPromptEn: "Widen uncertainty bands and resolve the top-2 sensitivity diligence items before high-conviction sign-off.",
      resolution: res("dunning_kruger"),
    },
  ];

  // Zeus completeness (4 core elements + value trap if cheap-looking)
  const zeusChecks = [
    model.zeusFrontPage.whatChanged.trim().length > 0,
    model.zeusFrontPage.variantPerception.trim().length > 0,
    model.zeusFrontPage.marketMissing.trim().length > 0,
    model.zeusFrontPage.catalysts.length > 0,
    ...(model.zeusFrontPage.isCheapLooking ? [model.zeusFrontPage.valueTrapDefense.trim().length > 0] : []),
  ];
  const zeusCompletenessPct = Math.round((zeusChecks.filter(Boolean).length / zeusChecks.length) * 100);

  const triggeredCount = flags.filter((f) => f.triggered).length;
  const openHighCount = flags.filter((f) => f.triggered && f.severity === "high" && f.resolution.status === "open").length;

  const icGateStatus: BiasGuardrailOutput["icGateStatus"] =
    openHighCount > 0 ? "blocked_bias" : flags.some((f) => f.triggered && f.resolution.status === "open") || zeusCompletenessPct < 75 ? "needs_review" : "ready";

  return {
    flags,
    triggeredCount,
    openHighCount,
    zeusCompletenessPct,
    icGateStatus,
  };
}

export function buildDefaultPortfolioSimulatorInput(fundSize?: number | null): PortfolioSimulatorInput {
  return {
    fundSize: fundSize && fundSize > 0 ? fundSize : 50_000_000,
    portfolioCount: 50,
    reserveRatio: 0.40,
    outlierRate: 0.025,
    writeOffRate: 0.62,
    avgEntryPostMoney: 10_000_000,
    followOnStepUp: 3.5,
    outlierExitMultiple: 100,
    moderateExitMultiple: 3,
    managementFeePct: 0.02,
    fundLifeYears: 10,
    carryPct: 0.20,
    subscriptionLineMonths: 0,
  };
}

export function portfolioInputIssue(input: PortfolioSimulatorInput): "probabilities" | "parameters" | null {
  if (input.outlierRate < 0 || input.writeOffRate < 0 || input.writeOffRate > 0.95 ||
      input.outlierRate + input.writeOffRate > 1) return "probabilities";
  if (Object.keys(buildDefaultPortfolioSimulatorInput()).some(k => !Number.isFinite(input[k as keyof PortfolioSimulatorInput])) ||
      input.fundSize < 1 || input.avgEntryPostMoney < 1 || !Number.isInteger(input.portfolioCount) || input.portfolioCount < 1 ||
      input.reserveRatio < 0 || input.reserveRatio > 0.85 || input.followOnStepUp < 1 ||
      input.managementFeePct < 0 || input.managementFeePct > 0.05 || input.fundLifeYears < 1 || input.fundLifeYears > 15 ||
      input.carryPct < 0 || input.carryPct > 0.35 || input.outlierExitMultiple < 0 || input.moderateExitMultiple < 0 ||
      !Number.isInteger(input.subscriptionLineMonths) || input.subscriptionLineMonths < 0 || input.subscriptionLineMonths > 24 ||
      input.subscriptionLineMonths >= 12 * input.fundLifeYears) {
    return "parameters";
  }
  return null;
}

function evaluateReserveScenario(
  key: ReserveScenarioResult["key"],
  labelZh: string,
  labelEn: string,
  input: PortfolioSimulatorInput,
  reserveRatioOverride: number,
): ReserveScenarioResult {
  const fundSize = input.fundSize;
  const n = Math.max(1, Math.round(input.portfolioCount));
  const reserveRatio = clamp(reserveRatioOverride, 0, 0.85);
  const totalFees = fundSize * clamp(input.managementFeePct, 0, 0.05) * clamp(input.fundLifeYears, 1, 15);
  const investable = fundSize - totalFees;

  const initialCapital = investable * (1 - reserveRatio);
  const reserveCapital = investable * reserveRatio;
  const initialCheckSize = initialCapital / n;
  const initialOwnershipPct = (initialCheckSize / input.avgEntryPostMoney) * 100;

  const writeOffRate = clamp(input.writeOffRate, 0, 0.95);
  const survivorRate = Math.max(0.01, 1 - writeOffRate);
  const outlierRate = clamp(input.outlierRate, 0, survivorRate);
  const moderateRate = Math.max(0, survivorRate - outlierRate);

  const stepUp = Math.max(1, input.followOnStepUp);
  const outlierMult = input.outlierExitMultiple;
  const modMult = input.moderateExitMultiple;

  // Initial capital returns
  const initialReturn =
    initialCapital * outlierRate * outlierMult +
    initialCapital * moderateRate * modMult;

  // Reserve capital deployed pro-rata into survivors at stepUp valuation
  const reserveOutlierShare = outlierRate / survivorRate;
  const reserveModShare = moderateRate / survivorRate;
  const reserveReturn =
    reserveCapital * reserveOutlierShare * (outlierMult / stepUp) +
    reserveCapital * reserveModShare * (modMult / stepUp);

  const grossTotalValue = initialReturn + reserveReturn;
  const grossMoic = grossTotalValue / investable;
  const carry = Math.max(0, grossTotalValue - fundSize) * clamp(input.carryPct, 0, 0.35);
  const netTvpi = (grossTotalValue - carry) / fundSize;
  const lossRatioPct = ((initialCapital * writeOffRate) / fundSize) * 100;

  return {
    key,
    labelZh,
    labelEn,
    reserveRatio: round(reserveRatio, 2),
    initialCapital: Math.round(initialCapital),
    reserveCapital: Math.round(reserveCapital),
    initialCheckSize: Math.round(initialCheckSize),
    feasible: initialCheckSize < input.avgEntryPostMoney,
    initialOwnershipPct,
    grossTotalValue,
    grossMoic,
    netTvpi,
    lossRatioPct: round(lossRatioPct, 1),
  };
}

export function simulateVcPortfolio(input: PortfolioSimulatorInput): PortfolioSimulatorOutput {
  if (portfolioInputIssue(input)) throw new Error("invalid_portfolio_parameters");
  const p = clamp(input.outlierRate, 0, 1 - clamp(input.writeOffRate, 0, 0.95));
  const counts = [...new Set([10, 15, 20, 30, 50, 75, 100, input.portfolioCount])].sort((a, b) => a - b);
  const outlierCaptureCurve: OutlierCapturePoint[] = counts.map((n) => {
    const pZero = Math.pow(1 - p, n);
    const pOne = n * p * Math.pow(1 - p, n - 1);
    return {
      portfolioCount: n,
      probAtLeastOne: round((1 - pZero) * 100, 1),
      probAtLeastTwo: round(Math.max(0, 1 - pZero - pOne) * 100, 1),
    };
  });

  const currentScenario = evaluateReserveScenario("current", "当前配置", "Current Allocation", input, input.reserveRatio);
  const comparisonScenarios: ReserveScenarioResult[] = [
    evaluateReserveScenario("no_reserve", "0% 储备（全仓首投）", "0% Reserve (No Pro-Rata)", input, 0),
    evaluateReserveScenario("classical_60_40", "经典 60/40 储备", "Classical 60/40", input, 0.40),
    evaluateReserveScenario("heavy_pro_rata", "74% 重储备（跟投至 C 轮）", "74% Heavy Pro-Rata (thru C)", input, 0.74),
  ];

  const stageSurvivalFunnel = [
    { stage: "Seed", survivalPct: 100 },
    { stage: "2nd Round", survivalPct: 48 },
    { stage: "3rd Round", survivalPct: 30 },
    { stage: "4th Round", survivalPct: 15 },
    { stage: "5th Round", survivalPct: 9 },
    { stage: "6th Round", survivalPct: 3 },
  ];

  const subMonths = Math.max(0, input.subscriptionLineMonths || 0);
  const avgHoldYears = Math.min(6, input.fundLifeYears);
  // The facility covers only half the commitment. The other half is called
  // at inception. Interest reduces the terminal distribution before carry.
  const interest = input.fundSize * 0.5 * 0.06 * (subMonths / 12);
  const afterInterest = Math.max(0, currentScenario.grossTotalValue - interest);
  const carry = Math.max(0, afterInterest - input.fundSize) * input.carryPct;
  const unleveredIrr = Math.pow(currentScenario.netTvpi, 1 / avgHoldYears) - 1;
  const distribution = (afterInterest - carry) / input.fundSize;
  // Solve for the positive annual growth factor that compounds both calls
  // to the distribution. Both exponents are positive for valid inputs.
  let lo = 0;
  let hi = Math.max(1, Math.pow(2 * distribution, 1 / avgHoldYears));
  for (let i = 0; i < 64 && subMonths > 0; i++) {
    const factor = (lo + hi) / 2;
    const fv = 0.5 * (factor ** avgHoldYears + factor ** (avgHoldYears - subMonths / 12));
    if (fv < distribution) lo = factor;
    else hi = factor;
  }
  const withSubLineIrr = (lo + hi) / 2 - 1;
  const unleveredIrrPct = round(unleveredIrr * 100, 2);
  const withSubLineIrrPct = round(withSubLineIrr * 100, 2);
  const irrBoostBps = Math.round((withSubLineIrr - unleveredIrr) * 10_000);
  const change = (irrBoostBps > 0 ? "+" : "") + irrBoostBps;
  const subscriptionLineAlert =
    currentScenario.feasible && subMonths > 0
      ? {
          severity: subMonths >= 6 ? ("warning" as const) : ("info" as const),
          estimatedIrrBoostBps: irrBoostBps,
          unleveredIrrPct,
          withSubLineIrrPct,
          messageZh: `IRR 变动 ${change} 个基点。假设首期出资 50%，其余 50% 通过信贷线推迟 ${subMonths} 个月出资，按年息 6% 计息，持有 ${avgHoldYears} 年后一次分配。`,
          messageEn: `IRR change ${change} bps. Half called upfront, half delayed ${subMonths} months at 6% annual interest. Single distribution after ${avgHoldYears} years.`,
        }
      : null;

  const strategyArchetype: PortfolioSimulatorOutput["strategyArchetype"] =
    input.portfolioCount <= 20
      ? "concentrated_standard"
      : input.portfolioCount >= 45
        ? "systematic_power_law"
        : "balanced_hybrid";

  return {
    currentScenario,
    comparisonScenarios,
    outlierCaptureCurve,
    stageSurvivalFunnel,
    subscriptionLineAlert,
    iidAssumptionNoteZh: "前提说明：曲线基于固定概率 p、独立同分布试验假设；同赛道项目存在高度宏观与技术相关性，实际分散效果会低于理论值。",
    iidAssumptionNoteEn: "Assumption: Fixed probability p with independent trials; same-sector deals are correlated, reducing real-world diversification.",
    netMultipleDisclaimerZh: "毛倍数以投资本金（承诺额扣除管理费）为分母。静态净倍数扣除超出承诺额部分的业绩报酬，以承诺额为分母。核销占比为首投损失占承诺额比例。本表不计信贷利息。",
    netMultipleDisclaimerEn: "Gross MOIC divides gross value by committed capital less management fees. Net multiple deducts carry on profits above commitments and divides by commitments. Loss ratio is initial write-offs over commitments. Excludes financing interest.",
    strategyArchetype,
  };
}
