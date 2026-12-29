/** A project's saved preferences (SDD-154, PRD-046 R15; WO-1048). Who may save or delete is the caller's check. */
import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { user } from './schema/auth.js';
import { PREFERENCE_MAX_LENGTH, projectPreferences } from './schema/preferences.js';
import { withTenantTx } from './tenant.js';

/** Every one of them enters the prompt, so a project keeps only so many. */
export const PREFERENCE_MAX_PER_PROJECT = 50;

export type ProjectPreferenceRecord = typeof projectPreferences.$inferSelect;

export interface PreferencesRepository {
  /** Trims the text; throws when it is empty or longer than {@link PREFERENCE_MAX_LENGTH}, or when the project
   * already has {@link PREFERENCE_MAX_PER_PROJECT}. */
  add(input: { projectId: string; text: string; createdBy: string }): Promise<ProjectPreferenceRecord>;
  /** Oldest first, with the name of who saved each. */
  list(projectId: string): Promise<(ProjectPreferenceRecord & { createdByName: string })[]>;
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
        // One save at a time per project, so two cannot both take the last place.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:preferences:${projectId}`}))`);
        const [existing] = await tx.select({ total: count() }).from(projectPreferences).where(eq(projectPreferences.projectId, projectId));
        if ((existing?.total ?? 0) >= PREFERENCE_MAX_PER_PROJECT) throw new Error(`a project keeps at most ${PREFERENCE_MAX_PER_PROJECT} preferences`);
        const [row] = await tx.insert(projectPreferences).values({ orgId, projectId, text: trimmed, createdBy }).returning();
        if (!row) throw new Error(`failed to save a preference of project ${projectId}`);
        return row;
      });
    },
    list: (projectId) =>
      withTenantTx(pool, orgId, async (tx) => {
        const rows = await tx
          .select({ preference: projectPreferences, createdByName: user.name })
          .from(projectPreferences)
          .innerJoin(user, eq(user.id, projectPreferences.createdBy))
          .where(eq(projectPreferences.projectId, projectId))
          .orderBy(asc(projectPreferences.createdAt), asc(projectPreferences.id));
        return rows.map(({ preference, createdByName }) => ({ ...preference, createdByName }));
      }),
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
