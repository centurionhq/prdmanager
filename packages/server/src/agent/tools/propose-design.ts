/** `propose_design` (WO-940, ADR-012 D2): a confirmation card; the job is queued only by the person's click. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createTenantDb } from '@prdm/db';
import { CONSTRUIR_BRIEF_MAX_LENGTH, construirTitleSchema, designKindSchema } from '@prdm/contracts';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const inputSchema = withoutBlankOptionals(
  z.object({
    title: construirTitleSchema,
    designKind: designKindSchema,
    brief: z.string().min(1).max(CONSTRUIR_BRIEF_MAX_LENGTH),
    sectionAnchor: z.string().min(1).max(200).optional(),
    designId: z.uuid().optional(),
  }),
);

async function ownTitle(ctx: AgentToolContext, designId: string): Promise<string> {
  const design = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.findById(designId);
  if (!design || design.projectId !== ctx.project.id || design.conversationId !== ctx.conversationId) {
    throw new AgentToolError('unknown_design', 'this conversation has no design with that id; omit designId to make a new one');
  }
  return design.title;
}

export const proposeDesignTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'propose_design',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description:
    'Proposes generating a design (or, with designId, changing one of this conversation) and ends your turn: the person confirms it with a button. "brief" is all the designer gets.',
  inputSchema,
  async execute(ctx: AgentToolContext, input) {
    // A change is confirmed against the real name of the design, not one the model gave it.
    const title = input.designId ? await ownTitle(ctx, input.designId) : input.title;
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'generate_design', ...input, title });
    return { proposed: input.designKind, status: 'waiting for the person to confirm' };
  },
};
