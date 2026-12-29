/**
 * A project's design systems (SDD-141 WO-939, SDD-153 WO-1001): which one it has chosen, and the ones it
 * owns, as an append-only list of versions. Every write says which version it expects.
 */
import { and, asc, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { PgDatabase } from './pool.js';
import { designSystems, designSystemVersions, projectDesignSystems } from './schema/design-system.js';
import { withTenantTx } from './tenant.js';

/** `@prdm/contracts` owns the shape of a document and of an origin; this package only reads what it lists by. */
export interface StoredDesignSystemDocument {
  name: string;
  category: string;
}

export interface DesignSystemRecord extends DesignSystemSummary {
  document: unknown;
  updatedAt: string;
}

export interface DesignSystemSummary {
  id: string;
  name: string;
  category: string;
  version: number;
  status: 'draft' | 'approved';
  approvedVersion: number | null;
  origin: unknown;
}

export interface DesignSystemVersionInfo {
  version: number;
  createdBy: string;
  createdAt: Date;
  approvedBy: string | null;
  approvedAt: Date | null;
}

export interface CreateDesignSystemInput {
  document: StoredDesignSystemDocument;
  origin: unknown;
  createdBy: string;
}

/** The system moved on since the version the caller read. */
export class DesignSystemConflictError extends Error {
  constructor(public readonly currentVersion: number) {
    super('the design system changed since it was read');
    this.name = 'DesignSystemConflictError';
  }
}

export interface DesignSystemsRepository {
  /** `null` while the project has not chosen one. */
  activeId(projectId: string): Promise<string | null>;
  setActive(projectId: string, systemId: string, updatedBy: string): Promise<void>;
  create(projectId: string, input: CreateDesignSystemInput): Promise<DesignSystemRecord>;
  list(projectId: string): Promise<DesignSystemSummary[]>;
  /** The head version; `null` if the project has no such system. */
  find(projectId: string, id: string): Promise<DesignSystemRecord | null>;
  versions(projectId: string, id: string): Promise<DesignSystemVersionInfo[]>;
  document(projectId: string, id: string, version: number): Promise<unknown>;
  /** Writes the next version, as a draft. `null` if there is no such system. */
  save(projectId: string, id: string, expectedVersion: number, document: StoredDesignSystemDocument, createdBy: string): Promise<DesignSystemRecord | null>;
  /** Records who first approved the head, which must still be `version`. `null` if there is no such system. */
  approve(projectId: string, id: string, version: number, userId: string): Promise<DesignSystemRecord | null>;
}

type SystemRow = typeof designSystems.$inferSelect;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const owned = (projectId: string, id: string) => and(eq(designSystems.id, id), eq(designSystems.projectId, projectId));

async function approvedVersion(tx: PgDatabase, id: string): Promise<number | null> {
  const [row] = await tx
    .select({ version: designSystemVersions.version })
    .from(designSystemVersions)
    .where(and(eq(designSystemVersions.systemId, id), isNotNull(designSystemVersions.approvedBy)))
    .orderBy(desc(designSystemVersions.version))
    .limit(1);
  return row?.version ?? null;
}

async function summary(tx: PgDatabase, row: SystemRow): Promise<DesignSystemSummary> {
  const approved = await approvedVersion(tx, row.id);
  return { id: row.id, name: row.name, category: row.category, version: row.version, status: approved === row.version ? 'approved' : 'draft', approvedVersion: approved, origin: row.origin };
}

async function documentAt(tx: PgDatabase, id: string, version: number): Promise<unknown> {
  const [row] = await tx.select({ document: designSystemVersions.document }).from(designSystemVersions).where(and(eq(designSystemVersions.systemId, id), eq(designSystemVersions.version, version)));
  return row?.document ?? null;
}

async function record(tx: PgDatabase, projectId: string, id: string): Promise<DesignSystemRecord | null> {
  if (!UUID.test(id)) return null;
  const [row] = await tx.select().from(designSystems).where(owned(projectId, id));
  if (!row) return null;
  return { ...(await summary(tx, row)), document: await documentAt(tx, row.id, row.version), updatedAt: row.updatedAt.toISOString() };
}

/** Locks the system and checks the version the caller read is still its head. */
async function lockAt(tx: PgDatabase, projectId: string, id: string, expected: number): Promise<SystemRow | null> {
  if (!UUID.test(id)) return null;
  const [row] = await tx.select().from(designSystems).where(owned(projectId, id)).for('update');
  if (!row) return null;
  if (row.version !== expected) throw new DesignSystemConflictError(row.version);
  return row;
}

export function buildDesignSystemsRepository(pool: Pool, orgId: string): DesignSystemsRepository {
  const tx = <T>(fn: (db: PgDatabase) => Promise<T>) => withTenantTx(pool, orgId, fn);
  return {
    activeId: (projectId) =>
      tx(async (db) => {
        const [row] = await db.select({ systemId: projectDesignSystems.systemId }).from(projectDesignSystems).where(eq(projectDesignSystems.projectId, projectId));
        return row?.systemId ?? null;
      }),
    setActive: (projectId, systemId, updatedBy) =>
      tx(async (db) => {
        await db
          .insert(projectDesignSystems)
          .values({ projectId, orgId, systemId, updatedBy })
          .onConflictDoUpdate({ target: projectDesignSystems.projectId, set: { systemId, updatedBy, updatedAt: new Date() } });
      }),
    create: (projectId, { document, origin, createdBy }) =>
      tx(async (db) => {
        const [row] = await db.insert(designSystems).values({ orgId, projectId, name: document.name, category: document.category, origin, version: 1, createdBy }).returning();
        await db.insert(designSystemVersions).values({ systemId: row!.id, version: 1, orgId, projectId, document, createdBy });
        return (await record(db, projectId, row!.id))!;
      }),
    list: (projectId) =>
      tx(async (db) => {
        const rows = await db.select().from(designSystems).where(eq(designSystems.projectId, projectId)).orderBy(asc(designSystems.name), asc(designSystems.id));
        const summaries: DesignSystemSummary[] = [];
        for (const row of rows) summaries.push(await summary(db, row));
        return summaries;
      }),
    find: (projectId, id) => tx((db) => record(db, projectId, id)),
    versions: (projectId, id) =>
      tx(async (db) => {
        if (!UUID.test(id)) return [];
        const v = designSystemVersions;
        return db
          .select({ version: v.version, createdBy: v.createdBy, createdAt: v.createdAt, approvedBy: v.approvedBy, approvedAt: v.approvedAt })
          .from(v)
          .where(and(eq(v.systemId, id), eq(v.projectId, projectId)))
          .orderBy(desc(v.version));
      }),
    document: (projectId, id, version) => tx(async (db) => ((await record(db, projectId, id)) ? documentAt(db, id, version) : null)),
    save: (projectId, id, expectedVersion, document, createdBy) =>
      tx(async (db) => {
        if (!(await lockAt(db, projectId, id, expectedVersion))) return null;
        const version = expectedVersion + 1;
        await db.insert(designSystemVersions).values({ systemId: id, version, orgId, projectId, document, createdBy });
        await db.update(designSystems).set({ name: document.name, category: document.category, version, updatedAt: new Date() }).where(owned(projectId, id));
        return record(db, projectId, id);
      }),
    approve: (projectId, id, version, userId) =>
      tx(async (db) => {
        if (!(await lockAt(db, projectId, id, version))) return null;
        await db
          .update(designSystemVersions)
          .set({ approvedBy: userId, approvedAt: new Date() })
          // Whoever approved it first stays recorded: approving it again changes nothing.
          .where(and(eq(designSystemVersions.systemId, id), eq(designSystemVersions.version, version), isNull(designSystemVersions.approvedBy)));
        return record(db, projectId, id);
      }),
  };
}
