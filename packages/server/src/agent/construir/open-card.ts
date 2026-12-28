/** A conversation has at most one pending card: it is what `POST .../card` checks an answer against. */
import type { ConstruirCard } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { AgentToolContext } from '../tools/context.js';

export async function openCard(ctx: AgentToolContext, card: ConstruirCard): Promise<void> {
  await createTenantDb(ctx.pool).forOrg(ctx.orgId).agent.conversations.setCard(ctx.conversationId, card);
  ctx.emit?.({ type: 'card', card });
}
