/**
 * `propose_duplicate` (SDD-142 F3-17, WO-963): a card with the name of the copy. The copy is made only by the
 * person's click.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { construirTitleSchema } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES } from './context.js';
import type { AgentTool } from './tool.js';

const TITLE_MAX = 200;
const SUFFIX = ' (copia)';

const inputSchema = z.strictObject({ designId: z.uuid().optional(), name: construirTitleSchema.optional() });

export const proposeDuplicateTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'propose_duplicate',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description: 'Proposes duplicating a design of this conversation and ends your turn: a card with the name of the copy, which the person confirms. The copy has no document and no approved version.',
  inputSchema,
  async execute(ctx, { designId, name }) {
    const all = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.list({ projectId: ctx.project.id, conversationId: ctx.conversationId });
    const written = all.filter((design) => design.revision > 0);
    const wanted = designId ?? ctx.design?.id;
    const design = wanted === undefined ? (written.length === 1 ? written[0] : undefined) : written.find((candidate) => candidate.id === wanted);
    if (!design) throw new AgentToolError('unknown_design', `say which design, in designId: ${written.map((candidate) => candidate.id).join(', ')}`);
    const title = name ?? `${design.title.slice(0, TITLE_MAX - SUFFIX.length)}${SUFFIX}`;
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'duplicate_design', title, designId: design.id, sourceTitle: design.title, version: design.revision });
    return { proposed: 'duplicate', title, sourceTitle: design.title, version: design.revision, status: 'waiting for the person to confirm' };
  },
};
