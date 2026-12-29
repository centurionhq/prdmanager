/**
 * A project's connectors (SDD-156, WO-1101). Who may write one is the caller's check. The secret is only
 * ever read through `readSecret`, by what sends the request: no record carries it.
 */
import { and, asc, count, eq, getTableColumns, isNull, lte, or, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { projectConnectors } from './schema/connector.js';
import { withTenantTx } from './tenant.js';

const { secret: secretColumn, ...columns } = getTableColumns(projectConnectors);
const read = { ...columns, hasCredential: sql<boolean>`${secretColumn} IS NOT NULL` };

export type ConnectorRecord = Omit<typeof projectConnectors.$inferSelect, 'secret'> & { hasCredential: boolean };

export interface ConnectorInput {
  name: string;
  url: string;
  minIntervalSeconds: number;
}

/** What a turn to ask a source was taken for: its address and sealed credential as they were then. */
export interface ConnectorClaim {
  url: string;
  secret: string | null;
}

export interface ConnectorRepository {
  /** `null` when the key is taken or the project already has `max`. `secret` is made from the new id. */
  create(input: ConnectorInput & { projectId: string; key: string; createdBy: string; max: number; secret?: (id: string) => string }): Promise<ConnectorRecord | null>;
  /** Forgets what was cached. Without `secret` the credential is kept; then `keepingCredentialOf` is the address
   * that was decided on, and nothing changes if there is another by now. */
  update(projectId: string, id: string, input: ConnectorInput & { secret?: string; keepingCredentialOf?: string }): Promise<ConnectorRecord | null>;
  list(projectId: string): Promise<ConnectorRecord[]>;
  find(projectId: string, id: string): Promise<ConnectorRecord | null>;
  readSecret(projectId: string, id: string): Promise<string | null>;
  /** Takes the turn to ask the source, if its interval has passed. One statement: nothing is held while it is asked. */
  claimRefresh(projectId: string, id: string, now: Date): Promise<ConnectorClaim | null>;
  /** Kept only if the address and credential are still those of the claim. */
  recordSuccess(projectId: string, id: string, claim: ConnectorClaim, data: unknown, at: Date): Promise<void>;
  recordFailure(projectId: string, id: string, claim: ConnectorClaim, at: Date): Promise<void>;
}

export function buildConnectorRepository(pool: Pool, orgId: string): ConnectorRepository {
  const one = (projectId: string, id: string) => and(eq(projectConnectors.id, id), eq(projectConnectors.projectId, projectId));
  const asClaimed = (projectId: string, id: string, { url, secret }: ConnectorClaim) =>
    and(one(projectId, id), eq(projectConnectors.url, url), secret === null ? isNull(secretColumn) : eq(secretColumn, secret));
  const tx = <T>(run: Parameters<typeof withTenantTx<T>>[2]) => withTenantTx(pool, orgId, run);
  return {
    create: ({ projectId, key, createdBy, max, secret, name, url, minIntervalSeconds }) =>
      tx(async (db) => {
        // One at a time per project, so two cannot both take the last place.
        await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:connectors:${projectId}`}))`);
        const [existing] = await db.select({ total: count() }).from(projectConnectors).where(eq(projectConnectors.projectId, projectId));
        if ((existing?.total ?? 0) >= max) return null;
        const [row] = await db.insert(projectConnectors).values({ orgId, projectId, key, createdBy, name, url, minIntervalSeconds }).onConflictDoNothing().returning({ id: projectConnectors.id });
        if (!row) return null;
        if (secret) await db.update(projectConnectors).set({ secret: secret(row.id) }).where(eq(projectConnectors.id, row.id));
        const [saved] = await db.select(read).from(projectConnectors).where(eq(projectConnectors.id, row.id));
        return saved ?? null;
      }),
    update: (projectId, id, { secret, keepingCredentialOf, name, url, minIntervalSeconds }) =>
      tx(async (db) => {
        const rows = await db
          .update(projectConnectors)
          .set({ name, url, minIntervalSeconds, ...(secret === undefined ? {} : { secret }), updatedAt: new Date(), attemptedAt: null, lastSuccessAt: null, lastFailureAt: null, cachedData: null })
          .where(and(one(projectId, id), keepingCredentialOf === undefined ? undefined : eq(projectConnectors.url, keepingCredentialOf)))
          .returning({ id: projectConnectors.id });
        if (rows.length === 0) return null;
        const [saved] = await db.select(read).from(projectConnectors).where(one(projectId, id));
        return saved ?? null;
      }),
    list: (projectId) => tx((db) => db.select(read).from(projectConnectors).where(eq(projectConnectors.projectId, projectId)).orderBy(asc(projectConnectors.name), asc(projectConnectors.id))),
    find: (projectId, id) => tx(async (db) => (await db.select(read).from(projectConnectors).where(one(projectId, id)))[0] ?? null),
    readSecret: (projectId, id) => tx(async (db) => (await db.select({ secret: secretColumn }).from(projectConnectors).where(one(projectId, id)))[0]?.secret ?? null),
    claimRefresh: (projectId, id, now) =>
      tx(async (db) => {
        const rows = await db
          .update(projectConnectors)
          .set({ attemptedAt: now })
          .where(and(one(projectId, id), or(isNull(projectConnectors.attemptedAt), lte(projectConnectors.attemptedAt, sql`${now.toISOString()}::timestamptz - make_interval(secs => ${projectConnectors.minIntervalSeconds})`))))
          .returning({ url: projectConnectors.url, secret: secretColumn });
        return rows[0] ?? null;
      }),
    recordSuccess: (projectId, id, claim, data, at) =>
      tx(async (db) => {
        await db.update(projectConnectors).set({ cachedData: data, lastSuccessAt: at, lastFailureAt: null }).where(asClaimed(projectId, id, claim));
      }),
    recordFailure: (projectId, id, claim, at) =>
      tx(async (db) => {
        await db.update(projectConnectors).set({ lastFailureAt: at }).where(asClaimed(projectId, id, claim));
      }),
  };
}
