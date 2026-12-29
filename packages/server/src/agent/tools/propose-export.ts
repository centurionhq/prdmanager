/**
 * `propose_export` (SDD-155; WO-1073): the person asks in the conversation to take a design away. The card
 * says which and as what; only their click queues the export, with their permissions.
 */
import { randomUUID } from 'node:crypto';
import { exportFormatSchema, exportViewportSchema } from '@prdm/contracts';
import { createTenantDb, type DesignRecord } from '@prdm/db';
import { z } from 'zod';
import type { Exporter } from '../../export/exporter.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const inputSchema = withoutBlankOptionals(z.object({ designId: z.uuid().optional(), format: exportFormatSchema, viewport: exportViewportSchema.optional() }));
type Input = z.infer<typeof inputSchema>;

async function designOf(ctx: AgentToolContext, designId: string | undefined): Promise<DesignRecord> {
  const own = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.list({ projectId: ctx.project.id, conversationId: ctx.conversationId });
  if (own.length === 0) throw new AgentToolError('no_design', 'this conversation has no design to export');
  const found = designId === undefined ? (own.length === 1 ? own[0] : undefined) : own.find((design) => design.id === designId);
  if (!found) throw new AgentToolError('unknown_design', `say which design, in designId: ${own.map((design) => design.id).join(', ')}`);
  return found;
}

export function proposeExportTool(exporter: Exporter): AgentTool<Input> {
  return {
    name: 'propose_export',
    writes: false,
    permission: 'view',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: true,
    description:
      'Proposes, with a card the person confirms, exporting a design of this conversation and ends your turn. format: "html", "zip" (every file), "react", "markdown", "pdf" (a slide per page for a deck), "pptx" (decks only), "webm" (video of the screen\'s animation, up to 30 s: what "pasalo a video" asks for), "handoff" (the package for development: it gives a link the person adds to the PRD) or "png" (viewport "desktop", "tablet" or "mobile"). If it cannot be done, the error says why: tell the person.',
    inputSchema,
    async execute(ctx, { designId, format, viewport }) {
      const design = await designOf(ctx, designId);
      const refused = await exporter.refusal(design, format, await ctx.loadSubject());
      if (refused) throw new AgentToolError('export_unavailable', refused);
      await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'export_design', title: design.title, designId: design.id, format, ...(viewport && format === 'png' ? { viewport } : {}) });
      return { proposed: format, status: 'waiting for the person to confirm' };
    },
  };
}
