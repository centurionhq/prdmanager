/**
 * `POST .../construir/conversations/:id/edits/:editId/undo` (SDD-140, ADR-012 D4): undoes one edit of the
 * agent, the whole `edit_draft` call, as the person's own inverse edit, or answers 409 without touching anything.
 */
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { rowsOfCall, toDocumentEdits } from '../agent/construir/document-edit.js';
import { safeErrorFields } from '../agent/safe-error.js';
import { applyAgentUpdate } from '../collab/apply-agent-update.js';
import { isDocumentForcedReadOnly } from '../collab/authorize-document.js';
import { revertAgentEdit } from '../collab/undo-agent-edit.js';
import { captureDocumentVersion } from '../collab/versions.js';
import { ConflictError, NotFoundError, RateLimitedError } from '../errors.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, type ConversationRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';

interface EditRouteParams extends ConversationRouteParams {
  editId: string;
}

const WRITABLE_STATES = new Set(['draft', 'in_review']);

export function registerConstruirUndoRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  const { pool, hocuspocus, rateLimiter } = opts;

  app.post<{ Params: EditRouteParams }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/edits/:editId/undo`, { config: { access: { kind: 'session' } } }, async (req, reply): Promise<{ edit: ConstruirDocumentEdit }> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const rateLimit = await rateLimiter.check(req, access.userId);
    if (!rateLimit.allowed) {
      void reply.header('retry-after', String(rateLimit.retryAfterSeconds));
      throw new RateLimitedError();
    }
    const conversation = await requireOwnConversation(access, req.params.conversationId);
    const edits = access.tenantDb.agent.documentEdits;
    const edit = z.uuid().safeParse(req.params.editId).success ? await edits.findById(req.params.editId) : null;
    if (!edit || edit.conversationId !== conversation.id) throw new NotFoundError();
    const editableDocument = async () => {
      const document = await access.documents.findById(edit.documentId);
      if (!document) throw new NotFoundError();
      if (isDocumentForcedReadOnly(document) || !WRITABLE_STATES.has(document.workflowState)) throw new ConflictError('this document can no longer be edited');
      return document;
    };
    const document = await editableDocument();

    const rows = rowsOfCall(await edits.listForConversation(conversation.id), edit);
    const pending = rows.filter((row) => row.undoneAt === null);
    // Claimed first, so two clicks cannot both invert the same edit.
    const claimed = await edits.markUndone(pending.map((row) => row.id), access.userId);
    const claimedIds = claimed.map((row) => row.id);
    if (pending.length === 0 || claimed.length !== pending.length) {
      await edits.clearUndone(claimedIds);
      throw new ConflictError('this edit was already undone');
    }
    const reverted = await applyAgentUpdate(pool, hocuspocus, {
      orgId: access.org.id,
      projectId: access.project.id,
      documentId: document.id,
      onBehalfOf: access.userId,
      actor: 'user',
      // Checked again with the live document open: it may have been frozen since the request arrived.
      prepare: async () => {
        await editableDocument();
        // All or nothing: declining discards whatever the earlier rows changed in this clone.
        return (doc) => claimed.every((row) => revertAgentEdit(doc, row));
      },
    }).catch(async (error: unknown) => {
      await edits.clearUndone(claimedIds);
      throw error;
    });
    if (!reverted) {
      await edits.clearUndone(claimedIds);
      throw new ConflictError('what the agent wrote has since been changed, so it was left as it is');
    }
    // The undo is already in the document: a version that cannot be captured does not make it a failure.
    await captureDocumentVersion(pool, access.org.id, { documentId: document.id, reason: 'agent_edit', label: 'undo', createdBy: access.userId }).catch((error: unknown) => {
      req.log.error({ conversationId: conversation.id, ...safeErrorFields(error) }, 'an undone agent edit was not versioned');
    });

    const after = rows.map((row) => claimed.find((other) => other.id === row.id) ?? row);
    return { edit: toDocumentEdits(after, () => document.docId)[0]! };
  });
}
