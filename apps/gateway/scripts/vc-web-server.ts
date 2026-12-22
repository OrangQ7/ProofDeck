import { createHash, randomUUID } from "node:crypto";
import { outsideEarlyTemplate } from "../../shared/screening-scope.js";
import {reviewDocument} from "../src/modules/vc-screening/ai-import.js";
import { mkdir, readFile } from "node:fs/promises";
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
import { VcAnalystService, type AnalystRequest } from "../src/modules/vc-screening/analyst-service.js";
import { VC_OPENAI_MODEL } from "../src/modules/vc-screening/openai-model.js";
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



function buildRuntime(cfg: WebRuntimeConfig) {
  if (cfg.provider === "openai" && cfg.apiKey && cfg.baseUrl) {
    return new OpenAiStructuredScreeningRuntime({ apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: VC_OPENAI_MODEL });
  }
  if (cfg?.provider === "anthropic" && cfg.apiKey) {
    return new AnthropicStructuredScreeningRuntime({ apiKey: cfg.apiKey, baseUrl: cfg.baseUrl || undefined, model: cfg.model || undefined });
  }
  if (cfg.provider === "local") return new LocalEvidenceScreeningRuntime();
  throw new Error("Invalid active model configuration");
}

function buildVisionParser(cfg?: WebRuntimeConfig) {
  if (!cfg || cfg.pdfVisionMode === "off" || cfg.provider === "local" || !cfg.apiKey) {
    return null;
  }
  process.env.NXCORE_VC_PDF_VISION = cfg.pdfVisionMode;
  return createPdfVisionParserFromEnv(
    cfg.provider === "anthropic"
      ? { api: "anthropic-messages", apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: cfg.model }
      : { api: "openai-completions", apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: VC_OPENAI_MODEL }
  );
}

async function registerWorkspace(app: FastifyInstance, directory: string, demo: boolean, uk = false, web = false) {
  if (web) app.addHook("onRequest", async (req, reply) => {
    const path = req.routeOptions.url ?? "";
    if ((path.startsWith("/v1/vc/intake/") && path !== "/v1/vc/intake/quick-triage") ||
        path.endsWith("/external-dd") || (path.endsWith("/runtime-config") && req.method !== "GET")) {
      return reply.code(403).send({error:"Feature requires desktop access"});
    }
  });
  let revision=randomUUID();
  await mkdir(directory, { recursive: true });
  const { db, sqlite } = createDatabase(join(directory, "vc-web.sqlite"), MIGRATIONS_DIR);
  app.addHook("onClose", async () => sqlite.close());
  const filesService = new FilesService(db, directory);
  filesService.initializeCatalog();

  sqlite.exec("CREATE TABLE IF NOT EXISTS web_followup (deal_id TEXT PRIMARY KEY REFERENCES deals(id) ON DELETE CASCADE, draft TEXT NOT NULL)");
  const readFollowup = (id: string) =>
    (sqlite.prepare("SELECT draft FROM web_followup WHERE deal_id=?").get(id) as {draft:string}|undefined)?.draft ?? null;
  app.get("/v1/vc/deals/:id/follow-up",async (req,reply) => {
    reply.header("Cache-Control","no-store");
    return {draft:readFollowup((req.params as {id:string}).id)};
  });
  const saveFollowup = sqlite.transaction((id:string,draft:string,expected:string|null|undefined)=>{
    if(!sqlite.prepare("SELECT id FROM deals WHERE id=? AND deleted_at IS NULL").get(id))return "missing";
    const current=readFollowup(id);
    if(current===draft)return "ok";
    if(expected!==undefined && current!==expected)return "changed";
    sqlite.prepare("INSERT INTO web_followup(deal_id,draft) VALUES(?,?) ON CONFLICT(deal_id) DO UPDATE SET draft=excluded.draft").run(id,draft);
    return "ok";
  });
  app.put("/v1/vc/deals/:id/follow-up",async (req,reply)=>{
    const id=(req.params as {id:string}).id;
    const {draft,expectedDraft}=(req.body??{}) as {draft?:string;expectedDraft?:string|null};
    if(typeof draft!=="string" || draft.length>2000 ||
      (expectedDraft!=null && (typeof expectedDraft!=="string" || expectedDraft.length>2000)))
      return reply.code(400).send({error:"Invalid draft"});
    const result=saveFollowup.immediate(id,draft,expectedDraft);
    if(result==="missing")return reply.code(404).send({error:"Deal not found"});
    if(result==="changed")return reply.code(409).send({error:"vc_followup_stale"});
    return {draft};
  });
  const repository = new VcScreeningRepository(sqlite);
  const { created, fundId } = repository.ensureDefaultFund();
  // Never change an existing fund's currency or its saved screening rules.
  const geography = uk ? "United Kingdom" : "China";
  const actor = "Demo Analyst";
  const rubrics = new VcRubricService(sqlite);
  if (created && (demo || uk)) {
    if (uk) sqlite.prepare("UPDATE funds SET name=?, base_currency=? WHERE id=?")
      .run("Sample UK seed fund", "GBP", fundId);
    rubrics.updateFund({
      thesis: uk ? "Illustrative UK seed fund investing GBP 1–2m in B2B AI businesses." : "Illustrative mandate: Seed-stage B2B AI in China, USD 1–2M per deal.",
      targetStages: ["Seed"], targetSectors: ["B2B AI"], targetGeographies: [geography],
      checkSizeMin: 1_000_000, checkSizeMax: 2_000_000, defaultCheckSize: demo ? 1_500_000 : null,
      hardExclusions: [], actor: demo ? actor : "system",
    });
  }
  // Published rubrics snapshot the mandate. Build them only after its first configuration.
  rubrics.ensureTemplates();

  let runtimeCfg: WebRuntimeConfig = {provider:"local",pdfVisionMode:"off"};
  const reserved = new Map<string, "uk" | "cn">();
  if (!demo) {
    for (const name of ["Chengchuan-Seed.pdf", "Chengchuan-Finance.pdf", "Brackenfield-Seed.pdf", "Brackenfield-Finance.pdf"]) {
      const bytes = await readFile(join(EXAMPLES, name)).catch(() => null);
      if (bytes) reserved.set(createHash("sha256").update(bytes).digest("hex"), name.startsWith("Brackenfield-") ? "uk" : "cn");
    }
  }
  const imports = new VcImportService(sqlite, filesService, reserved);
  const evidence = new VcEvidenceService(sqlite, filesService);
  const claims = new VcClaimService(sqlite);
  imports.setEvidencePipeline(evidence);
  if (!demo && !web) imports.setPdfVisionParser(buildVisionParser(runtimeCfg));

  const agent = new VcScreeningAgentService(sqlite, rubrics, buildRuntime(runtimeCfg));
  const workspace = new VcCompanyWorkspaceService(sqlite, repository, claims, evidence);
  const externalDd = new VcExternalDdService(sqlite, claims);
  const intake = new VcIntakeService(directory, imports, claims, agent, workspace, web ? "" : undefined);
  intake.requireReview=()=>Boolean(runtimeCfg.apiKey);
  const copilot = new VcCopilotService(sqlite, workspace, () => runtimeCfg);
  const analyst = new VcAnalystService(sqlite, workspace, () => runtimeCfg);
  const analytics = new VcDealAnalyticsService(sqlite, workspace);
  const ddWorkflow = new VcDdWorkflowService(sqlite, workspace, analytics);
  // Re-derive stored claims once per extractor version, so rule fixes (e.g. "58%" is not a customer count) reach saved deals.
  const reextracted = claims.reextractIfStale("system-reextract", (id, actor) => ddWorkflow.reconcileUpgradedRequests(id, actor));
  if (reextracted) console.log(`Re-extracted claims for ${reextracted.deals} deals (extractor ${reextracted.version})`);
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
  let sampleId: string | undefined;
  if (demo) {
    const example = uk ? "Brackenfield" : "Chengchuan";
    const { dealId } = imports.createCompanyDeal({
      name: uk ? "Brackenfield Systems Ltd" : "澄川云服 · Chengchuan Cloud [DEMO]", stage: "Seed", sector: "B2B AI", geography,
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
    await addPdf(example + "-Seed.pdf");
    const run = agent.create({ dealId, actor });
    await agent.execute(run.id, actor);
    ddWorkflow.addRequest(dealId, {
      line: "financial", priority: "P0", title: uk ? "Request the November subscription register and signed contracts" : "请提供 11 月订阅明细、合同与回款记录",
      purpose: uk ? "Match each subscription to its contract and receipts. Exclude one-off implementation fees." : "逐户核对有效订阅，区分一次性实施费与经常性收入。"
    }, actor);
    workspace.updateNextAction(dealId, {
      actor, nextAction: uk ? "Reconcile subscriptions with contracts and receipts." : "核对订阅台账与已签合同，复核回款。", reason: uk ? "Initial diligence plan" : "演示案例 · 初步尽调计划"
    });
    app.post("/v1/vc/deals/:id/demo-finance", async (req, reply) => {
      if ((req.params as {id: string}).id !== dealId) return reply.code(409).send({ message: "Reload the demo." });
      await addPdf(example + "-Finance.pdf");
      const diff = workspace.company(dealId).conflicts.find(c => c.metricKey === "arr");
      if (diff) ddWorkflow.addRequest(dealId, {
        line: "financial", title: uk ? "Reconcile November ARR with the contract register" : "核对 11 月 ARR 的统计范围", conflictId: diff.id, priority: "P0"
      }, actor);
      return { open: Boolean(diff) };
    });
  }

  // Paused credentials never enter the active runtime or a serialised response.
  let paused: WebRuntimeConfig | undefined;
  const publicConfig=()=>({revision,pausedModel:paused?.model,provider:runtimeCfg.provider,baseUrl:runtimeCfg.baseUrl??"",model:runtimeCfg.model??"local-evidence-constrained-v1",pdfVisionMode:runtimeCfg.pdfVisionMode,hasApiKey:Boolean(runtimeCfg.apiKey)})
  app.get("/v1/vc/runtime-config",async()=>publicConfig())
  app.put("/v1/vc/runtime-config",async(req,reply)=>{
    const b=req.body as WebRuntimeConfig & {action?:string;revision?:string}
    const version=revision
    const stale=()=>reply.code(409).send({message:"模式已变更，请重新确认 · Mode changed. Check and retry."})
    if(!b)return reply.code(400).send({message:"Missing configuration."})
    if((b.action || b.revision!==undefined) && b.revision!==version)return stale()
    let next:WebRuntimeConfig={provider:"local",pdfVisionMode:"off"}
    let keep:WebRuntimeConfig|undefined
    if(b.action==="pause"){
      if(!runtimeCfg.apiKey)return stale()
      keep=runtimeCfg
    }else if(b.action==="resume"){
      if(!paused?.apiKey)return stale()
      next={...paused}
    }else if(b.action || !["openai","anthropic","local"].includes(b.provider)){
      return reply.code(400).send({message:"Invalid provider or action."})
    }else if(b.provider!=="local"){
      const baseUrl=(String(b.baseUrl||"").trim()||(b.provider==="openai"?"https://api.openai.com/v1":"https://api.anthropic.com")).replace(/\/+$/,"")
      try{
        const url=new URL(baseUrl)
        if(url.username||url.password||url.search||url.hash||!(url.protocol==="https:"||(url.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(url.hostname))))throw Error()
      }catch{return reply.code(400).send({message:"请使用 HTTPS 或本机地址 · Use HTTPS or loopback."})}
      const same=runtimeCfg.provider===b.provider&&runtimeCfg.baseUrl===baseUrl
      const apiKey=String(b.apiKey||"").trim()||(same?runtimeCfg.apiKey:"")
      const model=b.provider==="openai" ? VC_OPENAI_MODEL : String(b.model||"").trim()
      if(!apiKey||!model||model.length>140||/[\r\n]/.test(apiKey))return reply.code(400).send({message:"请输入模型 ID 和该地址的密钥 · Enter a model and key for this endpoint."})
      next={provider:b.provider,apiKey,baseUrl,model,pdfVisionMode:b.pdfVisionMode==="all"||b.pdfVisionMode==="auto"?b.pdfVisionMode:"off"}
    }
    if(next.apiKey&&(await intake.feishuStatus()).running)return reply.code(409).send({message:"请先停止飞书自动监听 · Stop the Feishu listener before enabling AI."})
    if(version!==revision)return stale()
    // Do not swap the PDF reader underneath a queued upload or an in-flight disk write.
    if(imports.hasActiveUploads)return reply.code(409).send({error:"vc_import_busy",message:"材料仍在导入，请完成后再切换模式。 · Finish the import before switching modes."})
    const runtime=buildRuntime(next),vision=buildVisionParser(next)
    // Keep the revision, credentials and actual runtime together if an active run refuses a switch.
    try { agent.replaceRuntime(runtime) }
    catch (error) {
      if (error instanceof VcImportError) return reply.code(error.statusCode).send({error:error.code});
      throw error;
    }
    imports.clearReviews()
    paused=keep
    runtimeCfg=next
    revision=randomUUID()
    imports.setPdfVisionParser(vision)
    return publicConfig()
  })
  if(!web&&!demo){
    app.post("/v1/vc/intake/wechat/review-file",async(req,reply)=>{
      if(!runtimeCfg.apiKey)return reply.code(409).send({error:"model_required"})
      try{return await intake.reviewFile((req.body as {fullPath:string}).fullPath)}
      catch{return reply.code(400).send({error:"cannot_read"})}
    })
    app.post("/v1/vc/imports/ai-review",{bodyLimit:140*1024*1024},async(req,reply)=>{
      const input=req.body as {revision:string;filename:string;contentBase64:string}
      const c=runtimeCfg
      if(req.headers["x-proofdeck-client"]!=="vc-web"||!input||input.revision!==revision||!c.apiKey)return reply.code(409).send({message:"配置已更改，请重新选择文件 · Settings changed. Select files again."})
      if(typeof input.filename!=="string"||input.filename.length>500||typeof input.contentBase64!=="string")return reply.code(400).send({error:"invalid"})
      const signal=new AbortController()
      reply.raw.on("close",()=>signal.abort())
      const timeout=setTimeout(()=>signal.abort(),120000)
      try{
        const buffer=Buffer.from(input.contentBase64,"base64")
        const {markdown,pagesFailed}=await imports.readForAI(input.filename,buffer)
        if(c!==runtimeCfg)throw Error("changed")
        const review=await reviewDocument(c,markdown,pagesFailed,signal.signal)
        if(c!==runtimeCfg)throw Error("changed")
        return imports.holdReview(input.filename,buffer,markdown,review)
      }catch(e){
        const code=e instanceof Error?e.message:""
        if(e instanceof VcImportError&&e.code==="vc_demo_only")return reply.code(409).send({error:e.code,...e.details})
        const map:Record<string,string>={
          model_mismatch:"返回的模型身份不符，已停止导入 · Unexpected or missing model identity. Import stopped.",
          model_unavailable:"当前账号无法使用指定模型 · Model unavailable. Check model access.",
          auth:"请核对密钥和权限 · Check key and permissions.",
          rate:"配额或频率受限 · Check quota or rate limits.",
          changed:"配置已变更 · Settings changed.",
          invalid:"模型返回格式不完整 · Invalid model output.",
          unreadable:"未读出正文。扫描件请检查 PDF 识图设置 · No readable text. Check PDF vision.",
          pending_limit:"待确认材料过多 · Finish pending imports first."
        }
        return reply.code(422).send({message:signal.signal.aborted?"请求超时 · Request timed out.":map[code]||"请核对网络、模型和服务地址 · Check network, model and endpoint."})
      }finally{clearTimeout(timeout)}
    })
    app.post("/v1/vc/imports/discard",async req=>{
      const tickets=(req.body as {tickets:string[]})?.tickets
      if(Array.isArray(tickets))for(const t of tickets)imports.discard(t)
      return {ok:true}
    })
  }
  // Check again immediately before each item, not just when the queue was opened.
  // Keep the guard, local extraction and start synchronous so another tab cannot
  // swap providers between consent and the first module.
  function checkRevision(expected: string) {
    if (revision !== expected) throw new VcImportError("stale_config", 409);
  }
  function checkBatch(dealId: string, expectedRevision: string) {
    checkRevision(expectedRevision);
    const deal = repository.listDeals(dealId)[0];
    if (!deal || demo || outsideEarlyTemplate(deal) || !rubrics.hasTemplateForDeal(dealId) ||
        /核验样本|\[DEMO\]/i.test(deal.companyName) ||
        sqlite.prepare("SELECT 1 FROM screening_runs WHERE deal_id=? AND deleted_at IS NULL AND model LIKE '%回测导入%' LIMIT 1").get(dealId)) {
      throw new VcImportError("vc_screening_ineligible", 409);
    }
    if (sqlite.prepare("SELECT 1 FROM screening_runs WHERE deal_id=? AND deleted_at IS NULL AND status IN ('queued','running') LIMIT 1").get(dealId))
      throw new VcImportError("vc_screening_active", 409);
    const ready = sqlite.prepare(`SELECT 1 FROM deal_materials m
      JOIN source_versions sv ON sv.deal_material_id=m.id AND sv.version=m.current_version
      JOIN evidence_items e ON e.source_version_id=sv.id AND e.disabled_at IS NULL
      WHERE m.deal_id=? AND m.deleted_at IS NULL AND m.ai_processing_allowed=1 AND m.storage_allowed=1
        AND m.processing_status='ready' AND NOT EXISTS (
          SELECT 1 FROM deal_materials sibling WHERE sibling.deal_id=m.deal_id
          AND sibling.deleted_at IS NULL AND (sibling.processing_status<>'ready' OR sibling.ai_processing_allowed=0 OR sibling.storage_allowed=0)
        ) LIMIT 1`).get(dealId);
    if (!ready) throw new VcImportError("vc_screening_ineligible", 409);
  }
  await app.register(vcScreeningRoutes(repository, imports, evidence, claims, rubrics, agent, workspace,
    (id, actor) => ddWorkflow.evidenceChanged(id, actor), checkBatch, checkRevision));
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
  function partnerNotes(id: string) {
    const rows = sqlite.prepare("SELECT id,actor,after_value,occurred_at FROM audit_events WHERE deal_id=? AND action='deal.partner_note' ORDER BY occurred_at DESC,id DESC LIMIT 50").all(id) as Array<{ id: string; actor: string; after_value: string; occurred_at: number }>;
    return {
      items: rows.map((r) => {
        let parsed: { author?: string; text?: string; tag?: string } = {};
        try { parsed = JSON.parse(r.after_value); } catch { /* ignore */ }
        return { id: r.id, author: parsed.author || r.actor, text: parsed.text ?? "", tag: parsed.tag ?? "note", createdAt: new Date(r.occurred_at).toISOString() };
      }),
    };
  }
  app.get("/v1/vc/deals/:id/notes", async req => partnerNotes(dealParam(req)));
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
  app.post<{ Params: { dealId: string }; Body: AnalystRequest & {revision?:string} }>("/v1/vc/deals/:dealId/analysis", async (req, reply) => {
    if(req.headers["x-proofdeck-client"]!=="vc-web") return reply.code(403).send({error:"vc_client_header_required"});
    const b=req.body;
    if(!b || typeof b.mode!=="string" || (b.question!==undefined && typeof b.question!=="string"))
      return reply.code(422).send({error:"invalid_analysis_request"});
    const active=revision;
    if((runtimeCfg.apiKey || b.revision!==undefined) && active!==b.revision)
      return reply.code(409).send({error:"stale_config",message:"Settings changed. Check the active model and retry."});
    try {
      const result = await analyst.review(req.params.dealId,b);
      if(active!==revision) return reply.code(409).send({error:"stale_config"});
      return result;
    } catch (e) {
      if(e instanceof VcImportError) return reply.code(e.statusCode).send({error:e.code});
      throw e;
    }
  });
  app.post("/v1/vc/copilot/propose", async (req, reply) => {
    const body = req.body as {
      revision?: string;
      instruction?: string;
      dealIds?: string[];
      locale?: "zh" | "en";
      currentInsights?: string[];
      hiddenDealIds?: string[];
      focusDimensions?: string[];
    };
    try {
      const active = revision;
      if (body.revision !== undefined) checkRevision(body.revision);
      const result = await copilot.propose({
        instruction: body.instruction ?? "",
        dealIds: body.dealIds ?? [],
        locale: body.locale,
        currentInsights: body.currentInsights,
        hiddenDealIds: body.hiddenDealIds,
        focusDimensions: body.focusDimensions,
      });
      checkRevision(active);
      return result;
    } catch (e) {
      if(e instanceof VcImportError) return reply.code(e.statusCode).send({error:e.code});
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
    try {
      return analytics.saveValuation(id, (req.body ?? {}) as Partial<ValuationModelInput> & {expectedVersion?:string});
    } catch (e) {
      const error=e instanceof Error ? e.message : String(e);
      return reply.code(error==="vc_valuation_stale" ? 409 : 400).send({error});
    }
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
    try {
      return analytics.saveWaterfall(id, (req.body ?? {}) as Partial<WaterfallModelInput> & {expectedVersion?:string});
    } catch (e) {
      const error=e instanceof Error ? e.message : String(e);
      return reply.code(error==="vc_waterfall_stale" ? 409 : 400).send({error});
    }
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
    try { return forensics.saveForensics(id, (req.body ?? {}) as Partial<FinancialForensicsInput>, actorOf(req)); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) }); }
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
  // A single, synchronous snapshot for the initial project screen. Keep
  // optional panels independent and never retain data after the request.
  const readOverview = sqlite.transaction((id:string) => {
    const company = workspace.company(id);
    const failed: string[] = [];
    function panel<T>(name:string, read:()=>T):T|null {
      try { return read(); }
      catch { failed.push(name); return null; }
    }
    const valuation = panel("valuation", () => analytics.getValuation(id, company));
    const workflow = valuation
      ? panel("dd-workflow", () => ddWorkflow.workflow(id, company, valuation))
      : null;
    if (!valuation) failed.push("dd-workflow");
    return {
      workspace: company, valuation, "dd-workflow": workflow,
      diagnostics: panel("diagnostics", () => analytics.getDiagnostics(id, company)),
      materials: panel("materials", () => ({items:imports.listMaterials(id)})),
      "screening-runs": panel("screening-runs", () => ({items:agent.list(id)})),
      "dd-checklist": panel("dd-checklist", () => ({items:externalDd.checklist(id)})),
      notes: panel("notes", () => partnerNotes(id)),
      failed,
    };
  });
  app.get("/v1/vc/deals/:id/overview", async (req,reply) => {
    reply.header("Cache-Control","no-store");
    try { return readOverview(dealParam(req)); }
    catch (error) {
      if (error instanceof VcImportError) return reply.code(error.statusCode).send({error:error.code});
      return reply.code(500).send({error:"vc_overview_unavailable"});
    }
  });
  // All memo sources share one SQLite read snapshot, including changes on a second
  // connection. Keep the callback synchronous so the transaction covers every read.
  const readMemo = sqlite.transaction((id:string) => {
    const company = workspace.company(id);
    const valuation = analytics.getValuation(id, company);
    const waterfall = analytics.getWaterfall(id, valuation, company.evidence);
    return {
      workspace:company, workflow:ddWorkflow.workflow(id, company, valuation, waterfall), valuation,
      waterfall, diagnostics:analytics.getDiagnostics(id, company),
      draft:valuationDraft.get(id, company, valuation.input), decision:decisionPortfolio.getDealDecision(id, company),
      materials:imports.listMaterials(id), followup:readFollowup(id) ?? "",
    };
  });
  app.get("/v1/vc/deals/:id/memo-snapshot",async(req,reply)=>{
    reply.header("Cache-Control","no-store");
    try {return readMemo(dealParam(req));}
    catch(error){
      if(error instanceof VcImportError)return reply.code(error.statusCode).send({error:error.code});
      return reply.code(500).send({error:"vc_memo_unavailable"});
    }
  });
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
async function newCase(uk: boolean) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-case-"));
  const api = Fastify({ logger: false });
  const close = async () => {
    await api.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const { sampleId } = await registerWorkspace(api, dir, true, uk);
    await api.ready();
    return { api, close, sampleId };
  } catch (error) {
    await close();
    throw error;
  }
}

function registerCaseProxy(app: FastifyInstance, uk = false) {
  const prefix = uk ? "/v1/demo/uk" : "/v1/demo";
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
  app.post(prefix + "/open", async () => enqueue(async () => {
    active ??= await newCase(uk);
    return { dealId: active.sampleId };
  }));
  app.post(prefix + "/reset", async (req, reply) => enqueue(async () => {
    const body = req.body as { dealId?: string } | null;
    if (!active || !body?.dealId || body.dealId !== active.sampleId) {
      return reply.code(409).send({ message: "Demo changed. Reload the page." });
    }
    const previous = active;
    active = await newCase(uk);
    await previous.close().catch(() => console.warn("Could not clean up the previous demo directory."));
    return { dealId: active.sampleId };
  }));
  app.all(prefix + "/vc/*", async (req, reply) => enqueue(async () => {
    if (!active) return reply.code(409).send({ message: "Reopen the demo to continue." });
    const url = "/v1" + req.url.slice(prefix.length);
    const result = await active.api.inject({
      url, method: req.method as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
        headers: { "x-proofdeck-actor": "Demo%20Analyst", "x-proofdeck-client": "vc-web" },
      ...(req.body != null ? { payload: req.body as Record<string, unknown> } : {}),
    });
    reply.code(result.statusCode);
    if (result.headers["content-type"]) reply.type(String(result.headers["content-type"]));
    return reply.send(result.rawPayload);
  }));
}

export async function buildServer(directory = DATA_DIR, uk = false, web = false) {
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
  registerCaseProxy(app, true);
  await registerWorkspace(app, directory, false, uk, web);
  return app;
}

export async function main(uk = false) {
  const app = await buildServer(DATA_DIR, uk);
  const shutdown = () => { void app.close().finally(() => process.exit(0)); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await app.listen({ host: "127.0.0.1", port: PORT });
  console.log(`ProofDeck VC Gateway listening on http://127.0.0.1:${PORT}`);
}
