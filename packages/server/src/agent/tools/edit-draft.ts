/**
 * `edit_draft` (SDD-140, ADR-012 D3): the one tool that writes a document's content directly, and only a
 * `draft` or `in_review` one, attributed to the agent on behalf of the person, versioned and recorded so it
 * can be undone.
 */
import { z } from 'zod';
import { construirDocumentKindSchema, type ConstruirDocumentEdit } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { CollabDocuments } from '../../collab/collab-documents.js';
import { applyAgentUpdate } from '../../collab/apply-agent-update.js';
import { isDocumentForcedReadOnly } from '../../collab/authorize-document.js';
import { captureDocumentVersion } from '../../collab/versions.js';
import { applyDraftEdit, type AppliedDraftEdit } from '../construir/draft-edit.js';
import { toDocumentEdits } from '../construir/document-edit.js';
import { safeErrorFields } from '../safe-error.js';
import { AgentToolError, requireDocument, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

const WRITABLE_STATES = new Set(['draft', 'in_review']);
/** Every kind created from the chat; a feedback is the person's own words and a work order is generated. */
const WRITABLE_KINDS: ReadonlySet<string> = new Set(construirDocumentKindSchema.options);

const fieldValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const inputSchema = z
  .object({
    summary: z.string().min(1).max(300),
    edits: z
      .array(
        z
          .object({ expectedText: z.string().min(1).optional(), section: z.string().min(1).optional(), occurrence: z.number().int().nonnegative().optional(), replacement: z.string().max(20_000) })
          .refine(({ expectedText, section }) => (expectedText === undefined) !== (section === undefined), 'give expectedText or section, one of the two'),
      )
      .max(20)
      .default([]),
    fields: z.object({ set: z.record(z.string(), fieldValue).optional(), unset: z.array(z.string()).max(20).optional() }).optional(),
  })
  .refine(({ edits, fields }) => edits.length > 0 || Object.keys(fields?.set ?? {}).length > 0 || (fields?.unset?.length ?? 0) > 0, 'say what to change: edits or fields');

async function assertWritable(ctx: AgentToolContext): Promise<void> {
  const current = await ctx.loadDocument();
  if (!current || isDocumentForcedReadOnly(current) || !WRITABLE_STATES.has(current.workflowState)) {
    throw new AgentToolError('document_read_only', 'only a draft or a document in review can be edited; this one cannot');
  }
}

export function createEditDraftTool(collab: CollabDocuments): AgentTool<z.input<typeof inputSchema>> {
  return {
    name: 'edit_draft',
    writes: true,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    description:
      'Writes into this conversation’s document right away (the person sees it and can undo it). "edits" replaces BODY text: quote expectedText exactly as read_document shows it, without the line numbers. To rewrite or delete a whole section do not quote it: give "section", its heading line (e.g. "## Alcance"); "replacement" is then the whole new section, heading included, or "" to delete it; its subsections go with it. Keep each call small: one long section per call. "fields" changes frontmatter lists, only in a BC or a PRD: tags (and evolves_from in a PRD); links such as justified_by or implements are set by the person. All or nothing. Never invent metrics, evidence or costs.',
    inputSchema: inputSchema as z.ZodType<z.input<typeof inputSchema>>,
    async execute(ctx, raw) {
      const input = inputSchema.parse(raw);
      const document = requireDocument(ctx);
      if (!WRITABLE_KINDS.has(document.kind)) throw new AgentToolError('unsupported_kind', `a ${document.kind} cannot be written here`);
      let applied: AppliedDraftEdit | undefined;
      let refusal: unknown;
      await applyAgentUpdate(collab, {
        orgId: ctx.orgId,
        projectId: ctx.project.id,
        documentId: document.id,
        onBehalfOf: ctx.requestedBy,
        prepare: async () => {
          await assertWritable(ctx);
          return (doc) => {
            try {
              applied = applyDraftEdit(doc, input.edits, input.fields ?? {}, document.kind);
            } catch (error: unknown) {
              refusal = error;
              return false;
            }
          };
        },
      });
      if (refusal) throw refusal;
      if (!applied) throw new AgentToolError('not_written', 'nothing was written');

      // The document is already written: whatever fails from here on is logged, and the call still succeeds,
      // or the model would write it a second time.
      const bestEffort = <T>(step: string, run: Promise<T>) =>
        run.catch((error: unknown) => {
          ctx.log?.error({ step, conversationId: ctx.conversationId, ...safeErrorFields(error) }, 'an agent edit was written but not fully recorded');
          return undefined;
        });
      const base = { conversationId: ctx.conversationId, documentId: document.id, requestedBy: ctx.requestedBy, summary: input.summary };
      const changes = [...applied.texts.map((text) => ({ ...base, text })), ...(applied.fields ? [{ ...base, fields: applied.fields }] : [])];
      const records = (await bestEffort('record', createTenantDb(ctx.pool).forOrg(ctx.orgId).agent.documentEdits.createMany(changes))) ?? [];
      await bestEffort('version', captureDocumentVersion(ctx.pool, ctx.orgId, { documentId: document.id, reason: 'agent_edit', createdBy: ctx.requestedBy }));

      const written: ConstruirDocumentEdit[] = toDocumentEdits(records, () => document.docId);
      for (const edit of written) ctx.emit?.({ type: 'document_edit', edit });
      const note = records.length === 0 ? { note: 'written, but it cannot be undone from here; do not write it again' } : {};
      return { written: written.map((edit) => edit.id), summary: input.summary, ...note };
    },
  };
}
