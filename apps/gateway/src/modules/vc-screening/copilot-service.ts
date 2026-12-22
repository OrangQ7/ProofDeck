import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { configuredAnthropicClient } from "./anthropic-client.js";
import { VC_OPENAI_MODEL, verifiedChat, VcOpenAIError } from "./openai-model.js";

import { VcInstitutionalMemoryService } from "./institutional-memory-service.js";
import { VcImportError } from "./import-service.js";
import { computeScreeningResult, type ReviewContext } from "./rubric-service.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";

export interface CopilotRuntimeConfig {
  provider: "local" | "openai" | "anthropic";
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  model?: string | undefined;
}

export type CopilotProposalType =
  | "override_score"
  | "add_partner_note"
  | "add_memory"
  | "update_compare_insight"
  | "update_chart_view";

export interface CopilotProposal {
  id: string;
  type: CopilotProposalType;
  title: string;
  detail: string;
  impact: string;
  payload: Record<string, unknown>;
}

export interface CopilotProposeInput {
  instruction: string;
  dealIds: string[];
  locale?: "zh" | "en" | undefined;
  currentInsights?: string[] | undefined;
  hiddenDealIds?: string[] | undefined;
  focusDimensions?: string[] | undefined;
}

export interface CopilotProposeResult {
  reply: string;
  engine: string;
  proposals: CopilotProposal[];
}

export interface CopilotApplyResult {
  applied: Array<{
    id: string;
    type: CopilotProposalType;
    ok: boolean;
    summary: string;
    error?: string;
  }>;
  refreshDealIds: string[];
  compareInsights?: string[] | undefined;
  chartView?: {
    focusDimensions?: string[] | undefined;
    hiddenDealIds?: string[] | undefined;
  } | undefined;
}

const DIMENSION_LABELS: Record<string, { zh: string; en: string }> = {
  team: { zh: "团队", en: "Team" },
  problem: { zh: "痛点", en: "Problem" },
  market: { zh: "市场", en: "Market" },
  product: { zh: "产品", en: "Product" },
  traction: { zh: "商业化", en: "Traction" },
  business_gtm: { zh: "商业模式/GTM", en: "Business/GTM" },
  competition_moat: { zh: "竞争/护城河", en: "Moat" },
  financing_deal: { zh: "融资条款", en: "Financing" },
};

const VALID_DIMENSIONS = new Set(Object.keys(DIMENSION_LABELS));

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return typeof raw === "string" ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const NOTE_COMMAND = /^(?:(?:请|帮我|请帮我)?\s*(?:添加|新增|写入|记录|加上)\s*(?:一条)?\s*(?:合伙人|IC|项目)?\s*备注|add\s+(?:a\s+)?(?:partner\s+)?note)\s*[:：]\s*/iu;

function noteBody(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim().replace(NOTE_COMMAND, "").trim() : "";
  if (!text) throw new VcImportError("note_text_required", 422);
  return text;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class VcCopilotService {
  private readonly memory: VcInstitutionalMemoryService;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly workspace: VcCompanyWorkspaceService,
    private readonly getRuntimeConfig: () => CopilotRuntimeConfig
  ) {
    this.memory = new VcInstitutionalMemoryService(sqlite);
  }

  async propose(input: CopilotProposeInput): Promise<CopilotProposeResult> {
    const instruction = input.instruction.trim();
    if (!instruction) throw new VcImportError("copilot_instruction_required", 422);
    const dealIds = [...new Set(input.dealIds.filter(Boolean))];
    if (!dealIds.length) throw new VcImportError("copilot_deals_required", 422);

    const locale = input.locale === "en" ? "en" : "zh";
    const dealsCtx = dealIds
      .map((id) => {
        try {
          const ws = this.workspace.company(id);
          const latestRun = ws.runs.find((r) => r.id === ws.deal.latestRunId && r.status === "completed");
          return {
            dealId: ws.deal.id,
            runId: latestRun?.id ?? null,
            companyName: ws.deal.companyName,
            stage: ws.deal.stage,
            sector: ws.deal.sector ?? "",
            screeningScore: ws.deal.screeningScore ?? null,
            suggestedResult: ws.deal.suggestedResult ?? null,
            conflictCount: ws.conflicts.length,
            criteria: (latestRun?.criteria ?? []).map((c) => ({
              dimensionKey: c.dimensionKey,
              criterionKey: c.criterionKey,
              label: c.label,
              rawScore: c.rawScore,
              rationale: c.rationale.slice(0, 140),
            })),
          };
        } catch {
          return null;
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (dealsCtx.length !== dealIds.length) throw new VcImportError("vc_deal_not_found", 404);

    // Treat an explicit note as literal text. Words inside it must never trigger
    // score edits, memory writes, or chart actions.
    const cfg = this.getRuntimeConfig();
    let result: CopilotProposeResult | null = null;
    if (cfg.provider === "openai" && !NOTE_COMMAND.test(instruction)) {
      if (!cfg.apiKey) throw new VcOpenAIError("auth");
      result = await this.proposeWithLlm(cfg, instruction, dealsCtx, input, locale);
      if (!result) throw new VcOpenAIError("invalid");
    } else if (cfg.provider === "anthropic" && cfg.apiKey && !NOTE_COMMAND.test(instruction)) {
      try {
        result = await this.proposeWithLlm(cfg, instruction, dealsCtx, input, locale);
      } catch {
        // Fall back to deterministic local parsing when the model is unavailable.
      }
    }
    result ??= this.proposeLocally(instruction, dealsCtx, input, locale);
    for (const p of result.proposals) {
      if (p.type === "add_memory") {
        p.title = locale === "zh" ? "创建机构记忆候选" : "Create memory candidate";
        p.detail = String(p.payload.content ?? "").trim();
        p.impact = locale === "zh" ? "复核并审批后才会用于其他项目。" : "Only used after review and approval.";
      }
      if (p.type !== "add_partner_note" && p.type !== "override_score") continue;
      const target = dealsCtx.find((d) => d.dealId === p.payload.dealId);
      if (!target) throw new VcImportError("copilot_unknown_deal", 422);
      if (p.type === "add_partner_note") {
        p.payload.text = p.detail = noteBody(p.payload.text);
        p.title = locale === "zh" ? "写入项目备注 · " + target.companyName : "Partner note · " + target.companyName;
        p.impact = locale === "zh" ? "确认后写入项目讨论，保留记录人和时间。" : "Save to project notes with the author and time.";
      } else {
        const criterion = target.criteria.find((c) => c.criterionKey === p.payload.criterionKey);
        if (!criterion || !target.runId) throw new VcImportError("vc_unknown_criterion", 422);
        const next = p.payload.newScore;
        if (typeof next !== "number" || !Number.isFinite(next) || next < 0 || next > 4) throw new VcImportError("vc_score_out_of_range", 422);
        p.payload.runId = target.runId;
        p.payload.previousScore = criterion.rawScore;
        p.payload.criterionLabel = criterion.label;
        p.payload.newScore = round2(next);
        p.title = [target.companyName, criterion.label, (criterion.rawScore ?? "—") + " → " + p.payload.newScore].join(" · ");
        p.detail = String(p.payload.reason ?? p.detail);
      }
    }
    return result;
  }

  apply(input: {
    proposals: CopilotProposal[];
    actor?: string | undefined;
    currentInsights?: string[] | undefined;
    hiddenDealIds?: string[] | undefined;
    focusDimensions?: string[] | undefined;
  }): CopilotApplyResult {
    const actor = input.actor?.trim() || "web-user";
    const applied: CopilotApplyResult["applied"] = [];
    const refreshDealIds = new Set<string>();
    let compareInsights = input.currentInsights ? [...input.currentInsights] : undefined;
    let nextFocusDimensions: string[] | undefined;
    let nextHiddenDealIds: string[] | undefined;
    let hasChartViewUpdate = false;

    for (const p of input.proposals) {
      try {
        if (p.type === "override_score") {
          const dealId = String(p.payload.dealId ?? "");
          const criterionKey = String(p.payload.criterionKey ?? "");
          const newScore = typeof p.payload.newScore === "number" ? p.payload.newScore : NaN;
          const reason = String(p.payload.reason ?? p.detail ?? "").trim();
          if (!reason) throw new VcImportError("vc_override_reason_required", 422);
          const res = this.overrideCriterionScore({ dealId, criterionKey, newScore, reason, actor,
            runId: p.payload.runId, previousScore: p.payload.previousScore });
          refreshDealIds.add(dealId);
          applied.push({
            id: p.id,
            type: p.type,
            ok: true,
            summary: "评分已更新　" + (res.beforeScore ?? "—") + " → " + res.afterScore,
          });
        } else if (p.type === "add_partner_note") {
          const dealId = String(p.payload.dealId ?? "");
          const text = noteBody(p.payload.text);
          const tag = String(p.payload.tag ?? "ic_note").trim();
          this.addPartnerNote(dealId, text, tag, actor);
          refreshDealIds.add(dealId);
          applied.push({ id: p.id, type: p.type, ok: true, summary: "已写入项目备注" });
        } else if (p.type === "add_memory") {
          const content = String(p.payload.content ?? "").trim();
          const dimensionKey = p.payload.dimensionKey && VALID_DIMENSIONS.has(String(p.payload.dimensionKey))
            ? String(p.payload.dimensionKey)
            : undefined;
          const sector = p.payload.sector ? String(p.payload.sector).trim() : undefined;
          const stage = p.payload.stage ? String(p.payload.stage).trim() : undefined;
          const reason = String(p.payload.reason ?? "Confirmed via VC Copilot decision card").trim();
          this.memory.create({
            memoryType: "fund",
            content,
            ...(dimensionKey ? { dimensionKey } : {}),
            ...(sector ? { sector } : {}),
            ...(stage ? { stage } : {}),
            actor,
            reason,
          });
          // A proposal is a candidate; the ledger owns the two independent review steps.
          applied.push({ id: p.id, type: p.type, ok: true, summary: "已创建机构记忆候选，等待复核与审批" });
        } else if (p.type === "update_compare_insight") {
          const mode = String(p.payload.mode ?? "append");
          const items = Array.isArray(p.payload.insights)
            ? p.payload.insights.map((x) => String(x).trim()).filter(Boolean)
            : p.payload.text
              ? [String(p.payload.text).trim()]
              : [];
          if (mode === "replace") {
            compareInsights = items;
          } else {
            compareInsights = [...(compareInsights ?? []), ...items];
          }
          applied.push({ id: p.id, type: p.type, ok: true, summary: `已更新横向对比洞察 (${compareInsights.length} 条)` });
        } else if (p.type === "update_chart_view") {
          const nextFocus = Array.isArray(p.payload.focusDimensions)
            ? p.payload.focusDimensions.map(String).filter((d) => VALID_DIMENSIONS.has(d))
            : undefined;
          const nextHidden = Array.isArray(p.payload.hiddenDealIds)
            ? p.payload.hiddenDealIds.map(String)
            : undefined;
          if (nextFocus !== undefined) nextFocusDimensions = nextFocus;
          if (nextHidden !== undefined) nextHiddenDealIds = nextHidden;
          hasChartViewUpdate = true;
          applied.push({ id: p.id, type: p.type, ok: true, summary: "已联动更新雷达图与指标表视图" });
        } else {
          applied.push({ id: p.id, type: p.type, ok: false, summary: "未知决策类型", error: "unsupported_type" });
        }
      } catch (err) {
        applied.push({
          id: p.id,
          type: p.type,
          ok: false,
          summary: "执行失败",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      applied,
      refreshDealIds: [...refreshDealIds],
      compareInsights,
      chartView: hasChartViewUpdate
        ? { focusDimensions: nextFocusDimensions, hiddenDealIds: nextHiddenDealIds }
        : undefined,
    };
  }

  private overrideCriterionScore(input: {
    dealId: string;
    criterionKey: string;
    newScore: number;
    runId: unknown;
    previousScore: unknown;
    reason: string;
    actor: string;
  }): { beforeScore: number | null; afterScore: number; screeningScore: number | null; suggestedResult: string } {
    if (!Number.isFinite(input.newScore) || input.newScore < 0 || input.newScore > 4) {
      throw new VcImportError("vc_score_out_of_range", 422);
    }
    const clampedScore = round2(input.newScore);
    const deal = this.sqlite
      .prepare("SELECT id, fund_id FROM deals WHERE id=? AND deleted_at IS NULL")
      .get(input.dealId) as { id: string; fund_id: string } | undefined;
    if (!deal) throw new VcImportError("vc_deal_not_found", 404);

    const run = this.sqlite
      .prepare("SELECT id FROM screening_runs WHERE deal_id=? AND status='completed' AND deleted_at IS NULL ORDER BY completed_at DESC,id DESC LIMIT 1")
      .get(input.dealId) as { id: string } | undefined;
    if (!run) throw new VcImportError("vc_screening_run_not_found", 404);

    const targetRow = this.sqlite
      .prepare("SELECT id, raw_score, rationale FROM dimension_scores WHERE screening_run_id=? AND criterion_key=?")
      .get(run.id, input.criterionKey) as { id: string; raw_score: number | null; rationale: string } | undefined;
    if (!targetRow) throw new VcImportError("vc_unknown_criterion", 404);

    const beforeScore = targetRow.raw_score === null ? null : Number(targetRow.raw_score);
    if (input.runId !== run.id || input.previousScore !== beforeScore) {
      throw new VcImportError("copilot_stale_score", 409);
    }
    const strippedOld = targetRow.rationale.replace(/^\[(?:GP )?人工覆写[^\]]*\]\s*/u, "");
    const nextRationale = "[人工覆写 · " + input.actor + " · 原分 " + (beforeScore ?? "—") + " → " + clampedScore + "] " + input.reason + "｜原评估：" + strippedOld;
    const now = Date.now();

    let nextScreeningScore: number | null = null;
    let nextSuggested = "watch";

    this.sqlite.transaction(() => {
      // A recorded decision or reviewed memory freezes its supporting run.
      this.memory.assertRunMutable(run.id);
      this.sqlite
        .prepare("UPDATE dimension_scores SET raw_score=?, normalized_score=?, rationale=?, updated_at=? WHERE id=?")
        .run(clampedScore, round2((clampedScore / 4) * 100), nextRationale, now, targetRow.id);

      // Recompute overall weighted screening_score & suggested_result on screening_results
      const allScores = this.sqlite
        .prepare("SELECT raw_score, evidence_ids, criterion_snapshot FROM dimension_scores WHERE screening_run_id=?")
        .all(run.id) as Array<{ raw_score: number | null; evidence_ids: string; criterion_snapshot: string }>;

      const resultRow = this.sqlite
        .prepare("SELECT id, fund_fit, critical_risk_count, computation_snapshot FROM screening_results WHERE screening_run_id=?")
        .get(run.id) as { id: string; fund_fit: Parameters<typeof computeScreeningResult>[1]; critical_risk_count: number; computation_snapshot: string } | undefined;

      if (!resultRow) throw new VcImportError("vc_screening_run_not_found", 404);
      const items = allScores.map((s) => ({
        rawScore: s.raw_score === null ? null : Number(s.raw_score),
        evidenceCount: parseJson<unknown[]>(s.evidence_ids, []).length,
        weightBps: Number(parseJson<{ weightBps?: number }>(s.criterion_snapshot, {}).weightBps ?? 0),
      }));
      // A manual score changes the ranking, not the supporting evidence.
      // Reuse the exact rule version and computation used by rubric.reproduce().
      const snap = parseJson<Record<string, unknown>>(resultRow.computation_snapshot, {});
      const computation = computeScreeningResult(items, resultRow.fund_fit, resultRow.critical_risk_count, String(snap.decisionRule ?? "v1"), snap.reviewContext as ReviewContext | undefined);
      nextScreeningScore = computation.screeningScore;
      nextSuggested = computation.suggestedResult;
      const evidenceCoverage = computation.evidenceCoverage;

      this.sqlite
        .prepare("UPDATE screening_results SET screening_score=?, evidence_coverage=?, suggested_result=?, computation_snapshot=?, updated_at=? WHERE id=?")
        .run(
          nextScreeningScore,
          evidenceCoverage,
          nextSuggested,
          JSON.stringify({ ...snap, ...computation, lastHumanOverrideAt: new Date(now).toISOString() }),
          now,
          resultRow.id
        );

      this.sqlite
        .prepare(
          "INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,reason,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"
        )
        .run(
          randomUUID(),
          deal.fund_id,
          deal.id,
          input.actor,
          "score.human_override",
          "dimension_score",
          targetRow.id,
          JSON.stringify({ criterionKey: input.criterionKey, rawScore: beforeScore }),
          JSON.stringify({ criterionKey: input.criterionKey, rawScore: clampedScore, screeningScore: nextScreeningScore }),
          input.reason,
          now,
          now,
          now
        );
    })();

    return {
      beforeScore,
      afterScore: clampedScore,
      screeningScore: nextScreeningScore,
      suggestedResult: nextSuggested,
    };
  }

  private addPartnerNote(dealId: string, text: string, tag: string, actor: string): void {
    if (!text) throw new VcImportError("note_text_required", 422);
    const row = this.sqlite
      .prepare("SELECT fund_id FROM deals WHERE id=? AND deleted_at IS NULL")
      .get(dealId) as { fund_id: string } | undefined;
    if (!row) throw new VcImportError("vc_deal_not_found", 404);
    const now = Date.now();
    this.sqlite
      .prepare(
        "INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
      )
      .run(randomUUID(), row.fund_id, dealId, actor, "deal.partner_note", "deal", dealId, JSON.stringify({ text, tag }), now, now, now);
  }

  private async proposeWithLlm(
    cfg: CopilotRuntimeConfig,
    instruction: string,
    dealsCtx: Array<{
      dealId: string;
      companyName: string;
      stage: string;
      sector: string;
      screeningScore: number | null;
      suggestedResult: string | null;
      conflictCount: number;
      criteria: Array<{ dimensionKey: string; criterionKey: string; label: string; rawScore: number | null; rationale: string }>;
    }>,
    input: CopilotProposeInput,
    locale: "zh" | "en"
  ): Promise<CopilotProposeResult | null> {
    const systemPrompt = `You are the ProofDeck VC Screening Copilot for a GP/Partner team.
Given the user's natural-language instruction and the current deal(s) context, generate a concise reply AND a list of crisp, confirmable decision proposals (JSON only, no markdown fences).

Supported proposal types and exact payload schemas:
1. "override_score":
   payload: { "dealId": "<exact dealId>", "criterionKey": "<exact criterionKey from context>", "newScore": <number 0..4, e.g. 2.5 or 3>, "reason": "<concise rationale>" }
   Note: If the user mentions a whole dimension (like "产品" / "product"), you may propose overriding both criteria in that dimension or the most relevant criterion.
2. "add_partner_note":
   payload: { "dealId": "<exact dealId>", "tag": "ic_note" | "dd_question" | "conviction" | "red_flag", "text": "<concise partner note>" }
3. "add_memory":
   payload: { "content": "<reusable fund-level investment rule or discipline>", "dimensionKey": "<optional: team|problem|market|product|traction|business_gtm|competition_moat|financing_deal>", "sector": "<optional>", "stage": "<optional>", "reason": "<why saving to institutional memory>" }
4. "update_compare_insight":
   payload: { "mode": "append" | "replace", "insights": ["<bullet 1>", "<bullet 2>"] }
5. "update_chart_view":
   payload: { "focusDimensions": ["<dimensionKey>", ...], "hiddenDealIds": ["<dealId>", ...] }
   (Omit a field if unchanged; pass [] to clear focus or show all deals.)

Return strict JSON:
{
  "reply": "<1-2 sentence summary in ${locale === "zh" ? "Chinese" : "English"}>",
  "proposals": [
    {
      "type": "...",
      "title": "<short clear decision title, e.g. 调整评分：灵犀智造 · 产品质量 4 → 2.5>",
      "detail": "<exact change content / before -> after / rule text>",
      "impact": "<what charts, scores, memory, or reports will update>",
      "payload": { ... }
    }
  ]
}
Only emit proposals that directly match the user's request. Never invent fake dealIds or criterionKeys.`;

    const userPrompt = JSON.stringify({
      instruction,
      currentCompareInsights: input.currentInsights ?? [],
      currentHiddenDealIds: input.hiddenDealIds ?? [],
      currentFocusDimensions: input.focusDimensions ?? [],
      deals: dealsCtx,
    });

    let rawText = "";
    let actualModel = cfg.model || "default";
    if (cfg.provider === "openai") {
      const model = VC_OPENAI_MODEL;
      const baseUrl = (cfg.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
      const body: Record<string, unknown> = {
        model,
        max_completion_tokens: 1800,
        ...(new URL(baseUrl).hostname === "api.openai.com" ? {store:false} : {}),
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        response_format: { type: "json_object" },
      };
      const data = await verifiedChat(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(body),
      }, model);
      actualModel = data.model as string;
      rawText = data.choices?.[0]?.message?.content ?? "";
    } else if (cfg.provider === "anthropic") {
      const client = configuredAnthropicClient(cfg.apiKey, cfg.baseUrl);
      const msg = await client.messages.create({
        model: cfg.model || "claude-sonnet-4-6",
        max_tokens: 1800,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
      rawText = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
    }

    const parsed = extractJsonObject(rawText);
    if (!parsed || !Array.isArray(parsed.proposals)) return null;

    const proposals: CopilotProposal[] = parsed.proposals
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
      .map((p) => ({
        id: randomUUID(),
        type: String(p.type) as CopilotProposalType,
        title: String(p.title ?? "建议操作"),
        detail: String(p.detail ?? ""),
        impact: String(p.impact ?? "确认后实时更新界面与导出报告"),
        payload: (p.payload && typeof p.payload === "object" ? p.payload : {}) as Record<string, unknown>,
      }))
      .filter((p) =>
        ["override_score", "add_partner_note", "add_memory", "update_compare_insight", "update_chart_view"].includes(p.type)
      );

    return {
      reply: String(parsed.reply ?? (locale === "zh" ? "已为你拆解出以下待确认决策，勾选确认后将联动更新图表与报告：" : "Here are the proposed changes for your confirmation:")),
      engine: `${cfg.provider}:${actualModel}`,
      proposals,
    };
  }

  private proposeLocally(
    instruction: string,
    dealsCtx: Array<{
      dealId: string;
      companyName: string;
      criteria: Array<{ dimensionKey: string; criterionKey: string; label: string; rawScore: number | null }>;
    }>,
    input: CopilotProposeInput,
    locale: "zh" | "en"
  ): CopilotProposeResult {
    const proposals: CopilotProposal[] = [];
    const lower = instruction.toLowerCase();

    if (NOTE_COMMAND.test(instruction)) {
      if (dealsCtx.length !== 1) {
        return { reply: locale === "zh" ? "请打开对应项目再添加项目备注。" : "Open one deal to add a partner note.", engine: "local-parser", proposals: [] };
      }
      return {
        reply: locale === "zh" ? "请核对以下备注后确认写入。" : "Review this note before saving.",
        engine: "local-parser",
        proposals: [{
          id: randomUUID(), type: "add_partner_note", title: "", detail: "", impact: "",
          payload: { dealId: dealsCtx[0]!.dealId, tag: "ic_note", text: instruction },
        }],
      };
    }

    // A change to a specific deal must never default to the first comparison.
    const targets = dealsCtx.filter((d) => {
      const short = d.companyName.split(/\s+/)[0]!.toLowerCase();
      return lower.includes(d.companyName.toLowerCase()) || (short.length >= 2 && lower.includes(short));
    });
    const matchedDeal = dealsCtx.length === 1 ? dealsCtx[0] : targets.length === 1 ? targets[0] : undefined;
    const scoreMatch = instruction.match(/(?:降到|调到|改为|打|设为|score\s*(?:to|=)?)\s*(\d+(?:\.\d+)?)\s*分?/iu);
    const askTarget: CopilotProposeResult = {
      reply: locale === "zh" ? "请明确写出一家目标公司。" : "Please specify exactly one company.",
      engine: "local-parser", proposals: [],
    };
    if (scoreMatch) {
      if (!matchedDeal) return askTarget;
      const newScore = Number(scoreMatch[1]);
      if (!/分|score/i.test(scoreMatch[0]) && !/分(?:数)?\s*$/u.test(instruction.slice(0, scoreMatch.index))) {
        return { reply: locale === "zh" ? "如需调整评分，请写明维度和分数。" : "Specify the dimension and score to adjust.", engine: "local-parser", proposals: [] };
      }
      const dimKeywords: Array<[string, RegExp]> = [
        ["team", /团队|founder|创始人|team/i],
        ["problem", /痛点|需求|problem/i],
        ["market", /市场|空间|market/i],
        ["product", /产品|交付|落地|技术|product/i],
        ["traction", /商业化|营收|arr|增长|留存|traction/i],
        ["business_gtm", /商业模式|毛利|gtm|销售|渠道/i],
        ["competition_moat", /竞争|护城河|壁垒|moat/i],
        ["financing_deal", /融资|估值|条款|financing/i],
      ];
      const matchedDim = dimKeywords.find(([, re]) => re.test(instruction.slice(0, scoreMatch.index)))?.[0];
      const criterion = matchedDeal.criteria.find((c) => c.dimensionKey === matchedDim);
      if (!criterion) {
        return { reply: locale === "zh" ? "未找到可调整的评分项，请核对维度和初筛状态。" : "No matching criterion. Check the dimension and screening status.", engine: "local-parser", proposals: [] };
      }
      proposals.push({
        id: randomUUID(),
        type: "override_score",
        title: "",
        detail: instruction,
        impact: locale === "zh" ? "重算项目总分，保留原始引文。" : "Recalculate the score while preserving citations.",
        payload: { dealId: matchedDeal.dealId, criterionKey: criterion.criterionKey, newScore, reason: instruction },
      });
    }

    // 3. Detect institutional memory intent
    if (/记住|记忆|规则|纪律|以后凡是|memory|rule/i.test(instruction)) {
      proposals.push({
        id: randomUUID(),
        type: "add_memory",
        title: "",
        detail: instruction,
        impact: "",
        payload: {
          content: instruction,
          reason: "Confirmed via VC Copilot",
        },
      });
    }

    // 4. Detect chart hide / show or focus intent
    const hideIntent = /隐藏|去掉|先不看|hide/i.test(instruction);
    const showAllIntent = /全部显示|恢复显示|取消隐藏|show all/i.test(instruction);
    const focusDims = Object.entries({
      team: /团队|team/i,
      problem: /痛点|problem/i,
      market: /市场|market/i,
      product: /产品|product/i,
      traction: /商业化|traction/i,
      business_gtm: /商业模式|gtm/i,
      competition_moat: /竞争|护城河|moat/i,
      financing_deal: /融资|估值|条款|financing/i,
    })
      .filter(([, re]) => re.test(instruction))
      .map(([k]) => k);

    if (hideIntent || showAllIntent || (/突出|高亮|聚焦|只看|focus|highlight/i.test(instruction) && focusDims.length)) {
      if (hideIntent && !showAllIntent && !matchedDeal) return askTarget;
      const nextHidden = showAllIntent
        ? []
        : hideIntent
          ? [...new Set([...(input.hiddenDealIds ?? []), matchedDeal!.dealId])]
          : input.hiddenDealIds;
      proposals.push({
        id: randomUUID(),
        type: "update_chart_view",
        title: locale === "zh" ? "调整雷达图与对比表视图" : "Update Radar & Table View",
        detail: showAllIntent
          ? "恢复显示全部对比公司并清除高亮"
          : [
              hideIntent && matchedDeal ? `隐藏公司：${matchedDeal.companyName}` : null,
              focusDims.length ? `高亮聚焦维度：${focusDims.map((d) => DIMENSION_LABELS[d]?.zh ?? d).join("、")}` : null,
            ]
              .filter(Boolean)
              .join("；"),
        impact: locale === "zh" ? "叠加雷达图、16 指标表及导出汇报图将实时重绘" : "Radar chart and table will immediately re-render",
        payload: {
          hiddenDealIds: nextHidden,
          focusDimensions: showAllIntent ? [] : focusDims.length ? focusDims : input.focusDimensions,
        },
      });
    }

    // Only an explicit instruction can propose a write. Questions stay read-only.
    const insight = instruction.match(/^(?:(?:请|帮我)?(?:添加|新增|记录|写入)(?:一条)?(?:对比|早会)?洞察|add (?:an? )?(?:comparison )?insight)\s*[:：]\s*(.+)$/iu);
    if (insight && dealsCtx.length > 1) {
      const text = insight[1]!.trim();
      proposals.push({
        id: randomUUID(), type: "update_compare_insight",
        title: locale === "zh" ? "追加横向对比早会洞察" : "Add Comparison Insight",
        detail: text,
        impact: locale === "zh" ? "确认后写入项目对比和导出报告。" : "Added to the comparison and report after confirmation.",
        payload: { mode: "append", insights: [text] },
      });
    }
    if (!proposals.length) {
      return {
        reply: locale === "zh"
          ? "本地模式可以执行明确操作，例如「添加项目备注：核对合同」。开放式分析需在基金设置中连接模型。本次没有修改项目。"
          : "Local mode supports commands such as “Add note: Check contracts”. For open-ended analysis, connect a model in Fund settings. Nothing was changed.",
        engine: "local-parser", proposals: [],
      };
    }

    return {
      reply: locale === "zh"
        ? `已解析你的指令并生成 ${proposals.length} 项操作，请勾选并确认。`
        : `Parsed your instruction into ${proposals.length} confirmable decision(s):`,
      engine: "local-parser",
      proposals,
    };
  }
}
