/**
 * `propose_preference` and `propose_forget_preference` (SDD-154, PRD-046 R15): a confirmation card. A project
 * preference is saved or deleted only by the person's click.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { construirPreferenceTextSchema } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES } from './context.js';
import type { AgentTool } from './tool.js';

const saveInput = z.object({ text: construirPreferenceTextSchema });

export const proposePreferenceTool: AgentTool<z.infer<typeof saveInput>> = {
  name: 'propose_preference',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description: 'Proposes remembering for this project how the person wants things done, in one line, and ends your turn: they confirm it with a button. Everyone in the project will see it.',
  inputSchema: saveInput,
  async execute(ctx, input) {
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'save_preference', title: 'Recordar preferencia', text: input.text });
    return { proposed: 'preference', status: 'waiting for the person to confirm' };
  },
};

const forgetInput = z.object({ preferenceId: z.uuid() });

export const proposeForgetPreferenceTool: AgentTool<z.infer<typeof forgetInput>> = {
  name: 'propose_forget_preference',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description: 'Proposes deleting one saved preference of this project, by the id the turn lists, and ends your turn: the person confirms it with a button.',
  inputSchema: forgetInput,
  async execute(ctx, input) {
    const preferences = await createTenantDb(ctx.pool).forOrg(ctx.orgId).preferences.list(ctx.project.id);
    const preference = preferences.find((candidate) => candidate.id === input.preferenceId);
    if (!preference) throw new AgentToolError('not_found', 'this project has no saved preference with that id');
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'forget_preference', title: 'Borrar preferencia', preferenceId: preference.id, text: preference.text });
    return { proposed: 'forget_preference', text: preference.text, status: 'waiting for the person to confirm' };
  },
};
