/**
 * `propose_draft` (ADR-012 D2): the model never creates a document. It leaves a confirmation card, and the
 * person's click creates the draft with their own permissions.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { construirDocumentKindSchema, construirTitleSchema } from '@prdm/contracts';
import { assertDraftAllowed } from '../construir/draft-rules.js';
import { openCard } from '../construir/open-card.js';
import { TOOL_OUTPUT_MAX_BYTES } from './context.js';
import type { AgentTool } from './tool.js';

const inputSchema = z.object({
  documentKind: construirDocumentKindSchema,
  title: construirTitleSchema,
  initiativeId: z.string().min(1).max(20).optional(),
});

export const proposeDraftTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'propose_draft',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description:
    'Proposes creating the draft (BC or PRD) and ends your turn: the person confirms it with a button, you never create it. A PRD needs initiativeId, the id of an approved BC (see list_approved_initiatives). Say in your reply why it is a BC or a PRD.',
  inputSchema,
  async execute(ctx, input) {
    await assertDraftAllowed(ctx, input, ctx.document !== undefined);
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'create_draft', documentKind: input.documentKind, title: input.title, ...(input.initiativeId ? { initiativeId: input.initiativeId } : {}) });
    return { proposed: input.documentKind, status: 'waiting for the person to confirm' };
  },
};
