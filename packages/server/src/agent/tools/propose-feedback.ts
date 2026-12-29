/** `propose_feedback` (ADR-012 D2): a confirmation card; the feedback is registered only by the person's click. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AGENT_USER_MESSAGE_MAX_LENGTH, construirTitleSchema } from '@prdm/contracts';
import { openCard } from '../construir/open-card.js';
import { TOOL_OUTPUT_MAX_BYTES } from './context.js';
import type { AgentTool } from './tool.js';

const inputSchema = z.object({ title: construirTitleSchema, body: z.string().min(1).max(AGENT_USER_MESSAGE_MAX_LENGTH) });

export const proposeFeedbackTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'propose_feedback',
  writes: false,
  permission: 'submit_feedback',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description: 'Proposes registering the person’s observation as feedback (FB) and ends your turn: they confirm it with a button. Use only their own words and facts.',
  inputSchema,
  async execute(ctx, input) {
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'create_feedback', title: input.title, body: input.body });
    return { proposed: 'FB', status: 'waiting for the person to confirm' };
  },
};
