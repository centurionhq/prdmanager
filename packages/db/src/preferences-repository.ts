/** A project's saved preferences (SDD-154, PRD-046 R15; WO-1048). Who may save or delete is the caller's check. */
import { and, asc, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { PREFERENCE_MAX_LENGTH, projectPreferences } from './schema/preferences.js';
import { withTenantTx } from './tenant.js';

export type ProjectPreferenceRecord = typeof projectPreferences.$inferSelect;

export interface PreferencesRepository {
  /** Trims the text; throws when it is empty or longer than {@link PREFERENCE_MAX_LENGTH}. */
  add(input: { projectId: string; text: string; createdBy: string }): Promise<ProjectPreferenceRecord>;
  /** Oldest first. */
  list(projectId: string): Promise<ProjectPreferenceRecord[]>;
  /** `false` when the project has no such preference. */
  remove(projectId: string, id: string): Promise<boolean>;
}

export function buildPreferencesRepository(pool: Pool, orgId: string): PreferencesRepository {
  return {
    add: async ({ projectId, text, createdBy }) => {
      const trimmed = text.trim();
      // Counted in characters, as the database does, not in UTF-16 units.
      const length = [...trimmed].length;
      if (length === 0 || length > PREFERENCE_MAX_LENGTH) throw new Error(`a preference has between 1 and ${PREFERENCE_MAX_LENGTH} characters`);
      return withTenantTx(pool, orgId, async (tx) => {
        const [row] = await tx.insert(projectPreferences).values({ orgId, projectId, text: trimmed, createdBy }).returning();
        if (!row) throw new Error(`failed to save a preference of project ${projectId}`);
        return row;
      });
    },
    list: (projectId) =>
      withTenantTx(pool, orgId, (tx) =>
        tx.select().from(projectPreferences).where(eq(projectPreferences.projectId, projectId)).orderBy(asc(projectPreferences.createdAt), asc(projectPreferences.id)),
      ),
    remove: (projectId, id) =>
      withTenantTx(pool, orgId, async (tx) => {
        const rows = await tx
          .delete(projectPreferences)
          .where(and(eq(projectPreferences.id, id), eq(projectPreferences.projectId, projectId)))
          .returning({ id: projectPreferences.id });
        return rows.length > 0;
      }),
  };
}
