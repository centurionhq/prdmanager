/** `list_approved_initiatives` (SDD-140): the approved BCs a PRD can hang from. */
import { z } from 'zod';
import { listApprovedInitiatives } from '../construir/initiatives.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

export const listApprovedInitiativesTool: AgentTool<Record<string, never>> = {
  name: 'list_approved_initiatives',
  ...READ_ONLY_DECLARATION,
  description: 'Lists the approved BCs of this project: the only ones a PRD can be created from.',
  inputSchema: z.object({}) as z.ZodType<Record<string, never>>,
  async execute(ctx) {
    return { initiatives: await listApprovedInitiatives(ctx) };
  },
};
