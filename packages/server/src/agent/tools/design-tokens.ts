/**
 * The agent's tools for the shared styles of a design (SDD-162, WO-1163): list its CSS variables and give
 * existing ones new values, applied at once as one revision. They reach only the design of the turn
 * (`ctx.design`), never one named by the model.
 */
import { designVariableChangesSchema, type DesignVariableChange } from '@prdm/contracts';
import { createTenantDb, type DesignRecord } from '@prdm/db';
import { z } from 'zod';
import { createDesignStore, DesignStoreError } from '../../design/store.js';
import { DesignVariableError, listDesignVariables, replaceDesignVariables, type DesignSourceFile } from '../../design/tokens.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

const MAX_LISTED = 100;

async function turnDesign(ctx: AgentToolContext): Promise<DesignRecord> {
  if (!ctx.design) throw new AgentToolError('no_design', 'there is no design to work on in this turn');
  const design = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.findById(ctx.design.id);
  if (!design || design.projectId !== ctx.project.id) throw new AgentToolError('no_design', 'the design of this turn no longer exists');
  return design;
}

/** The files that can declare or repeat a variable. */
async function styledFiles(ctx: AgentToolContext, designId: string): Promise<DesignSourceFile[]> {
  const designs = createTenantDb(ctx.pool).forOrg(ctx.orgId).designs;
  const files: DesignSourceFile[] = [];
  for (const { path } of await designs.listFiles(designId)) {
    if (!path.endsWith('.html') && !path.endsWith('.css')) continue;
    const file = await designs.readFile(designId, path);
    if (file) files.push({ path, content: file.content });
  }
  return files;
}

/** A generation job writes the whole design: a change made meanwhile would be lost under it. */
async function assertNoActiveJob(ctx: AgentToolContext, designId: string): Promise<void> {
  const jobs = await createTenantDb(ctx.pool).forOrg(ctx.orgId).jobs.list({ designId });
  if (jobs.some((job) => job.status === 'queued' || job.status === 'running')) {
    throw new AgentToolError('design_busy', 'this design is being generated; try again when it has finished');
  }
}

/**
 * Computes the change on what the design has now and writes it against that revision. If someone changed
 * the design in between, it is read again once, so nothing is written over.
 */
async function apply(ctx: AgentToolContext, changes: readonly DesignVariableChange[]) {
  const designId = ctx.design!.id;
  const store = createDesignStore(ctx.pool, ctx.orgId);
  for (let attempt = 1; ; attempt += 1) {
    const design = await turnDesign(ctx);
    await assertNoActiveJob(ctx, designId);
    const replaced = replaceDesignVariables(await styledFiles(ctx, designId), changes);
    if (replaced.files.length === 0) return { ...replaced, revision: design.revision };
    const progress = { type: 'design_progress' as const, designId, screens: replaced.screens };
    ctx.emit?.({ ...progress, status: 'working' });
    try {
      const author = { createdBy: ctx.requestedBy, origin: 'agent' as const, summary: ctx.design!.request };
      const { revision } = await store.editFiles(designId, { expectedRevision: design.revision, files: replaced.files }, author);
      ctx.emit?.({ ...progress, status: 'done' });
      ctx.emit?.({ type: 'design_edit', edit: { designId, revision, screens: replaced.screens, variables: replaced.variables, literals: replaced.literals } });
      return { ...replaced, revision };
    } catch (error: unknown) {
      ctx.emit?.({ ...progress, status: 'failed' });
      if (!(error instanceof DesignStoreError) || error.code !== 'version_conflict' || attempt > 1) throw error;
    }
  }
}

const listTool: AgentTool = {
  name: 'list_design_tokens',
  description: "Lists the CSS variables (colors, fonts, spacing, radii) that the screens of the design share: name, the values it has now and the screens that show it.",
  inputSchema: z.strictObject({}),
  writes: false,
  permission: 'view',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: false,
  async execute(ctx) {
    const design = await turnDesign(ctx);
    const variables = listDesignVariables(await styledFiles(ctx, design.id));
    return { title: design.title, variables: variables.slice(0, MAX_LISTED), ...(variables.length > MAX_LISTED ? { omitted: variables.length - MAX_LISTED } : {}) };
  },
};

const setInputSchema = z.strictObject({ changes: designVariableChangesSchema });

/** One per turn: it remembers that the turn already wrote. */
export function createDesignTokenTools(): readonly AgentTool[] {
  let written = false;
  const setTool: AgentTool = {
    name: 'set_design_tokens',
    description:
      'Gives existing CSS variables of the design a new value on every screen, at once and as one change the person can undo. It cannot create variables. Call it once, with every change. A value is written out: a color, a size, a number, a duration, a font family list or a shadow.',
    inputSchema: setInputSchema,
    writes: true,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(ctx, input) {
      if (written) throw new AgentToolError('already_changed', 'the design was already changed in this turn; put every change in one call next time');
      try {
        const { changes } = input as z.output<typeof setInputSchema>;
        const result = await apply(ctx, changes);
        written = result.files.length > 0;
        return {
          screensChanged: result.files.length === 0 ? 0 : result.screens.length,
          screens: result.screens,
          variables: result.variables,
          literalsNotChanged: result.literals,
          revision: result.revision,
        };
      } catch (error: unknown) {
        if (error instanceof DesignVariableError || error instanceof DesignStoreError) throw new AgentToolError(error.code, error.message);
        throw error;
      }
    },
  };
  return [listTool, setTool];
}
