/**
 * `edit_design_source` (SDD-142 F3-09, WO-955): the person asks in the conversation to change the HTML of a
 * screen; there is no code panel. Exact pieces are replaced over a version the model has read, as one revision
 * the person can undo, and the store refuses what a design may not hold. It reaches only the design of the turn.
 */
import { z } from 'zod';
import { createTenantDb } from '@prdm/db';
import { createDesignStore, DesignStoreError, ElementLockedError } from '../../design/store.js';
import { designEditEvent, EDIT_DESIGN_SOURCE_TOOL } from '../construir/design-events.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES } from './context.js';
import { DESIGN_WRITE_MAX_CHARS } from './design-files.js';
import { assertNoActiveJob } from './design-tokens.js';
import type { AgentTool } from './tool.js';

const MAX_CHANGES = 10;

const inputSchema = z.strictObject({
  path: z.string().min(1).max(200).regex(/\.html$/, 'a screen (.html)'),
  /** The `version` `read_design_file` answered. */
  version: z.number().int().positive(),
  /** What changed, in a few words, for the person. */
  summary: z.string().min(1).max(200),
  changes: z
    .array(z.strictObject({ expectedText: z.string().min(1).max(DESIGN_WRITE_MAX_CHARS), replacement: z.string().max(DESIGN_WRITE_MAX_CHARS), occurrence: z.number().int().nonnegative().optional() }))
    .min(1)
    .max(MAX_CHANGES),
});

/** One per turn: it remembers that the turn already wrote. */
export function createEditDesignSourceTool(): AgentTool {
  let written = false;
  return {
    name: EDIT_DESIGN_SOURCE_TOOL,
    description:
      'Changes the HTML of one screen, when the person asks about its code or its source: replaces exact pieces of the text read with read_design_file, at once and as one change they can undo. Call it once, with every change. Scripts, handlers and outside addresses are refused and then nothing changes. A redesign is propose_design, not this.',
    inputSchema,
    writes: true,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(ctx, input) {
      if (written) throw new AgentToolError('already_changed', 'the source was already changed in this turn; put every change in one call next time');
      const { path, version, summary, changes } = input as z.output<typeof inputSchema>;
      const design = ctx.design && (await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.findById(ctx.design.id));
      if (!design || design.projectId !== ctx.project.id) throw new AgentToolError('no_design', 'there is no design to work on in this turn');
      await assertNoActiveJob(ctx, design.id);
      try {
        const author = { createdBy: ctx.requestedBy, origin: 'agent' as const, summary: ctx.design!.request };
        const { revision } = await createDesignStore(ctx.pool, ctx.orgId).editSource(design.id, { path, expectedVersion: version, changes }, author);
        written = true;
        const result = { designId: design.id, path, revision, summary };
        const event = designEditEvent(result, EDIT_DESIGN_SOURCE_TOOL);
        if (event) ctx.emit?.(event);
        return result;
      } catch (error: unknown) {
        if (error instanceof ElementLockedError) throw new AgentToolError(error.code, `${error.message}. Only a person can unlock it: do not try again.`);
        if (error instanceof DesignStoreError) throw new AgentToolError(error.code, error.message);
        throw error;
      }
    },
  };
}
