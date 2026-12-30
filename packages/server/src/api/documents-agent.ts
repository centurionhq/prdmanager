/**
 * `POST .../documents/:docId/agent/messages` (SDD-009 §Diseño/§Endpoint, WO-172): streams the agent's
 * response to a new chat message via `text/event-stream`, for `editor` or superior (`can(subject,
 * 'use_agent')`), CSRF-protected like every other mutating `/api/app/*` route (the global hook in
 * `../csrf/register-csrf.js`, no per-route opt-in needed).
 *
 * Conversations are private per document+owner (SDD-009: "cada conversación es por documento y visible
 * solo para su dueño") — `findForDocumentAndOwner` scopes strictly to the calling user's own id, so this
 * route can never read or continue another user's conversation even within the same document.
 *
 * One active stream per user (SDD-009 "Una transmisión activa por usuario"): `activeStreamUserIds` is
 * process-wide (this server runs as a single instance, ADR-006), keyed by user id regardless of which
 * document/project the concurrent request targets — a second request from the same user while the first
 * is still streaming gets 409 `conflict`, never silently queued or left to race the first's writes.
 *
 * Abort: «Detener» (`.../agent/stop`), a session revocation or a shutdown abort the turn (`../agent/run-turn.ts`).
 * A dropped connection does not: the turn ends and is saved.
 */
import { can, sendAgentMessageInputSchema, stopConstruirTurnInputSchema } from '@prdm/contracts';
import { createTenantDb, type AgentMessageRecord, type AgentProposalRecord } from '@prdm/db';
import type { GraphDatabase } from '@prdm/core';
import type { CollabDocuments } from '../collab/collab-documents.js';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import type { LlmToolCall } from '../agent/llm-client.js';
import { buildAgentSystemPrompt } from '../agent/system-prompt.js';
import type { AgentTurnRunner } from '../agent/run-turn.js';
import { ALL_AGENT_TOOLS, type AgentToolContext } from '../agent/tools/index.js';
import { acceptAgentProposal, ProposalNotFoundError as AcceptProposalNotFoundError, ProposalNotPendingError as AcceptProposalNotPendingError } from '../collab/accept-agent-proposal.js';
import { rejectAgentProposal, ProposalNotFoundError as RejectProposalNotFoundError, ProposalNotPendingError as RejectProposalNotPendingError } from '../collab/reject-agent-proposal.js';
import { requireGraphDb } from '../engine/resolve-pg-project-engine.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from '../errors.js';
import type { AgentRateLimiter } from '../rate-limit/agent-rate-limits.js';
import { requireAppSession } from './app-session.js';
import { turnIdOf } from './construir-access.js';
import { requireMemberOrg } from './require-member-org.js';
import { resolveVisibleProject } from './projects.js';

export interface RegisterDocumentAgentRoutesOptions {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  graphDb?: GraphDatabase;
  /** WO-898: the shared SSE turn runner; `build-server.ts` builds one only when a model is configured. */
  turnRunner: AgentTurnRunner;
  /** WO-174: accept applies a proposal as a direct-connection server transaction, same as `../collab/restore.js`. */
  collab: CollabDocuments;
  /** WO-175: per-user requests-per-minute limit on this route. */
  rateLimiter: AgentRateLimiter;
}

interface ProposalRouteParams extends DocumentRouteParams {
  proposalId: string;
}

function toMessageSummary(message: AgentMessageRecord) {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    toolCalls: (message.toolCalls as LlmToolCall[] | null) ?? null,
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    model: message.model,
    // WO-492/WO-493 (SDD-040): persisting these was only half the job — "survives a reload" means the
    // panel can read them back, so they belong in the DTO too. `toolOk` is set only on a tool message,
    // `finishReason` only on a turn's last one.
    toolOk: message.toolOk,
    finishReason: message.finishReason,
    createdAt: message.createdAt.toISOString(),
  };
}

function toProposalSummary(proposal: AgentProposalRecord) {
  return {
    id: proposal.id,
    conversationId: proposal.conversationId,
    documentId: proposal.documentId,
    status: proposal.status,
    summary: proposal.summary,
    edits: proposal.edits,
    fieldsSet: proposal.fieldsSet,
    fieldsUnset: proposal.fieldsUnset,
    requestedBy: proposal.requestedBy,
    respondedBy: proposal.respondedBy,
    respondedAt: proposal.respondedAt?.toISOString() ?? null,
    createdAt: proposal.createdAt.toISOString(),
  };
}

interface DocumentRouteParams {
  orgSlug: string;
  projectSlug: string;
  docId: string;
}

export { disableRequestTimeout } from '../agent/run-turn.js';

export function registerDocumentAgentRoutes(app: FastifyInstance, opts: RegisterDocumentAgentRoutesOptions): void {
  const { auth, pool, env, graphDb, collab, rateLimiter, turnRunner } = opts;

  // WO-176: lets the chat panel restore the caller's own conversation (transcript + proposals) on mount,
  // rather than losing it on every page refresh — same "private per document+owner" scope as the POST
  // below, and the same use_agent gate (viewing your own agent conversation needs the same permission as
  // starting one).
  app.get<{ Params: DocumentRouteParams }>(
    '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/agent/conversation',
    { config: { access: { kind: 'session' } } },
    async (req) => {
      const session = await requireAppSession(auth, req, env.publicUrl);
      const org = await requireMemberOrg(pool, req.params.orgSlug, session.user.id);
      const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, session.user.id);
      if (!can(subject, 'use_agent')) throw new ForbiddenError();

      const tenantDb = createTenantDb(pool).forOrg(org.id);
      const existing = await tenantDb.forProject(project.id).documents.findByDocId(req.params.docId);
      if (!existing) throw new NotFoundError();

      const conversation = await tenantDb.agent.conversations.findForDocumentAndOwner(existing.document.id, session.user.id);
      if (!conversation) return { conversationId: null, messages: [], proposals: [] };

      const [messages, proposals] = await Promise.all([
        // WO-506: `null` = the whole transcript. The panel shows everything the user ever said here.
        tenantDb.agent.messages.listForConversation(conversation.id, null),
        tenantDb.agent.proposals.listForConversation(conversation.id),
      ]);
      return { conversationId: conversation.id, messages: messages.map(toMessageSummary), proposals: proposals.map(toProposalSummary) };
    },
  );

  app.post<{ Params: DocumentRouteParams; Body: unknown }>(
    '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/agent/messages',
    { config: { access: { kind: 'session' } } },
    async (req, reply) => {
      const session = await requireAppSession(auth, req, env.publicUrl);
      const userId = session.user.id;

      const org = await requireMemberOrg(pool, req.params.orgSlug, userId);
      const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, userId);
      if (!can(subject, 'use_agent')) throw new ForbiddenError();

      const parsed = sendAgentMessageInputSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError('invalid body');

      // SDD-009 §Seguridad y costo: rate limit and quota are both checked, and sanitized on failure —
      // neither the rate-limit nor the quota-exceeded response ever says which limit was hit or how much
      // capacity remains beyond the standard Retry-After header a rate limiter already exposes.
      const rateLimit = await rateLimiter.check(req, userId);
      if (!rateLimit.allowed) {
        void reply.header('retry-after', String(rateLimit.retryAfterSeconds));
        throw new RateLimitedError();
      }

      const tenantDb = createTenantDb(pool).forOrg(org.id);
      const existing = await tenantDb.forProject(project.id).documents.findByDocId(req.params.docId);
      if (!existing) throw new NotFoundError();

      await turnRunner.run({
        req,
        reply,
        orgId: org.id,
        userId,
        // The panel has one conversation per document and person, so the document names the turn to stop.
        conversationId: existing.document.id,
        turnId: turnIdOf(req),
        prepare: async (usageDate) => {
          const conversation =
            (await tenantDb.agent.conversations.findForDocumentAndOwner(existing.document.id, userId)) ??
            (await tenantDb.agent.conversations.create({ documentId: existing.document.id, ownerId: userId }));

          const toolCtx: AgentToolContext = {
            pool,
            graphDb: requireGraphDb(graphDb),
            orgId: org.id,
            project,
            document: existing.document,
            loadDocument: async () => (await tenantDb.forProject(project.id).documents.findByDocId(req.params.docId))?.document ?? null,
            conversationId: conversation.id,
            requestedBy: userId,
            // Re-resolved on every tool call (SDD-009 "re-leídos en cada llamada") — a role change or
            // removal mid-conversation takes effect on the very next tool call, not only at the next request.
            loadSubject: async () => {
              const freshOrg = await requireMemberOrg(pool, req.params.orgSlug, userId);
              return (await resolveVisibleProject(pool, freshOrg, req.params.projectSlug, userId)).subject;
            },
          };

          return {
            conversationId: conversation.id,
            // WO-474 (SDD-036/PRD-016): the split between plain metadata and fenced user text is
            // `buildAgentSystemPrompt`'s contract: see its module doc comment.
            systemPrompt: buildAgentSystemPrompt({
              docId: existing.document.docId,
              kind: existing.document.kind,
              workflowState: existing.document.workflowState,
              projectSlug: project.slug,
              orgSlug: org.slug,
              today: usageDate,
              documentTitle: existing.document.title,
              projectName: project.name,
              userHandle: session.user.name,
            }),
            userMessage: parsed.data.message,
            tools: ALL_AGENT_TOOLS,
            toolCtx,
          };
        },
      });
    },
  );

  // «Detener». Answers once the turn is saved, so the next message is not refused.
  app.post<{ Params: DocumentRouteParams; Body: unknown }>(
    '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/agent/stop',
    { config: { access: { kind: 'session' } } },
    async (req) => {
      const session = await requireAppSession(auth, req, env.publicUrl);
      const org = await requireMemberOrg(pool, req.params.orgSlug, session.user.id);
      const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, session.user.id);
      if (!can(subject, 'use_agent')) throw new ForbiddenError();
      const parsed = stopConstruirTurnInputSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationError('invalid body');
      const existing = await createTenantDb(pool).forOrg(org.id).forProject(project.id).documents.findByDocId(req.params.docId);
      if (!existing) throw new NotFoundError();
      return { stopped: await turnRunner.stop({ userId: session.user.id, conversationId: existing.document.id, turnId: parsed.data.turnId }) };
    },
  );

  app.post<{ Params: ProposalRouteParams }>(
    '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/agent/proposals/:proposalId/accept',
    { config: { access: { kind: 'session' } } },
    async (req) => {
      const session = await requireAppSession(auth, req, env.publicUrl);
      const org = await requireMemberOrg(pool, req.params.orgSlug, session.user.id);
      const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, session.user.id);
      if (!can(subject, 'accept_agent_proposal')) throw new ForbiddenError();

      const existing = await createTenantDb(pool).forOrg(org.id).forProject(project.id).documents.findByDocId(req.params.docId);
      if (!existing) throw new NotFoundError();

      try {
        const result = await acceptAgentProposal(pool, collab, {
          orgId: org.id,
          projectId: project.id,
          documentId: existing.document.id,
          proposalId: req.params.proposalId,
          acceptingUserId: session.user.id,
        });
        if (result.status === 'stale') return { status: 'stale' as const };
        const proposal = await createTenantDb(pool).forOrg(org.id).agent.proposals.findById(req.params.proposalId);
        return { status: 'accepted' as const, proposal: proposal ? toProposalSummary(proposal) : null, versionNo: result.version?.versionNo ?? null };
      } catch (error: unknown) {
        if (error instanceof AcceptProposalNotFoundError) throw new NotFoundError();
        if (error instanceof AcceptProposalNotPendingError) throw new ConflictError('this proposal has already been decided');
        throw error;
      }
    },
  );

  app.post<{ Params: ProposalRouteParams }>(
    '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/agent/proposals/:proposalId/reject',
    { config: { access: { kind: 'session' } } },
    async (req) => {
      const session = await requireAppSession(auth, req, env.publicUrl);
      const org = await requireMemberOrg(pool, req.params.orgSlug, session.user.id);
      const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, session.user.id);
      if (!can(subject, 'accept_agent_proposal')) throw new ForbiddenError();

      const existing = await createTenantDb(pool).forOrg(org.id).forProject(project.id).documents.findByDocId(req.params.docId);
      if (!existing) throw new NotFoundError();

      try {
        const proposal = await rejectAgentProposal(pool, { orgId: org.id, documentId: existing.document.id, proposalId: req.params.proposalId, rejectingUserId: session.user.id });
        return { status: 'rejected' as const, proposal: toProposalSummary(proposal) };
      } catch (error: unknown) {
        if (error instanceof RejectProposalNotFoundError) throw new NotFoundError();
        if (error instanceof RejectProposalNotPendingError) throw new ConflictError('this proposal has already been decided');
        throw error;
      }
    },
  );
}
