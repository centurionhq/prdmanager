/**
 * `show_design_version` (PRD-046 R12.2, WO-963): the person asks in the conversation to see how a design was, or
 * to compare it with how it is. It only moves their canvas: restoring is theirs to press. The summaries of the
 * versions are left out -- a designer's one is what was asked of it, in whoever's conversation that was.
 */
import { designPathSchema } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { z } from 'zod';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES } from './context.js';
import type { AgentTool } from './tool.js';

const LISTED_MAX = 50;
const inputSchema = z.strictObject({ designId: z.uuid().optional(), screen: designPathSchema.optional(), version: z.number().int().positive().optional(), compare: z.boolean().optional() });

export const showDesignVersionTool: AgentTool = {
  name: 'show_design_version',
  writes: false,
  permission: 'view',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: false,
  description:
    'Shows on the person\'s canvas an earlier version of a screen (version), alone or side by side with the current one (compare: true). Without version it only lists the versions. It changes nothing: the person restores with their own button.',
  inputSchema,
  async execute(ctx, input) {
    const { designId, screen, version, compare = false } = input as z.output<typeof inputSchema>;
    const { designs } = createTenantDb(ctx.pool).forOrg(ctx.orgId);
    const own = await designs.list({ projectId: ctx.project.id, conversationId: ctx.conversationId });
    const design = designId === undefined ? (own.length === 1 ? own[0] : undefined) : own.find((candidate) => candidate.id === designId);
    if (!design) throw new AgentToolError('unknown_design', `say which design, in designId: ${own.map((candidate) => candidate.id).join(', ')}`);
    const revisions = await designs.listRevisions(design.id);
    if (version === undefined) {
      const versions = revisions
        .map(({ number, origin, createdAt }) => ({ version: number, origin, at: createdAt.toISOString() }))
        .sort((a, b) => a.version - b.version)
        .slice(-LISTED_MAX);
      return { designId: design.id, current: design.revision, versions };
    }
    const found = revisions.find((revision) => revision.number === version);
    if (!found) throw new AgentToolError('unknown_version', `this design has versions 1 to ${design.revision}`);
    const screens = found.files.map((file) => file.path).filter((path) => path.endsWith('.html'));
    const path = screen ?? (screens.includes('index.html') ? 'index.html' : screens[0]);
    if (path === undefined || !screens.includes(path)) throw new AgentToolError('unknown_screen', 'that version has no such screen');
    ctx.emit?.({ type: 'design_version', designId: design.id, path, revision: version, compare });
    return { designId: design.id, screen: path, shown: version, current: design.revision, compare };
  },
};
