import { Type } from '@sinclair/typebox';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { VcImportError } from './import-service.js';
import type { VcInstitutionalMemoryService } from './institutional-memory-service.js';

// One local operator identity across memory, decisions, notes and Copilot.
export function actorOf(req: { headers: Record<string, string | string[] | undefined>; body?: unknown }): string {
  const hdr = req.headers["x-proofdeck-actor"];
  const raw = Array.isArray(hdr) ? hdr[0] : hdr;
  if (raw) {
    try {
      const decoded = decodeURIComponent(raw).trim();
      if (decoded) return decoded.slice(0, 120);
    } catch {
      if (raw.trim()) return raw.trim().slice(0, 120);
    }
  }
  const bodyActor = typeof (req.body as { actor?: unknown } | undefined)?.actor === "string"
    ? ((req.body as { actor: string }).actor).trim()
    : "";
  return bodyActor.slice(0, 120) || "web-user";
}

const id = Type.String({ format: 'uuid' });
const params = Type.Object({ id });
const reason = Type.String({ minLength: 1, maxLength: 4000 });
const kinds = Type.Union([Type.Literal('fund'), Type.Literal('deal_history'), Type.Literal('decision'), Type.Literal('evidence')]);
function fail(error: unknown, reply: FastifyReply) { if (error instanceof VcImportError) return reply.code(error.statusCode).send({ error: error.code, ...error.details }); throw error; }
export function vcMemoryRoutes(
  memory: VcInstitutionalMemoryService,
  currentActor: (req: FastifyRequest) => string = () => 'local-user',
): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get('/v1/vc/memories', { schema: { querystring: Type.Object({ dealId: Type.Optional(id), status: Type.Optional(Type.String()) }) } }, async (req, reply) => { try { return { items: memory.list(req.query) }; } catch (e) { return fail(e, reply); } });
    app.get('/v1/vc/memories/:id', { schema: { params } }, async (req, reply) => { try { return memory.detail(req.params.id); } catch (e) { return fail(e, reply); } });
    app.post('/v1/vc/memories', { schema: { body: Type.Object({
      memoryType: kinds, content: Type.String({ minLength: 1, maxLength: 6000 }), reason,
      dealId: Type.Optional(id), dimensionKey: Type.Optional(Type.String()), stage: Type.Optional(Type.String({ maxLength: 100 })), sector: Type.Optional(Type.String({ maxLength: 200 })),
      sourceRunId: Type.Optional(id), sourceOverrideId: Type.Optional(id), evidenceIds: Type.Optional(Type.Array(id, { maxItems: 50 })),
      evidenceRelationship: Type.Optional(Type.Union([Type.Literal('supports'), Type.Literal('refutes'), Type.Literal('context')])), supersedesId: Type.Optional(id),
    }, { additionalProperties: false }) } }, async (req, reply) => { try { return reply.code(201).send(memory.create({ ...req.body, actor: currentActor(req) })); } catch (e) { return fail(e, reply); } });
    app.post('/v1/vc/memories/:id/review', { schema: { params, body: Type.Object({ action: Type.Union([Type.Literal('review'), Type.Literal('approve'), Type.Literal('reject'), Type.Literal('archive')]), reason }, { additionalProperties: false }) } }, async (req, reply) => { try { return memory.transition(req.params.id, req.body.action, currentActor(req), req.body.reason); } catch (e) { return fail(e, reply); } });
    app.get('/v1/vc/deals/:id/similar-memories', { schema: { params } }, async (req, reply) => { try { return { items: memory.similar(req.params.id) }; } catch (e) { return fail(e, reply); } });
    app.get('/v1/vc/deals/:id/decision-overrides', { schema: { params } }, async (req, reply) => { try { return { items: memory.overrides(req.params.id) }; } catch (e) { return fail(e, reply); } });
    app.post('/v1/vc/screening-runs/:id/decision-overrides', { schema: { params, body: Type.Object({ result: Type.Union([Type.Literal('reject'), Type.Literal('watch'), Type.Literal('watch_requires_review'), Type.Literal('proceed')]), reason, evidenceIds: Type.Optional(Type.Array(id, { maxItems: 50 })), promoteToMemory: Type.Optional(Type.Boolean()) }, { additionalProperties: false }) } }, async (req, reply) => { try { return reply.code(201).send(memory.recordOverride(req.params.id, { ...req.body, actor: currentActor(req) })); } catch (e) { return fail(e, reply); } });
  };
}
