import { Type } from "@sinclair/typebox";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";

import type { VcScreeningRepository } from "./repository.js";
import { VC_COMPANY_CSV_TEMPLATE } from "./csv.js";
import { VcImportError, type VcImportService } from "./import-service.js";
import type { VcEvidenceService } from "./evidence-service.js";
import type { VcClaimService } from "./claim-service.js";
import type { VcRubricService } from "./rubric-service.js";
import type { VcScreeningAgentService } from "./screening-agent-service.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";

// A union emitted as anyOf lets Fastify coerce null into zero on the
// numeric branch. Accept both types in one schema so Unknown survives.
const nullableAmount = Type.Unsafe<number | null>({ type: ["number","null"], minimum: 0 });
const nullableScore = Type.Unsafe<number | null>({ type: ["integer","null"], minimum: 0, maximum: 4 });
const nullableConfidence = Type.Unsafe<number | null>({ type: ["number","null"], minimum: 0, maximum: 1 });
const nullableFundSize = Type.Unsafe<number | null>({ type: ["number","null"], exclusiveMinimum: 0 });

const RuntimeRevision = Type.Optional(Type.String({ minLength: 1, maxLength: 100 }));
const DealInput = Type.Object({
  revision: RuntimeRevision,
  fundId: Type.Optional(Type.String({ format: "uuid" })),
  existingCompanyId: Type.Optional(Type.String({ format: "uuid" })),
  name: Type.Optional(Type.String({ maxLength: 200 })),
  website: Type.Optional(Type.String({ maxLength: 500 })),
  sector: Type.Optional(Type.String({ maxLength: 200 })),
  geography: Type.Optional(Type.String({ maxLength: 200 })),
  description: Type.Optional(Type.String({ maxLength: 4000 })),
  stage: Type.String({ minLength: 1, maxLength: 100 }),
  roundName: Type.Optional(Type.String({ maxLength: 100 })),
  requestedCheckSize: Type.Optional(nullableAmount),
  owner: Type.Optional(Type.String({ maxLength: 200 })),
  nextAction: Type.Optional(Type.String({ maxLength: 500 })),
  actor: Type.String({ minLength: 1, maxLength: 200 }),
});

function sendImportError(error: unknown, reply: FastifyReply) {
  if (error instanceof VcImportError) return reply.code(error.statusCode).send({ error: error.code, ...error.details });
  throw error;
}

export function vcScreeningRoutes(repository: VcScreeningRepository, imports: VcImportService, evidence: VcEvidenceService, claims: VcClaimService, rubrics: VcRubricService, screeningAgent: VcScreeningAgentService, workspace: VcCompanyWorkspaceService, onEvidenceChanged?: (evidenceId: string, actor: string) => void,
  checkBatch?: (dealId: string, expectedRevision: string) => void,
  checkRevision?: (revision: string) => void): FastifyPluginAsyncTypebox {
  // An individual action is bound to the mode shown when it was authorised.
  // It does not inherit the batch template or batch-only eligibility rules.
  const checkMode = (revision: string | undefined) => {
    if (revision === undefined) return;
    if (!checkRevision) throw new VcImportError("stale_config", 409);
    checkRevision(revision);
  };
  return async (app) => {
    app.get("/v1/vc/workspace", async () => repository.workspace());
    app.get("/v1/vc/dashboard", async () => ({ items: workspace.dashboard() }));
    app.get("/v1/vc/deals/:id/workspace", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) } }, async (request, reply) => { try { return workspace.company(request.params.id); } catch (error) { return sendImportError(error, reply); } });
    app.patch("/v1/vc/deals/:id/check-size", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ requestedCheckSize: nullableAmount, actor: Type.String({ minLength: 1, maxLength: 200 }), reason: Type.String({ minLength: 1, maxLength: 2000 }) }) } }, async (request, reply) => { try { return workspace.updateCheckSize(request.params.id, request.body); } catch (error) { return sendImportError(error, reply); } });
    app.patch("/v1/vc/deals/:id/next-action", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ nextAction: Type.String({ maxLength: 2000 }), actor: Type.String({ minLength: 1, maxLength: 200 }), reason: Type.String({ minLength: 1, maxLength: 2000 }) }) } }, async (request, reply) => { try { return workspace.updateNextAction(request.params.id, request.body); } catch (error) { return sendImportError(error, reply); } });
    app.get("/v1/vc/deals/:id", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) },
    }, async (request, reply) => {
      const deal = repository.listDeals(request.params.id)[0];
      if (!deal) return reply.code(404).send({ error: "vc_deal_not_found", message: "VC deal not found", requestId: request.id });
      return { deal, materials: imports.listMaterials(deal.id), evidence: evidence.listDealEvidence(deal.id), timeline: repository.timeline(deal.id) };
    });
    app.get("/v1/vc/deals/:id/timeline", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) },
    }, async (request, reply) => {
      try { return { items: repository.timeline(request.params.id) }; }
      catch { return reply.code(404).send({ error: "vc_deal_not_found", message: "VC deal not found", requestId: request.id }); }
    });
    app.get("/v1/vc/companies/duplicates", {
      schema: { querystring: Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }) },
    }, async (request) => ({ items: imports.duplicates(request.query.name) }));
    app.post("/v1/vc/companies", { schema: { body: DealInput } }, async (request, reply) => {
      try {
        const { revision, requestedCheckSize, ...deal } = request.body;
        checkMode(revision);
        return reply.code(201).send(imports.createCompanyDeal({ ...deal, requestedCheckSize: requestedCheckSize ?? undefined }));
      }
      catch (error) { return sendImportError(error, reply); }
    });
    app.get("/v1/vc/import-template.csv", async (_request, reply) => reply.type("text/csv; charset=utf-8").send(VC_COMPANY_CSV_TEMPLATE));
    app.post("/v1/vc/imports/profile-preview", {
      bodyLimit: 140 * 1024 * 1024,
      schema: { body: Type.Object({ revision: RuntimeRevision, filename: Type.String({ minLength: 1, maxLength: 500 }), contentBase64: Type.String({ minLength: 1 }) }) },
    }, async (request, reply) => {
      try {
        checkMode(request.body.revision);
        const preview = await imports.previewProfile(request.body.filename, Buffer.from(request.body.contentBase64, "base64"));
        checkMode(request.body.revision);
        return preview;
      }
      catch (error) { return sendImportError(error, reply); }
    });
    app.post("/v1/vc/imports/csv", {
      bodyLimit: 2 * 1024 * 1024,
      schema: { body: Type.Object({ csv: Type.String({ minLength: 1 }), fundId: Type.Optional(Type.String({ format: "uuid" })), actor: Type.String({ minLength: 1, maxLength: 200 }), duplicatePolicy: Type.Optional(Type.Union([Type.Literal("reject"), Type.Literal("use_existing")])) }) },
    }, async (request, reply) => {
      try { return reply.code(207).send(imports.importCsv(request.body)); }
      catch (error) { return sendImportError(error, reply); }
    });
    app.get("/v1/vc/deals/:id/materials", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) },
    }, async (request) => ({ items: imports.listMaterials(request.params.id) }));
    app.post("/v1/vc/deals/:id/materials", {
      bodyLimit: 140 * 1024 * 1024,
      schema: {
        params: Type.Object({ id: Type.String({ format: "uuid" }) }),
        body: Type.Object({ revision: RuntimeRevision, filename: Type.String({ minLength: 1, maxLength: 500 }), contentBase64: Type.String({ minLength: 1 }), mimeType: Type.Optional(Type.String({ maxLength: 200 })), uploadedBy: Type.String({ minLength: 1, maxLength: 200 }), aiTicket: Type.Optional(Type.String({format:"uuid"})), materialId: Type.Optional(Type.String({ format: "uuid" })) }),
      },
    }, async (request, reply) => {
      try {
        checkMode(request.body.revision);
        const buffer = Buffer.from(request.body.contentBase64, "base64");
        const material = await imports.uploadMaterial({ ...(request.body.aiTicket?{aiTicket:request.body.aiTicket}:{}), dealId: request.params.id, filename: request.body.filename, buffer, uploadedBy: request.body.uploadedBy, ...(request.body.mimeType ? { mimeType: request.body.mimeType } : {}), ...(request.body.materialId ? { materialId: request.body.materialId } : {}) });
        // A revision immediately invalidates claims from the previous version. Only the deterministic
        // extractor runs here; no AI screening or external request is implicitly triggered.
        if (material.currentVersion > 1 && !material.duplicate) claims.analyzeDeal(request.params.id, request.body.uploadedBy);
        return reply.code(201).send(material);
      } catch (error) { return sendImportError(error, reply); }
    });
    app.post("/v1/vc/materials/:id/retry", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1, maxLength: 200 }) }) },
    }, async (request, reply) => {
      try { return await imports.retry(request.params.id, request.body.actor); }
      catch (error) { return sendImportError(error, reply); }
    });
    app.get("/v1/vc/deals/:id/evidence", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), querystring: Type.Object({ includeDisabled: Type.Optional(Type.Boolean({ default: false })) }) },
    }, async (request) => ({ items: evidence.listDealEvidence(request.params.id, request.query.includeDisabled ?? false) }));
    app.post("/v1/vc/source-versions/:id/evidence/generate", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) },
    }, async (request, reply) => {
      try {
        const { dealId, retiredIds, ...receipt } = await evidence.generateForSourceVersion(request.params.id);
        claims.analyzeDeal(dealId, "pipeline");
        for (const evidenceId of retiredIds) onEvidenceChanged?.(evidenceId, "pipeline");
        return receipt;
      } catch (error) { return sendImportError(error, reply); }
    });
    app.post("/v1/vc/materials/:id/audio-transcript", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }), segments: Type.Array(Type.Object({ startMs: Type.Number({ minimum: 0 }), endMs: Type.Number({ exclusiveMinimum: 0 }), text: Type.String({ minLength: 1 }), speaker: Type.Optional(Type.String()) }), { minItems: 1 }) }) },
    }, async (request, reply) => {
      try {
        const { dealId, retiredIds, ...receipt } = evidence.addAudioTranscript({ materialId: request.params.id, ...request.body });
        claims.analyzeDeal(dealId, request.body.actor);
        for (const evidenceId of retiredIds) onEvidenceChanged?.(evidenceId, request.body.actor);
        return receipt;
      } catch (error) { return sendImportError(error, reply); }
    });
    app.get("/v1/vc/evidence/:id/original-page", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) },
    }, async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try { return await evidence.originalPdfPage(request.params.id); }
      catch (error) { return sendImportError(error, reply); }
    });
    app.post("/v1/vc/evidence/:id/revise", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ quotedText: Type.Optional(Type.String({ minLength: 1 })), evidenceType: Type.Optional(Type.Union([Type.Literal("founder_claim"), Type.Literal("verified_fact"), Type.Literal("external_evidence"), Type.Literal("analyst_note")])), locationType: Type.Optional(Type.Union([Type.Literal("page"), Type.Literal("paragraph"), Type.Literal("timestamp"), Type.Literal("cell"), Type.Literal("url-fragment")])), locationValue: Type.Optional(Type.String({ minLength: 1 })), actor: Type.String({ minLength: 1 }), reason: Type.String({ minLength: 1 }) }) },
    }, async (request, reply) => { try { const revised = evidence.revise({ evidenceId: request.params.id, ...request.body }); claims.evidenceChanged(revised.id, request.body.actor); onEvidenceChanged?.(revised.id, request.body.actor); return reply.code(201).send(revised); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/evidence/:id/disable", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }), reason: Type.String({ minLength: 1 }) }) },
    }, async (request, reply) => { try { evidence.disable({ evidenceId: request.params.id, ...request.body }); claims.evidenceChanged(request.params.id, request.body.actor); onEvidenceChanged?.(request.params.id, request.body.actor); return reply.code(204).send(); } catch (error) { return sendImportError(error, reply); } });
    app.patch("/v1/vc/materials/:id/rights", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ rightsClass: Type.Union([Type.Literal("user_provided"), Type.Literal("public"), Type.Literal("licensed")]), aiProcessingAllowed: Type.Boolean(), storageAllowed: Type.Boolean(), actor: Type.String({ minLength: 1 }), reason: Type.String({ minLength: 1 }) }) },
    }, async (request, reply) => { try { evidence.updateRights({ materialId: request.params.id, ...request.body }); return reply.code(204).send(); } catch (error) { return sendImportError(error, reply); } });
    app.get("/v1/vc/deals/:id/claim-intelligence", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) },
    }, async (request, reply) => { try { return claims.snapshot(request.params.id); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/deals/:id/claims/analyze", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1, maxLength: 200 }) }) },
    }, async (request, reply) => { try { return reply.code(201).send(claims.analyzeDeal(request.params.id, request.body.actor)); } catch (error) { return sendImportError(error, reply); } });
    // An analyst rules a data conflict a false positive (reason required, audited) or reopens it.
    const conflictDecision = { schema: { params: Type.Object({ id: Type.String({ minLength: 1, maxLength: 100 }) }), body: Type.Object({ actor: Type.String({ minLength: 1, maxLength: 200 }), reason: Type.String({ minLength: 1, maxLength: 1000 }) }) } };
    app.post("/v1/vc/conflicts/:id/dismiss", conflictDecision, async (request, reply) => { try { return claims.dismissConflict(request.params.id, request.body); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/conflicts/:id/reopen", conflictDecision, async (request, reply) => { try { return claims.reopenConflict(request.params.id, request.body); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/deals/:id/claims", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ claimText: Type.String({ minLength: 1, maxLength: 10000 }), claimType: Type.Union([Type.Literal("founder_claim"), Type.Literal("verified_fact"), Type.Literal("inference"), Type.Literal("analyst_note")]), evidenceIds: Type.Array(Type.String({ format: "uuid" }), { minItems: 1 }), relationship: Type.Optional(Type.Union([Type.Literal("supports"), Type.Literal("refutes"), Type.Literal("context")])), actor: Type.String({ minLength: 1, maxLength: 200 }) }) },
    }, async (request, reply) => { try { return reply.code(201).send(claims.createClaim({ dealId: request.params.id, ...request.body })); } catch (error) { return sendImportError(error, reply); } });
    const Criterion = Type.Object({ dimensionKey: Type.String({ minLength: 1 }), criterionKey: Type.String({ minLength: 1 }), label: Type.String({ minLength: 1 }), weightBps: Type.Integer({ minimum: 0, maximum: 10000 }), ordinal: Type.Integer({ minimum: 0 }), scoringGuide: Type.String({ minLength: 1 }), requiredEvidence: Type.Array(Type.String({ minLength: 1 })), scoreDefinitions: Type.Record(Type.String(), Type.String()), criticalRedFlags: Type.Array(Type.String()) });
    const HardGate = Type.Object({ gateKey: Type.String({ minLength: 1 }), label: Type.String({ minLength: 1 }), field: Type.String({ minLength: 1 }), operator: Type.Union([Type.Literal("in"), Type.Literal("not_in"), Type.Literal("between")]), expectedValue: Type.Unknown(), ordinal: Type.Integer({ minimum: 0 }) });
    app.get("/v1/vc/fund-settings", async (_request, reply) => { try { return rubrics.settings(); } catch (error) { return sendImportError(error, reply); } });
    app.patch("/v1/vc/fund-settings", { schema: { body: Type.Object({ thesis: Type.String({ minLength: 1 }), targetStages: Type.Array(Type.String()), targetSectors: Type.Array(Type.String()), targetGeographies: Type.Array(Type.String()), checkSizeMin: nullableAmount, checkSizeMax: nullableAmount, defaultCheckSize: Type.Optional(nullableAmount), fundSize: Type.Optional(nullableFundSize), hardExclusions: Type.Array(Type.String()), actor: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return rubrics.updateFund(request.body); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/rubrics/:id/clone", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }), changeNote: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return reply.code(201).send(rubrics.cloneDraft({ sourceRubricId: request.params.id, ...request.body })); } catch (error) { return sendImportError(error, reply); } });
    app.patch("/v1/vc/rubrics/:id", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ name: Type.String({ minLength: 1 }), changeNote: Type.String({ minLength: 1 }), criteria: Type.Array(Criterion, { minItems: 1 }), hardGates: Type.Array(HardGate, { minItems: 1 }), actor: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return rubrics.updateDraft({ id: request.params.id, ...request.body }); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/rubrics/:id/publish", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return rubrics.publish(request.params.id, request.body.actor); } catch (error) { return sendImportError(error, reply); } });
    app.get("/v1/vc/deals/:id/fund-fit", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), querystring: Type.Object({ rubricVersionId: Type.Optional(Type.String({ format: "uuid" })) }) } }, async (request, reply) => { try { if (!request.query.rubricVersionId && !rubrics.hasTemplateForDeal(request.params.id)) return { status: "not_applicable", rubricVersionId: null, rubricContentHash: null, gates: [], note: "该阶段没有早期评分模板：只做数字抽取、原文核对和补件" }; return rubrics.fundFit(request.params.id, request.query.rubricVersionId); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/deals/:id/evaluation-runs", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ rubricVersionId: Type.Optional(Type.String({ format: "uuid" })), criterionScores: Type.Array(Type.Object({ criterionKey: Type.String({ minLength: 1 }), rawScore: nullableScore, confidence: Type.Optional(nullableConfidence), rationale: Type.String({ minLength: 1 }), evidenceIds: Type.Array(Type.String({ format: "uuid" })) })), criticalRiskCount: Type.Optional(Type.Integer({ minimum: 0 })), actor: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return reply.code(201).send(rubrics.createEvaluation({ dealId: request.params.id, ...request.body })); } catch (error) { return sendImportError(error, reply); } });
    app.get("/v1/vc/evaluation-runs/:id/reproduce", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) } }, async (request, reply) => { try { return rubrics.reproduce(request.params.id); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/deals/:id/screening-runs", {
      schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({
        actor: Type.String({ minLength: 1 }), rubricVersionId: Type.Optional(Type.String({ format: "uuid" })),
        expectedRevision: RuntimeRevision, revision: RuntimeRevision,
      }) },
    }, async (request, reply) => {
      try {
        const dealId = request.params.id;
        const { actor, expectedRevision, rubricVersionId } = request.body;
        checkMode(request.body.revision);
        if (expectedRevision !== undefined) {
          if (!checkBatch || rubricVersionId) throw new VcImportError("vc_screening_ineligible", 409);
          checkBatch(dealId, expectedRevision);
          claims.analyzeDeal(dealId, actor);
        }
        return reply.code(202).send(screeningAgent.start({ dealId, actor, ...(rubricVersionId ? {rubricVersionId} : {}) }));
      } catch (error) { return sendImportError(error, reply); }
    });
    app.get("/v1/vc/deals/:id/screening-runs", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) } }, async (request, reply) => { try { return { items: screeningAgent.list(request.params.id) }; } catch (error) { return sendImportError(error, reply); } });
    app.get("/v1/vc/screening-runs/:id", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) } }, async (request, reply) => { try { return screeningAgent.get(request.params.id); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/screening-runs/:id/cancel", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return screeningAgent.cancel(request.params.id, request.body.actor); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/screening-runs/:id/retry", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }), dimensionKeys: Type.Optional(Type.Array(Type.String({ minLength: 1 }))) }) } }, async (request, reply) => { try { return reply.code(202).send(screeningAgent.retry(request.params.id, request.body.actor, request.body.dimensionKeys)); } catch (error) { return sendImportError(error, reply); } });
    app.post("/v1/vc/screening-runs/:id/rerun", { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: Type.Object({ actor: Type.String({ minLength: 1 }) }) } }, async (request, reply) => { try { return reply.code(202).send(screeningAgent.rerun(request.params.id, request.body.actor)); } catch (error) { return sendImportError(error, reply); } });
  };
}
