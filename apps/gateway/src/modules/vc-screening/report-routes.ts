import { Type } from '@sinclair/typebox';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyReply } from 'fastify';
import { VcImportError } from './import-service.js';
import type { VcReportService } from './report-service.js';
const id = Type.String({ format: 'uuid' }), params = Type.Object({ id });
const reason = Type.String({ minLength: 1, maxLength: 4000 }), summary = Type.String({ maxLength: 280 });
const ids = Type.Array(id, { maxItems: 100 });
const score = Type.Union([Type.Null(),Type.Integer({ minimum: 0, maximum: 4 })]);
function fail(e: unknown, reply: FastifyReply) { if (e instanceof VcImportError) return reply.code(e.statusCode).send({ error: e.code, ...e.details }); throw e; }
export function vcReportRoutes(service: VcReportService): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get('/v1/vc/screening-runs/:id/reviews', { schema: { params } }, async (req,reply) => { try { return service.reviewState(req.params.id); } catch(e) { return fail(e,reply); } });
    app.post('/v1/vc/screening-runs/:id/reviews', { schema: { params, body: Type.Object({ dimensionKey: Type.String(), action: Type.Union([Type.Literal('approve'),Type.Literal('edit'),Type.Literal('flag')]), reason, expectedReviewId: Type.Union([id,Type.Null()]), criteria: Type.Optional(Type.Array(Type.Object({ criterionKey: Type.String(), score, rationale: reason, evidenceIds: ids }), { maxItems: 50 })) }, { additionalProperties: false }) } }, async (req,reply) => { try { return reply.code(201).send(service.review(req.params.id,req.body)); } catch(e) { return fail(e,reply); } });
    app.post('/v1/vc/screening-runs/:id/reports', { schema: { params, body: Type.Object({ requestId: id, reviewIds: Type.Array(id, { minItems: 8, maxItems: 8 }), finalDecision: Type.Union([Type.Literal('reject'),Type.Literal('watch'),Type.Literal('watch_requires_review'),Type.Literal('proceed')]), decisionReason: reason, support: summary, against: summary, unknowns: summary, conflicts: summary, nextActions: Type.String({ minLength: 1, maxLength: 280 }), evidenceIds: ids }, { additionalProperties: false }) } }, async (req,reply) => { try { return reply.code(201).send(service.create(req.params.id,req.body)); } catch(e) { return fail(e,reply); } });
    app.get('/v1/vc/deals/:id/reports', { schema: { params } }, async (req,reply) => { try { return { items: service.list(req.params.id) }; } catch(e) { return fail(e,reply); } });
    app.get('/v1/vc/reports/:id', { schema: { params } }, async (req,reply) => { try { return service.get(req.params.id); } catch(e) { return fail(e,reply); } });
  };
}
