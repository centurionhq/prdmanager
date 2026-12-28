/** Which design system each project has chosen (SDD-141; WO-939). */
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { projectDesignSystems } from './schema/design-system.js';
import { withTenantTx } from './tenant.js';

export interface DesignSystemsRepository {
  /** `null` while the project has not chosen one. */
  activeId(projectId: string): Promise<string | null>;
  setActive(projectId: string, systemId: string, updatedBy: string): Promise<void>;
}

export function buildDesignSystemsRepository(pool: Pool, orgId: string): DesignSystemsRepository {
  return {
    activeId: (projectId) =>
      withTenantTx(pool, orgId, async (tx) => {
        const [row] = await tx.select({ systemId: projectDesignSystems.systemId }).from(projectDesignSystems).where(eq(projectDesignSystems.projectId, projectId));
        return row?.systemId ?? null;
      }),
    setActive: (projectId, systemId, updatedBy) =>
      withTenantTx(pool, orgId, async (tx) => {
        await tx
          .insert(projectDesignSystems)
          .values({ projectId, orgId, systemId, updatedBy })
          .onConflictDoUpdate({ target: projectDesignSystems.projectId, set: { systemId, updatedBy, updatedAt: new Date() } });
      }),
  };
}
