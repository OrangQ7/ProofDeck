import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";

import { createDatabase } from "../src/infrastructure/database/client.js";
import { FilesService } from "../src/modules/files/service.js";
import { VcScreeningRepository } from "../src/modules/vc-screening/repository.js";
import { VcImportError, VcImportService } from "../src/modules/vc-screening/import-service.js";
import { VcEvidenceService } from "../src/modules/vc-screening/evidence-service.js";
import { VcClaimService } from "../src/modules/vc-screening/claim-service.js";
import { VcRubricService } from "../src/modules/vc-screening/rubric-service.js";
import { VcCompanyWorkspaceService } from "../src/modules/vc-screening/workspace-service.js";
import { VcInstitutionalMemoryService } from "../src/modules/vc-screening/institutional-memory-service.js";
import { VcReportService } from "../src/modules/vc-screening/report-service.js";
import { VcExternalDdService } from "../src/modules/vc-screening/external-dd-service.js";
import { VcIntakeService } from "../src/modules/vc-screening/intake-service.js";
import { VcCopilotService, type CopilotProposal } from "../src/modules/vc-screening/copilot-service.js";
import { VcDealAnalyticsService } from "../src/modules/vc-screening/deal-diagnostics-service.js";
import { VcDdWorkflowService } from "../src/modules/vc-screening/dd-workflow-service.js";
import { VcValuationDraftService, valuationTemplate } from "../src/modules/vc-screening/valuation-draft-service.js";
import type { ValuationModelInput } from "../src/modules/vc-screening/valuation-engine.js";
import type { WaterfallModelInput } from "../src/modules/vc-screening/waterfall-engine.js";
import { VcFinancialForensicsService } from "../src/modules/vc-screening/financial-forensics-service.js";
import type { FinancialForensicsInput } from "../src/modules/vc-screening/financial-forensics-engine.js";
import { VcDecisionPortfolioService } from "../src/modules/vc-screening/decision-portfolio-service.js";
import type { DealDecisionModelInput, PortfolioSimulatorInput } from "../src/modules/vc-screening/decision-portfolio-engine.js";
import { AnthropicStructuredScreeningRuntime } from "../src/modules/vc-screening/anthropic-screening-runtime.js";
import { LocalEvidenceScreeningRuntime, OpenAiStructuredScreeningRuntime, VcScreeningAgentService } from "../src/modules/vc-screening/screening-agent-service.js";
import { createPdfVisionParserFromEnv } from "../src/modules/vc-screening/pdf-vision-parser.js";
import { vcScreeningRoutes } from "../src/modules/vc-screening/routes.js";
import { actorOf, vcMemoryRoutes } from "../src/modules/vc-screening/memory-routes.js";
import { vcReportRoutes } from "../src/modules/vc-screening/report-routes.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { FastifyInstance } from "fastify";
const PORT = Number(process.env.VC_GATEWAY_PORT || 4318);
const OUTPUTS_ROOT = fileURLToPath(new URL("../../../../../outputs", import.meta.url));
const DATA_DIR = resolve(process.env.VC_WEB_DATA_DIR || join(OUTPUTS_ROOT, "vc-web-data"));
const EXAMPLES = fileURLToPath(new URL("../../../examples", import.meta.url));
const MIGRATIONS_DIR = fileURLToPath(new URL("../drizzle", import.meta.url));

interface WebRuntimeConfig {
  provider: "local" | "openai" | "anthropic";
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  model?: string | undefined;
  pdfVisionMode: "auto" | "all" | "off";
}



function buildRuntime(cfg?: WebRuntimeConfig) {
  if (cfg?.provider === "openai" && cfg.apiKey && cfg.baseUrl && cfg.model) {
    return new OpenAiStructuredScreeningRuntime({ apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: cfg.model });
  }
  if (cfg?.provider === "anthropic" && cfg.apiKey) {
    return new AnthropicStructuredScreeningRuntime({ apiKey: cfg.apiKey, baseUrl: cfg.baseUrl || undefined, model: cfg.model || undefined });
  }
  if (cfg?.provider === "local") return new LocalEvidenceScreeningRuntime();
  if (process.env.NXCORE_AI_API_KEY && process.env.NXCORE_AI_BASE_URL && process.env.NXCORE_AI_MODEL) {
    return new OpenAiStructuredScreeningRuntime({
      apiKey: process.env.NXCORE_AI_API_KEY,
      baseUrl: process.env.NXCORE_AI_BASE_URL,
      model: process.env.NXCORE_AI_MODEL,
    });
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return new AnthropicStructuredScreeningRuntime({
      apiKey: process.env.ANTHROPIC_API_KEY,
      baseUrl: process.env.NXCORE_AI_BASE_URL || undefined,
      model: process.env.NXCORE_AI_MODEL || undefined,
    });
  }
  return new LocalEvidenceScreeningRuntime();
}

function buildVisionParser(cfg?: WebRuntimeConfig) {
  if (!cfg || cfg.pdfVisionMode === "off" || cfg.provider === "local" || !cfg.apiKey) {
    return createPdfVisionParserFromEnv();
  }
  process.env.NXCORE_VC_PDF_VISION = cfg.pdfVisionMode;
  return createPdfVisionParserFromEnv(
    cfg.provider === "anthropic"
      ? { api: "anthropic-messages", apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: cfg.model }
      : { api: "openai-completions", apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: cfg.model }
  );
}

async function registerWorkspace(app: FastifyInstance, directory: string, demo: boolean) {
  const RUNTIME_CONFIG_PATH = join(directory, "runtime-config.json");
  await mkdir(directory, { recursive: true });
  const { db, sqlite } = createDatabase(join(directory, "vc-web.sqlite"), MIGRATIONS_DIR);
  app.addHook("onClose", async () => sqlite.close());
  const filesService = new FilesService(db, directory);
  filesService.initializeCatalog();

  const repository = new VcScreeningRepository(sqlite);
  repository.ensureDefaultFund();

  let runtimeCfg: WebRuntimeConfig = demo ? { provider: "local", pdfVisionMode: "off" } : await readFile(RUNTIME_CONFIG_PATH, "utf8")
    .then((text) => JSON.parse(text) as WebRuntimeConfig)
    .catch(() => ({ provider: "local", pdfVisionMode: "auto" }));

  const reserved = new Set<string>();
  if (!demo) {
    for (const name of ["Chengchuan-Seed.pdf", "Chengchuan-Finance.pdf"]) {
      const bytes = await readFile(join(EXAMPLES, name)).catch(() => null);
      if (bytes) reserved.add(createHash("sha256").update(bytes).digest("hex"));
    }
  }
  const imports = new VcImportService(sqlite, filesService, reserved);
  const evidence = new VcEvidenceService(sqlite, filesService);
  const claims = new VcClaimService(sqlite);
  // Re-derive stored claims once per extractor version, so rule fixes (e.g. "58%" is not a customer count) reach saved deals.
  const reextracted = claims.reextractIfStale("system-reextract");
  if (reextracted) console.log(`Re-extracted claims for ${reextracted.deals} deals (extractor ${reextracted.version})`);
  const rubrics = new VcRubricService(sqlite);
  rubrics.ensureTemplates();
  imports.setEvidencePipeline(evidence);
  if (!demo) imports.setPdfVisionParser(buildVisionParser(runtimeCfg));

  const agent = new VcScreeningAgentService(sqlite, rubrics, buildRuntime(runtimeCfg));
  const workspace = new VcCompanyWorkspaceService(sqlite, repository, claims, evidence);
  const externalDd = new VcExternalDdService(sqlite, claims);
  const intake = new VcIntakeService(directory, imports, claims, agent, workspace);
  const copilot = new VcCopilotService(sqlite, workspace, () => runtimeCfg);
  const analytics = new VcDealAnalyticsService(sqlite, workspace);
  const ddWorkflow = new VcDdWorkflowService(sqlite, workspace, analytics);
  const valuationDraft = new VcValuationDraftService(sqlite, workspace, analytics);
  const forensics = new VcFinancialForensicsService(sqlite, workspace, analytics);
  const decisionPortfolio = new VcDecisionPortfolioService(sqlite, workspace);

  if (demo) {
    app.addHook("preHandler", async (req, reply) => {
      const route = req.routeOptions.url ?? "";
      if (route.startsWith("/v1/vc/intake/") || route.endsWith("/external-dd") ||
          route === "/v1/vc/companies" || route.startsWith("/v1/vc/imports/") ||
          (req.method !== "GET" && (route === "/v1/vc/runtime-config" ||
           route.endsWith("/materials") || route.startsWith("/v1/vc/screening-runs/") && /\/(retry|rerun)$/.test(route) ||
           route.endsWith("/screening-runs")))) {
        return reply.code(403).send({ message: "Use your own workspace for this action." });
      }
    });
  }
  const actor = "Demo Analyst";
  let sampleId: string | undefined;
  if (demo) {
    rubrics.updateFund({
      thesis: "Illustrative mandate: Seed-stage B2B AI in China, USD 1–2M per deal.",
      targetStages: ["Seed"], targetSectors: ["B2B AI"], targetGeographies: ["China"],
      checkSizeMin: 1_000_000, checkSizeMax: 2_000_000, defaultCheckSize: 1_500_000,
      hardExclusions: [], actor,
    });
    const { dealId } = imports.createCompanyDeal({
      name: "澄川云服 · Chengchuan Cloud [DEMO]", stage: "Seed", sector: "B2B AI", geography: "China",
      description: "Fictional field service software company for training only.",
      requestedCheckSize: 1_500_000, actor
    });
    sampleId = dealId;
    const addPdf = async (filename: string) => {
      const material = await imports.uploadMaterial({
        dealId, filename, buffer: await readFile(join(EXAMPLES, filename)), uploadedBy: actor, mimeType: "application/pdf",
      });
      if (material.processingStatus !== "ready") throw new Error("Could not read the demo document.");
      claims.analyzeDeal(dealId, actor);
    };
    await addPdf("Chengchuan-Seed.pdf");
    const run = agent.create({ dealId, actor });
    await agent.execute(run.id, actor);
    ddWorkflow.addRequest(dealId, {
      line: "financial", priority: "P0", title: "请提供 11 月订阅明细、合同与回款记录",
      purpose: "逐户核对有效订阅，区分一次性实施费与经常性收入。"
    }, actor);
    workspace.updateNextAction(dealId, {
      actor, nextAction: "核对订阅台账与已签合同，复核回款。", reason: "演示案例 · 初步尽调计划"
    });
    app.post("/v1/vc/deals/:id/demo-finance", async (req, reply) => {
      if ((req.params as {id: string}).id !== dealId) return reply.code(409).send({ message: "Reload the demo." });
      await addPdf("Chengchuan-Finance.pdf");
      const diff = workspace.company(dealId).conflicts.find(c => c.metricKey === "arr");
      if (diff) ddWorkflow.addRequest(dealId, {
        line: "financial", title: "核对 11 月 ARR 的统计范围", conflictId: diff.id, priority: "P0"
      }, actor);
      return { open: Boolean(diff) };
    });
  }
  app.get("/v1/vc/runtime-config", async () => ({
    provider: runtimeCfg.provider,
    baseUrl: runtimeCfg.baseUrl ?? (runtimeCfg.provider === "openai" ? "https://api.openai.com/v1" : ""),
    model: runtimeCfg.model ?? (runtimeCfg.provider === "openai" ? "gpt-6.1-terra" : runtimeCfg.provider === "anthropic" ? "claude-sonnet-4-6" : "local-evidence-constrained-v1"),
    pdfVisionMode: runtimeCfg.pdfVisionMode,
    hasApiKey: Boolean(runtimeCfg.apiKey),
  }));
  app.put("/v1/vc/runtime-config", async (req) => {
    const body = req.body as Partial<WebRuntimeConfig>;
    const next: WebRuntimeConfig = {
      provider: body.provider === "openai" || body.provider === "anthropic" ? body.provider : "local",
      apiKey: body.apiKey?.trim() ? body.apiKey.trim() : runtimeCfg.apiKey,
      baseUrl: body.baseUrl?.trim() || (body.provider === "openai" ? "https://api.openai.com/v1" : undefined),
      model: body.model?.trim() || (body.provider === "openai" ? "gpt-6.1-terra" : body.provider === "anthropic" ? "claude-sonnet-4-6" : undefined),
      pdfVisionMode: body.pdfVisionMode === "all" || body.pdfVisionMode === "off" ? body.pdfVisionMode : "auto",
    };
    runtimeCfg = next;
    await writeFile(RUNTIME_CONFIG_PATH, JSON.stringify(runtimeCfg, null, 2), "utf8");
    agent.replaceRuntime(buildRuntime(runtimeCfg));
    imports.setPdfVisionParser(buildVisionParser(runtimeCfg));
    return {
      provider: runtimeCfg.provider,
      baseUrl: runtimeCfg.baseUrl ?? "",
      model: runtimeCfg.model ?? "local-evidence-constrained-v1",
      pdfVisionMode: runtimeCfg.pdfVisionMode,
      hasApiKey: Boolean(runtimeCfg.apiKey),
    };
  });
  await app.register(vcScreeningRoutes(repository, imports, evidence, claims, rubrics, agent, workspace, (id, actor) => ddWorkflow.evidenceChanged(id, actor)));
  // Only this local web app supplies a display identity; never use the body as a reviewer.
  await app.register(vcMemoryRoutes(new VcInstitutionalMemoryService(sqlite), (req) =>
    req.headers["x-proofdeck-actor"] ? actorOf({ headers: req.headers }) : "local-user"
  ));
  await app.register(vcReportRoutes(new VcReportService(sqlite)));
  app.get("/v1/vc/deals/:id/dd-checklist", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return { items: externalDd.checklist(id) }; } catch (e) { return reply.code(404).send({ error: String(e) }); }
  });
  app.post("/v1/vc/deals/:id/external-dd", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return await externalDd.runExternalDd(id, actorOf(req)); } catch (e) { return reply.code(500).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.patch("/v1/vc/deals/:id/owner", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const body = req.body as { owner?: string | null; actor?: string };
    const row = sqlite.prepare("SELECT fund_id,owner FROM deals WHERE id=? AND deleted_at IS NULL").get(id) as { fund_id: string; owner: string | null } | undefined;
    if (!row) return reply.code(404).send({ error: "vc_deal_not_found" });
    const nextOwner = body.owner?.trim() || null;
    const now = Date.now();
    sqlite.transaction(() => {
      sqlite.prepare("UPDATE deals SET owner=?,updated_at=? WHERE id=?").run(nextOwner, now, id);
      sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,before_value,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(randomUUID(), row.fund_id, id, actorOf(req), "deal.owner_updated", "deal", id, JSON.stringify({ owner: row.owner }), JSON.stringify({ owner: nextOwner }), now, now, now);
    })();
    return { dealId: id, owner: nextOwner };
  });
  app.get("/v1/vc/deals/:id/notes", async (req) => {
    const id = (req.params as { id: string }).id;
    const rows = sqlite.prepare("SELECT id,actor,after_value,occurred_at FROM audit_events WHERE deal_id=? AND action='deal.partner_note' ORDER BY occurred_at DESC,id DESC LIMIT 50").all(id) as Array<{ id: string; actor: string; after_value: string; occurred_at: number }>;
    return {
      items: rows.map((r) => {
        let parsed: { author?: string; text?: string; tag?: string } = {};
        try { parsed = JSON.parse(r.after_value); } catch { /* ignore */ }
        return { id: r.id, author: parsed.author || r.actor, text: parsed.text ?? "", tag: parsed.tag ?? "note", createdAt: new Date(r.occurred_at).toISOString() };
      }),
    };
  });
  app.post("/v1/vc/deals/:id/notes", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const body = req.body as { author?: string; text?: string; tag?: string };
    if (!body.text?.trim()) return reply.code(422).send({ error: "note_text_required" });
    const row = sqlite.prepare("SELECT fund_id FROM deals WHERE id=? AND deleted_at IS NULL").get(id) as { fund_id: string } | undefined;
    if (!row) return reply.code(404).send({ error: "vc_deal_not_found" });
    const noteId = randomUUID();
    const now = Date.now();
    const author = body.author?.trim() || actorOf(req);
    const tag = body.tag?.trim() || "ic_note";
    sqlite.prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run(noteId, row.fund_id, id, actorOf(req), "deal.partner_note", "deal", id, JSON.stringify({ author, text: body.text.trim(), tag }), now, now, now);
    return reply.code(201).send({ id: noteId, author, text: body.text.trim(), tag, createdAt: new Date(now).toISOString() });
  });
  app.get("/v1/vc/intake/wechat/files", async (req) => {
    const limit = Number((req.query as { limit?: string }).limit ?? 30);
    return intake.listWeChatFiles(limit);
  });
  app.post("/v1/vc/intake/wechat/roots", async (req, reply) => {
    const body = (req.body ?? {}) as { customRoots?: string[] };
    if (!Array.isArray(body.customRoots)) return reply.code(400).send({ error: "customRoots_array_required" });
    try { return await intake.setCustomWeChatRoots(body.customRoots); }
    catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.post("/v1/vc/intake/wechat/import", async (req, reply) => {
    const body = req.body as { fullPath?: string; autoScreen?: boolean; actor?: string };
    if (typeof body?.fullPath !== "string" || !body.fullPath) return reply.code(400).send({ error: "fullPath_required" });
    try { return reply.code(201).send(await intake.importFromWeChatFile({ fullPath: body.fullPath, autoScreen: body.autoScreen ?? true, ...(body.actor ? { actor: body.actor } : {}) })); }
    catch (e) { return reply.code(e instanceof VcImportError ? e.statusCode : 400).send({ error: e instanceof VcImportError ? e.code : "vc_intake_read_failed", message: e instanceof VcImportError ? e.details?.message : undefined }); }
  });
  app.post("/v1/vc/intake/quick-triage", { bodyLimit: 112 * 1024 * 1024 }, async (req, reply) => {
    const body = req.body as { filename?: string; contentBase64?: string; actor?: string };
    if (typeof body?.filename !== "string" || typeof body.contentBase64 !== "string") return reply.code(400).send({ error: "file_required" });
    try {
      const buffer = Buffer.from(body.contentBase64, "base64");
      return reply.code(201).send(await intake.ingestUploadWithDigest({ filename: body.filename, buffer, ...(body.actor ? { actor: body.actor } : {}) }));
    } catch (e) {
      return reply.code(e instanceof VcImportError ? e.statusCode : 400).send({ error: e instanceof VcImportError ? e.code : "vc_intake_read_failed", message: e instanceof VcImportError ? e.details?.message : undefined });
    }
  });
  app.get("/v1/vc/intake/feishu/status", async () => intake.feishuStatus());
  app.post("/v1/vc/intake/feishu/start", async () => intake.startFeishuListener());
  app.post("/v1/vc/intake/feishu/stop", async () => intake.stopFeishuListener());
  app.post("/v1/vc/intake/feishu/webhook", async (req, reply) => {
    const body = (req.body ?? {}) as { webhookUrl?: string | null };
    if (body.webhookUrl !== null && typeof body.webhookUrl !== "string") return reply.code(400).send({ error: "webhook_required" });
    try { return await intake.setFeishuWebhook(body.webhookUrl ?? null); }
    catch (e) { return reply.code(e instanceof VcImportError ? e.statusCode : 400).send({ error: "vc_webhook_failed" }); }
  });
  app.post("/v1/vc/intake/feishu/push-digest", async (req, reply) => {
    const body = (req.body ?? {}) as { dealId?: string };
    if (!body.dealId) return reply.code(400).send({ error: "dealId_required" });
    try { return await intake.pushDigestToFeishuWebhook(body.dealId); }
    catch (e) { return reply.code(e instanceof VcImportError ? e.statusCode : 400).send({ error: "vc_webhook_failed" }); }
  });
  app.post("/v1/vc/copilot/propose", async (req, reply) => {
    const body = req.body as {
      instruction?: string;
      dealIds?: string[];
      locale?: "zh" | "en";
      currentInsights?: string[];
      hiddenDealIds?: string[];
      focusDimensions?: string[];
    };
    try {
      return await copilot.propose({
        instruction: body.instruction ?? "",
        dealIds: body.dealIds ?? [],
        locale: body.locale,
        currentInsights: body.currentInsights,
        hiddenDealIds: body.hiddenDealIds,
        focusDimensions: body.focusDimensions,
      });
    } catch (e) {
      const status = typeof (e as { statusCode?: number })?.statusCode === "number" ? (e as { statusCode: number }).statusCode : 400;
      return reply.code(status).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  app.post("/v1/vc/copilot/apply", async (req, reply) => {
    const body = req.body as {
      proposals?: CopilotProposal[];
      actor?: string;
      currentInsights?: string[];
      hiddenDealIds?: string[];
      focusDimensions?: string[];
    };
    if (!Array.isArray(body.proposals) || !body.proposals.length) {
      return reply.code(422).send({ error: "copilot_proposals_required" });
    }
    try {
      return copilot.apply({
        proposals: body.proposals,
        actor: actorOf(req),
        currentInsights: body.currentInsights,
        hiddenDealIds: body.hiddenDealIds,
        focusDimensions: body.focusDimensions,
      });
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.get("/v1/vc/deals/:id/diagnostics", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return analytics.getDiagnostics(id); } catch (e) {
      if (e instanceof Error && e.message === "vc_deal_not_found") return reply.code(404).send({ error: e.message });
      throw e;
    }
  });
  app.get("/v1/vc/deals/:id/valuation", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return analytics.getValuation(id); } catch (e) {
      if (e instanceof Error && e.message === "vc_deal_not_found") return reply.code(404).send({ error: e.message });
      throw e;
    }
  });
  app.put("/v1/vc/deals/:id/valuation", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return analytics.saveValuation(id, (req.body ?? {}) as Partial<ValuationModelInput>); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.get("/v1/vc/deals/:id/waterfall", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return analytics.getWaterfall(id); } catch (e) {
      if (e instanceof Error && e.message === "vc_deal_not_found") return reply.code(404).send({ error: e.message });
      throw e;
    }
  });
  app.put("/v1/vc/deals/:id/waterfall", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return analytics.saveWaterfall(id, (req.body ?? {}) as Partial<WaterfallModelInput>); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.get("/v1/vc/deals/:id/forensics", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return forensics.getForensics(id); } catch (e) {
      if (e instanceof Error && e.message === "vc_deal_not_found") return reply.code(404).send({ error: e.message });
      throw e;
    }
  });
  app.put("/v1/vc/deals/:id/forensics", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return forensics.saveForensics(id, (req.body ?? {}) as Partial<FinancialForensicsInput>); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.get("/v1/vc/deals/:id/decision-analysis", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return decisionPortfolio.getDealDecision(id); } catch (e) { return reply.code(404).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.put("/v1/vc/deals/:id/decision-analysis", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try { return decisionPortfolio.saveDealDecision(id, (req.body ?? {}) as Partial<DealDecisionModelInput>, actorOf(req)); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
  });
  app.get("/v1/vc/portfolio-simulator", async () => decisionPortfolio.getPortfolioSimulator());
  app.put("/v1/vc/portfolio-simulator", async (req, reply) => {
    try { return decisionPortfolio.savePortfolioSimulator((req.body ?? {}) as Partial<PortfolioSimulatorInput>); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
  });

  // DD workflow: data request list, risk register, term-sheet asks, revenue quality, IC readiness.
  const ddFail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, e: unknown) => {
    const status = typeof (e as { statusCode?: unknown })?.statusCode === "number" ? (e as { statusCode: number }).statusCode : 400;
    return reply.code(status).send({ error: e instanceof Error ? e.message : String(e) });
  };
  type Body = Record<string, unknown>;
  const dealParam = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.get("/v1/vc/deals/:id/dd-workflow", async (req, reply) => { try { return ddWorkflow.workflow(dealParam(req)); } catch (e) { return ddFail(reply, e); } });
  app.get("/v1/vc/deals/:id/dd-workflow/founder-request", async (req, reply) => {
    const locale = (req.query as { locale?: string }).locale === "en" ? "en" : "zh";
    try { return { text: ddWorkflow.founderRequest(dealParam(req), locale) }; } catch (e) { return ddFail(reply, e); }
  });
  app.post("/v1/vc/deals/:id/dd-requests/sync", async (req, reply) => { try { return ddWorkflow.syncRequests(dealParam(req), actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/deals/:id/dd-requests", async (req, reply) => { try { return ddWorkflow.addRequest(dealParam(req), req.body as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.patch("/v1/vc/dd-requests/:itemId", async (req, reply) => { try { return ddWorkflow.updateRequest((req.params as { itemId: string }).itemId, (req.body ?? {}) as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/deals/:id/dd-risks/import", async (req, reply) => { try { return ddWorkflow.importRisks(dealParam(req), actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/deals/:id/dd-risks", async (req, reply) => { try { ddWorkflow.addRisk(dealParam(req), req.body as never, actorOf(req)); return { ok: true }; } catch (e) { return ddFail(reply, e); } });
  app.patch("/v1/vc/dd-risks/:riskId", async (req, reply) => { try { ddWorkflow.updateRisk((req.params as { riskId: string }).riskId, (req.body ?? {}) as never, actorOf(req)); return { ok: true }; } catch (e) { return ddFail(reply, e); } });
  app.delete("/v1/vc/dd-risks/:riskId", async (req, reply) => { try { ddWorkflow.deleteRisk((req.params as { riskId: string }).riskId); return { ok: true }; } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/deals/:id/judgment-notes", async (req, reply) => { try { return ddWorkflow.recordJudgment(dealParam(req), { ...(req.body as object), author: actorOf(req) } as never); } catch (e) { return ddFail(reply, e); } });
  app.put("/v1/vc/deals/:id/risk-reviewer", async (req, reply) => { try { return ddWorkflow.assignRiskReviewer(dealParam(req), (req.body ?? {}) as never); } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/dd-risks/:riskId/reviews", async (req, reply) => { try { ddWorkflow.reviewRisk((req.params as { riskId: string }).riskId, (req.body ?? {}) as never); return { ok: true }; } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/dd-risks/:riskId/mitigations", async (req, reply) => { try { ddWorkflow.addMitigation((req.params as { riskId: string }).riskId, req.body as never, actorOf(req)); return { ok: true }; } catch (e) { return ddFail(reply, e); } });
  app.delete("/v1/vc/dd-risks/:riskId/mitigations/:mitigationId", async (req, reply) => {
    const p = req.params as { riskId: string; mitigationId: string };
    try { ddWorkflow.removeMitigation(p.riskId, p.mitigationId, actorOf(req)); return { ok: true }; } catch (e) { return ddFail(reply, e); }
  });
  app.post("/v1/vc/deals/:id/term-asks", async (req, reply) => { try { return ddWorkflow.addTermAsk(dealParam(req), req.body as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.patch("/v1/vc/term-asks/:askId", async (req, reply) => { try { return ddWorkflow.updateTermAsk((req.params as { askId: string }).askId, ((req.body ?? {}) as Body).status as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.put("/v1/vc/deals/:id/revenue-quality", async (req, reply) => { try { return ddWorkflow.saveRevenueQuality(dealParam(req), req.body as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.get("/v1/vc/valuation-template.xlsx", async (_req, reply) => reply.header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").header("content-disposition", "attachment; filename=valuation-template.xlsx").send(await valuationTemplate()));
  app.get("/v1/vc/deals/:id/valuation-draft", async (req, reply) => { try { return valuationDraft.get(dealParam(req)); } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/deals/:id/valuation-draft/sources", async (req, reply) => { try { return valuationDraft.addSource(dealParam(req), (req.body ?? {}) as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });
  app.put("/v1/vc/deals/:id/valuation-draft/fields/:field", async (req, reply) => { try { return valuationDraft.setField(dealParam(req), (req.params as { field: string }).field, (req.body ?? {}) as never); } catch (e) { return ddFail(reply, e); } });
  app.post("/v1/vc/deals/:id/valuation-draft/approve", async (req, reply) => { try { return valuationDraft.approve(dealParam(req), (req.body ?? {}) as never); } catch (e) { return ddFail(reply, e); } });
  app.put("/v1/vc/deals/:id/ic-plan", async (req, reply) => { try { return ddWorkflow.saveIcPlan(dealParam(req), req.body as never, actorOf(req)); } catch (e) { return ddFail(reply, e); } });

  app.addHook("onClose", async () => intake.stopFeishuListener());
  return { sampleId };
}

// Only this isolated Fastify instance can see the case database and its managed files.
// Calls that would change the real pipeline, use external services or add files are excluded.
async function newCase() {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-case-"));
  const api = Fastify({ logger: false });
  const close = async () => {
    await api.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const { sampleId } = await registerWorkspace(api, dir, true);
    await api.ready();
    return { api, close, sampleId };
  } catch (error) {
    await close();
    throw error;
  }
}

function registerCaseProxy(app: FastifyInstance) {
  let active: Awaited<ReturnType<typeof newCase>> | undefined;
  // Serialize case operations so a double click, another tab, or a reset during PDF
  // rendering never observes half a seed or closes a database still in use.
  let tail = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>) {
    const result = tail.then(fn);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  app.addHook("onClose", async () => { await tail; await active?.close(); });
  app.post("/v1/demo/open", async () => enqueue(async () => {
    active ??= await newCase();
    return { dealId: active.sampleId };
  }));
  app.post("/v1/demo/reset", async (req, reply) => enqueue(async () => {
    const body = req.body as { dealId?: string } | null;
    if (!active || !body?.dealId || body.dealId !== active.sampleId) {
      return reply.code(409).send({ message: "Demo changed. Reload the page." });
    }
    const previous = active;
    active = await newCase();
    await previous.close().catch(() => console.warn("Could not clean up the previous demo directory."));
    return { dealId: active.sampleId };
  }));
  app.all("/v1/demo/vc/*", async (req, reply) => enqueue(async () => {
    if (!active) return reply.code(409).send({ message: "Reopen the demo to continue." });
    const url = req.url.replace(/^\/v1\/demo\/vc\//, "/v1/vc/");
    const result = await active.api.inject({
      url, method: req.method as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
      headers: { "x-proofdeck-actor": "Demo%20Analyst" },
      ...(req.body != null ? { payload: req.body as Record<string, unknown> } : {}),
    });
    reply.code(result.statusCode);
    if (result.headers["content-type"]) reply.type(String(result.headers["content-type"]));
    return reply.send(result.rawPayload);
  }));
}

export async function buildServer(directory = DATA_DIR) {
  const app = Fastify({ logger: false });
  // Guard local API against cross-site browser CSRF and unauthorized local processes.
  const apiToken = process.env.PROOFDECK_API_TOKEN?.trim() || null;
  app.addHook("preHandler", async (req, reply) => {
    if (req.url === "/health" || req.method === "OPTIONS") return;
    if (apiToken && req.headers["x-proofdeck-token"] !== apiToken) {
      return reply.code(401).send({ error: "vc_unauthorized" });
    }
    if ((req.url.startsWith("/v1/demo/") || req.url.startsWith("/v1/vc/intake/")) && req.headers["x-proofdeck-client"] !== "vc-web") {
      return reply.code(403).send({ error: "vc_client_header_required" });
    }
    if (req.method === "GET" || req.method === "HEAD") return;
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      return reply.code(403).send({ error: "vc_forbidden_origin" });
    }
    if (req.url === "/v1/vc/runtime-config" && req.headers["x-proofdeck-client"] !== "vc-web") {
      return reply.code(403).send({ error: "vc_client_header_required" });
    }
  });
  app.get("/health", async () => ({ ok: true, service: "everroom-vc-gateway" }));
  registerCaseProxy(app);
  await registerWorkspace(app, directory, false);
  return app;
}

export async function main() {
  const app = await buildServer();
  const shutdown = () => { void app.close().finally(() => process.exit(0)); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await app.listen({ host: "127.0.0.1", port: PORT });
  console.log(`ProofDeck VC Gateway listening on http://127.0.0.1:${PORT}`);
}
