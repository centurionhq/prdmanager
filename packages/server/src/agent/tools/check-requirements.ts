/** `check_requirements` (SDD-140): what the publication rules still ask of this conversation's document. */
import { z } from 'zod';
import { checkRequirements } from '../construir/requirements.js';
import { requireDocument } from './context.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

export const checkRequirementsTool: AgentTool<Record<string, never>> = {
  name: 'check_requirements',
  ...READ_ONLY_DECLARATION,
  description: 'Lists what still blocks publishing this document, with the same rules publishing applies. Call it after writing and before saying it is ready.',
  inputSchema: z.object({}) as z.ZodType<Record<string, never>>,
  async execute(ctx) {
    const requirements = await checkRequirements(ctx, requireDocument(ctx).docId);
    ctx.emit?.({ type: 'requirements', requirements });
    return requirements;
  },
};
