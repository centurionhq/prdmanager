/** What the design system tools of a conversation have in common (SDD-153). */
import type { DesignSystemDocument } from '@prdm/contracts';
import { createTenantDb, type DesignSystemsRepository } from '@prdm/db';
import { applyDesignSystemChanges } from '../../design/design-system-changes.js';
import { lookUpSystem, type FoundSystem } from '../../design/find-system.js';
import { cleanDocument } from '../../design/project-systems.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { ValidationError } from '../../errors.js';
import { AgentToolError, type AgentToolContext } from './context.js';

export const systemsOf = (ctx: AgentToolContext): DesignSystemsRepository => createTenantDb(ctx.pool).forOrg(ctx.orgId).designSystems;

export async function requireSystem(catalog: DesignSystemCatalog, ctx: AgentToolContext, id: string | undefined): Promise<FoundSystem> {
  const found = id === undefined ? null : await lookUpSystem(catalog, systemsOf(ctx), ctx.project.id, id);
  if (!found) throw new AgentToolError('unknown_design_system', 'this project has no design system with that id; see find_design_systems');
  return found;
}

/** A card is only shown for something that can be written when the person confirms it. */
export function assertWritable(base: DesignSystemDocument, changes: Parameters<typeof applyDesignSystemChanges>[1]): void {
  try {
    cleanDocument(applyDesignSystemChanges(base, changes));
  } catch (error: unknown) {
    if (error instanceof ValidationError) throw new AgentToolError('invalid_design_system', error.message);
    throw error;
  }
}
