/**
 * A project's own skills and templates (SDD-154, PRD-046 R15.5; WO-1036). Who may add, change or review is
 * the caller's check.
 */
import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { user } from './schema/auth.js';
import { userContent } from './schema/user-content.js';
import { withTenantTx } from './tenant.js';

export const USER_CONTENT_MAX_PER_PROJECT = 100;

export type UserContentRecord = typeof userContent.$inferSelect;

export interface UserContentText {
  type: 'skill' | 'template';
  name: string;
  whenToUse: string;
  kinds: string[];
  files: Record<string, string>;
}

export interface UserContentRepository {
  /**
   * Adds it as pending; one of the same type and name of this project is replaced by a new version, which is
   * pending again. Throws when the project already holds {@link USER_CONTENT_MAX_PER_PROJECT} others.
   */
  save(input: UserContentText & { projectId: string; createdBy: string }): Promise<UserContentRecord>;
  /** By name, with the name of who wrote the version there is. */
  list(projectId: string): Promise<(UserContentRecord & { createdByName: string })[]>;
  find(projectId: string, id: string): Promise<(UserContentRecord & { createdByName: string }) | null>;
  /** Only the version that was read and while it is pending; `null` otherwise. */
  review(projectId: string, id: string, review: { version: number; status: 'approved' | 'rejected'; reviewedBy: string; reason?: string | null }): Promise<UserContentRecord | null>;
}

export function buildUserContentRepository(pool: Pool, orgId: string): UserContentRepository {
  const withName = async (projectId: string, id?: string) =>
    withTenantTx(pool, orgId, async (tx) => {
      const rows = await tx
        .select({ content: userContent, createdByName: user.name })
        .from(userContent)
        .innerJoin(user, eq(user.id, userContent.createdBy))
        .where(and(eq(userContent.projectId, projectId), id ? eq(userContent.id, id) : undefined))
        .orderBy(asc(userContent.name), asc(userContent.id));
      return rows.map(({ content, createdByName }) => ({ ...content, createdByName }));
    });

  return {
    save: ({ projectId, createdBy, type, name, whenToUse, kinds, files }) =>
      withTenantTx(pool, orgId, async (tx) => {
        // One save at a time per project, so two cannot both take the last place.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:user-content:${projectId}`}))`);
        const same = and(eq(userContent.projectId, projectId), eq(userContent.type, type), eq(userContent.name, name));
        const values = { whenToUse, kinds, files, createdBy, status: 'pending' as const, reviewedBy: null, reviewedAt: null, reason: null, updatedAt: new Date() };
        const [changed] = await tx
          .update(userContent)
          .set({ ...values, version: sql`${userContent.version} + 1` })
          .where(same)
          .returning();
        if (changed) return changed;
        const [existing] = await tx.select({ total: count() }).from(userContent).where(eq(userContent.projectId, projectId));
        if ((existing?.total ?? 0) >= USER_CONTENT_MAX_PER_PROJECT) throw new Error(`a project keeps at most ${USER_CONTENT_MAX_PER_PROJECT} skills and templates of its own`);
        const [row] = await tx.insert(userContent).values({ orgId, projectId, type, name, ...values }).returning();
        if (!row) throw new Error(`failed to save content of project ${projectId}`);
        return row;
      }),
    list: (projectId) => withName(projectId),
    find: async (projectId, id) => (await withName(projectId, id))[0] ?? null,
    review: (projectId, id, { version, status, reviewedBy, reason = null }) =>
      withTenantTx(pool, orgId, async (tx) => {
        const [row] = await tx
          .update(userContent)
          .set({ status, reviewedBy, reviewedAt: new Date(), reason })
          .where(and(eq(userContent.id, id), eq(userContent.projectId, projectId), eq(userContent.version, version), eq(userContent.status, 'pending')))
          .returning();
        return row ?? null;
      }),
  };
}
