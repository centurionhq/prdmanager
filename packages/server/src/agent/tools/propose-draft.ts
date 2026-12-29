/**
 * `propose_draft` (ADR-012 D2): the model never creates a document. It leaves a confirmation card, and the
 * person's click creates the draft with their own permissions.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { construirDocumentKindSchema, construirDraftLinksSchema, construirTitleSchema } from '@prdm/contracts';
import { assertDraftAllowed } from '../construir/draft-rules.js';
import { openCard } from '../construir/open-card.js';
import { TOOL_OUTPUT_MAX_BYTES } from './context.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const inputSchema = withoutBlankOptionals(
  z.object({
    documentKind: construirDocumentKindSchema,
    title: construirTitleSchema,
    ...construirDraftLinksSchema.shape,
  }),
);

export const proposeDraftTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'propose_draft',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description:
    'Proposes creating a draft and ends your turn: the person confirms it with a button, you never create it. Each kind takes only its own links, all of existing documents: BC none; PRD initiativeId (an approved BC, see list_approved_initiatives); FR initiativeId plus prdId (an approved PRD), or passageException when the whole request is one small change; SDD and ADR architects (approved PRD/FR) and impactsPaths (the code they govern, as the person says it); MRD justifiedBy (FB/ART, see search_evidence) when there is evidence; ART providesContextFor (approved BC/PRD/FR/MRD) when it applies. Say in your reply why it is that kind.',
  inputSchema,
  async execute(ctx, input) {
    await assertDraftAllowed(ctx, input, ctx.document !== undefined);
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'create_draft', ...input });
    return { proposed: input.documentKind, status: 'waiting for the person to confirm' };
  },
};
