/** `set_plan` (SDD-140, ADR-012 D6): the conversation's visible plan, replaced whole on every call. */
import { construirPlanSchema, type ConstruirPlan } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

export const setPlanTool: AgentTool<ConstruirPlan> = {
  name: 'set_plan',
  ...READ_ONLY_DECLARATION,
  permission: 'use_agent',
  description: 'Shows the person your plan for this conversation as a short list of tasks with their status. Send the whole list every time; update it as you move on.',
  inputSchema: construirPlanSchema,
  async execute(ctx, plan) {
    await createTenantDb(ctx.pool).forOrg(ctx.orgId).agent.conversations.setPlan(ctx.conversationId, plan);
    ctx.emit?.({ type: 'plan', plan });
    return { tasks: plan.tasks.length };
  },
};
