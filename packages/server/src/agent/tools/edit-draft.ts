/**
 * `edit_draft` (SDD-140, ADR-012 D3): the one tool that writes a document's content directly, and only a
 * `draft` or `in_review` one, attributed to the agent on behalf of the person, versioned and recorded so it
 * can be undone.
 */
import { z } from 'zod';
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import { createTenantDb, type AgentDocumentEditRecord } from '@prdm/db';
import type { Hocuspocus } from '@hocuspocus/server';
import { applyAgentUpdate } from '../../collab/apply-agent-update.js';
import { isDocumentForcedReadOnly } from '../../collab/authorize-document.js';
import { captureDocumentVersion } from '../../collab/versions.js';
import { applyDraftEdit, type AppliedDraftEdit } from '../construir/draft-edit.js';
import { toDocumentEdit } from '../construir/document-edit.js';
import { AgentToolError, requireDocument, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

const WRITABLE_STATES = new Set(['draft', 'in_review']);
const WRITABLE_KINDS = new Set(['BC', 'PRD']);

const fieldValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const inputSchema = z
  .object({
    summary: z.string().min(1).max(300),
    edits: z.array(z.object({ expectedText: z.string().min(1), occurrence: z.number().int().nonnegative().optional(), replacement: z.string().max(20_000) })).max(20).default([]),
    fields: z.object({ set: z.record(z.string(), fieldValue).optional(), unset: z.array(z.string()).max(20).optional() }).optional(),
  })
  .refine(({ edits, fields }) => edits.length > 0 || Object.keys(fields?.set ?? {}).length > 0 || (fields?.unset?.length ?? 0) > 0, 'say what to change: edits or fields');

async function assertWritable(ctx: AgentToolContext): Promise<void> {
  const current = await ctx.loadDocument();
  if (!current || isDocumentForcedReadOnly(current) || !WRITABLE_STATES.has(current.workflowState)) {
    throw new AgentToolError('document_read_only', 'only a draft or a document in review can be edited; this one cannot');
  }
}

export function createEditDraftTool(hocuspocus: Hocuspocus): AgentTool<z.input<typeof inputSchema>> {
  return {
    name: 'edit_draft',
    writes: true,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    description:
      'Writes into this conversation’s document right away (the person sees it and can undo it). "edits" replaces BODY text: quote expectedText exactly as read_document shows it, without the line numbers. "fields" changes frontmatter. All or nothing. Never invent metrics, evidence or costs.',
    inputSchema: inputSchema as z.ZodType<z.input<typeof inputSchema>>,
    async execute(ctx, raw) {
      const input = inputSchema.parse(raw);
      const document = requireDocument(ctx);
      if (!WRITABLE_KINDS.has(document.kind)) throw new AgentToolError('unsupported_kind', 'only a BC or a PRD can be written here');
      let applied: AppliedDraftEdit | undefined;
      let refusal: unknown;
      await applyAgentUpdate(ctx.pool, hocuspocus, {
        orgId: ctx.orgId,
        projectId: ctx.project.id,
        documentId: document.id,
        onBehalfOf: ctx.requestedBy,
        prepare: async () => {
          await assertWritable(ctx);
          return (doc) => {
            try {
              applied = applyDraftEdit(doc, input.edits, input.fields ?? {});
            } catch (error: unknown) {
              refusal = error;
              return false;
            }
          };
        },
      });
      if (refusal) throw refusal;
      if (!applied) throw new AgentToolError('not_written', 'nothing was written');

      const edits = createTenantDb(ctx.pool).forOrg(ctx.orgId).agent.documentEdits;
      const base = { conversationId: ctx.conversationId, documentId: document.id, requestedBy: ctx.requestedBy, summary: input.summary };
      const records: AgentDocumentEditRecord[] = [];
      for (const text of applied.texts) records.push(await edits.create({ ...base, text }));
      if (applied.fields) records.push(await edits.create({ ...base, fields: applied.fields }));
      await captureDocumentVersion(ctx.pool, ctx.orgId, { documentId: document.id, reason: 'agent_edit', createdBy: ctx.requestedBy });

      const written: ConstruirDocumentEdit[] = records.map((record) => toDocumentEdit(record, document.docId));
      for (const edit of written) ctx.emit?.({ type: 'document_edit', edit });
      return { written: written.map((edit) => edit.id), summary: input.summary };
    },
  };
}
