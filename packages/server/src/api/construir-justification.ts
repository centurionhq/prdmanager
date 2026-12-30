/**
 * `.../construir/conversations/:id/justification` (SDD-147, WO-987): what justifies the business case or MRD of a
 * conversation, chosen or written by the person. The agent has no tool for it (`draft-edit.ts`): only this
 * session route, on the person's own click, writes `justified_by`, and it is attributed to them.
 */
import { can, construirJustifyInputSchema, type ConstruirJustificationOptions, type ConstruirJustified } from '@prdm/contracts';
import { projectDoc } from '@prdm/collab';
import { submitFeedback, type ParsedDoc } from '@prdm/core';
import type { FastifyInstance } from 'fastify';
import { scanProject, type ProjectScope } from '../agent/construir/initiatives.js';
import { safeErrorFields } from '../agent/safe-error.js';
import { applyAgentUpdate } from '../collab/apply-agent-update.js';
import { isDocumentForcedReadOnly } from '../collab/authorize-document.js';
import { reconstructLiveYDoc } from '../collab/reconstruct-ydoc.js';
import { captureDocumentVersion } from '../collab/versions.js';
import { requireGraphDb, resolvePgProjectEngine } from '../engine/resolve-pg-project-engine.js';
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from '../errors.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, type ConstruirAccess, type ConversationRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';
import { userAgentOf } from './projects.js';

const FIELD = 'justified_by';
const WRITABLE_STATES = new Set(['draft', 'in_review']);
/** Publishing accepts them, but a discarded or repeated feedback justifies nothing. */
const DISCARDED = new Set(['dismissed', 'duplicate']);

type Candidate = ConstruirJustificationOptions['candidates'][number];

function toCandidates(docs: readonly ParsedDoc[]): Candidate[] {
  return docs
    .flatMap(({ frontmatter, node }): Candidate[] => {
      if (frontmatter.type !== 'FB' && frontmatter.type !== 'ART') return [];
      if (DISCARDED.has(String(node.status))) return [];
      return [{ id: node.id, kind: frontmatter.type, title: node.title }];
    })
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

function linked(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** The conversation's document, only when it is a BC or a MRD: the rest are born with their links. */
async function requireJustifiable(access: ConstruirAccess, conversationId: string) {
  const conversation = await requireOwnConversation(access, conversationId);
  const document = conversation.documentId ? await access.documents.findById(conversation.documentId) : null;
  if (!document || (document.kind !== 'BC' && document.kind !== 'MRD')) throw new NotFoundError();
  return document;
}

export function registerConstruirJustificationRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  const { pool, hocuspocus, rateLimiter } = opts;
  const path = `${CONSTRUIR_ROUTE_PREFIX}/:conversationId/justification`;
  const config = { access: { kind: 'session' as const } };
  const scopeOf = (access: ConstruirAccess): ProjectScope => ({ pool, graphDb: requireGraphDb(opts.graphDb), orgId: access.org.id, project: access.project });

  app.get<{ Params: ConversationRouteParams }>(path, { config }, async (req): Promise<ConstruirJustificationOptions> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const document = await requireJustifiable(access, req.params.conversationId);
    const { ydoc, hasLiveHistory } = await reconstructLiveYDoc(pool, access.org.id, document.id);
    return {
      docId: document.docId,
      // A draft nobody has opened yet has no live copy, and nothing linked either.
      justifiedBy: hasLiveHistory ? linked(projectDoc(ydoc).fields[FIELD]) : [],
      candidates: toCandidates(await scanProject(scopeOf(access))),
      canRegister: can(access.subject, 'submit_feedback'),
    };
  });

  app.post<{ Params: ConversationRouteParams; Body: unknown }>(path, { config }, async (req, reply): Promise<ConstruirJustified> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const parsed = construirJustifyInputSchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('invalid body');
    const rateLimit = await rateLimiter.check(req, access.userId);
    if (!rateLimit.allowed) {
      void reply.header('retry-after', String(rateLimit.retryAfterSeconds));
      throw new RateLimitedError();
    }
    const document = await requireJustifiable(access, req.params.conversationId);
    const requireEditable = async (): Promise<void> => {
      const current = await access.documents.findById(document.id);
      if (!current || isDocumentForcedReadOnly(current) || !WRITABLE_STATES.has(current.workflowState)) throw new ConflictError('this document can no longer be edited');
    };
    // Checked before a feedback is registered for a document that could not take it.
    await requireEditable();

    // What follows a write that already happened is logged if it fails, never reported as a failure: a retry
    // would register the same feedback twice.
    const bestEffort = <T>(step: string, run: Promise<T>) =>
      run.catch((error: unknown) => {
        req.log.error({ step, ...safeErrorFields(error) }, 'a justification was written but not fully recorded');
        return undefined;
      });
    const record = (action: string, target: string, metadata: Record<string, unknown>) =>
      bestEffort('audit', access.tenantDb.auditLog.record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action, target, metadata, ip: req.ip, userAgent: userAgentOf(req) }));

    const scope = scopeOf(access);
    let chosen: string[];
    if ('text' in parsed.data) {
      if (!can(access.subject, 'submit_feedback')) throw new ForbiddenError();
      const engine = resolvePgProjectEngine(pool, scope.graphDb, access.org.id, access.project);
      const submitted = await submitFeedback(engine, { text: parsed.data.text, source: 'construir' });
      // Recorded right away: the feedback exists whether or not linking it works.
      await record('feedback.submitted', submitted.id, { reason: submitted.reason, linkedTo: submitted.linkedTo, via: 'construir' });
      chosen = [submitted.id];
    } else {
      const offered = new Set(toCandidates(await scanProject(scope)).map((candidate) => candidate.id));
      if (parsed.data.ids.some((id) => !offered.has(id))) throw new ValidationError('only a feedback or an artifact of this project can justify a document');
      chosen = parsed.data.ids;
    }

    let justifiedBy: string[] = [];
    await applyAgentUpdate(pool, hocuspocus, {
      orgId: access.org.id,
      projectId: access.project.id,
      documentId: document.id,
      onBehalfOf: access.userId,
      actor: 'user',
      prepare: async () => {
        await requireEditable();
        return (doc) => {
          const frontmatter = doc.getMap<string[]>('fm');
          justifiedBy = [...new Set([...linked(frontmatter.get(FIELD)), ...chosen])];
          frontmatter.set(FIELD, justifiedBy);
        };
      },
    });

    await bestEffort('version', captureDocumentVersion(pool, access.org.id, { documentId: document.id, reason: 'manual', label: 'justification', createdBy: access.userId }));
    await record('document.justified', document.docId, { justifiedBy: chosen, via: 'construir' });
    return { justifiedBy };
  });
}
