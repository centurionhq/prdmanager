/**
 * Exported files (SDD-155; WO-1059). A file lives until it expires, then it is neither read nor counted, and
 * {@link purgeExpiredExports} deletes it. What an organization keeps at once is capped.
 */
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { PgDatabase } from './pool.js';
import { designExports } from './schema/export.js';
import { withTenantTx } from './tenant.js';

export type ExportFileRecord = typeof designExports.$inferSelect;
export type ExportFileMeta = Omit<ExportFileRecord, 'content'>;

export interface NewExportFile {
  designId: string;
  jobId: string;
  format: string;
  fileName: string;
  mediaType: string;
  content: Buffer;
  notes: string[];
  requestedBy: string;
  ttlSeconds: number;
  maxBytesPerOrg: number;
}

export interface ExportsRepository {
  /** `null` when the organization would keep more than its cap. Replaces the job's previous file. */
  save(input: NewExportFile): Promise<ExportFileMeta | null>;
  /** The files of these jobs that have not expired, without their content. */
  findByJobs(jobIds: readonly string[]): Promise<ExportFileMeta[]>;
  read(jobId: string): Promise<ExportFileRecord | null>;
}

const { content: _content, ...metaColumns } = {
  id: designExports.id,
  orgId: designExports.orgId,
  designId: designExports.designId,
  jobId: designExports.jobId,
  format: designExports.format,
  fileName: designExports.fileName,
  mediaType: designExports.mediaType,
  bytes: designExports.bytes,
  content: designExports.content,
  notes: designExports.notes,
  requestedBy: designExports.requestedBy,
  createdAt: designExports.createdAt,
  expiresAt: designExports.expiresAt,
};

const alive = () => gt(designExports.expiresAt, sql`now()`);

export async function purgeExpiredExports(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ gone: number }>('SELECT purge_expired_exports() AS gone');
  return rows[0]!.gone;
}

export function buildExportsRepository(pool: Pool, orgId: string): ExportsRepository {
  const inTenant = <T>(work: (tx: PgDatabase) => Promise<T>) => withTenantTx(pool, orgId, work);

  return {
    save: ({ ttlSeconds, maxBytesPerOrg, ...file }) =>
      inTenant(async (tx) => {
        // One save at a time per organization, so two cannot both fit in the room of one.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:exports:${orgId}`}))`);
        await tx.delete(designExports).where(lte(designExports.expiresAt, sql`now()`));
        await tx.delete(designExports).where(eq(designExports.jobId, file.jobId));
        const [kept] = await tx.select({ bytes: sql<string>`coalesce(sum(${designExports.bytes}), 0)` }).from(designExports);
        if (Number(kept!.bytes) + file.content.length > maxBytesPerOrg) return null;
        const [row] = await tx
          .insert(designExports)
          .values({ orgId, ...file, bytes: file.content.length, expiresAt: sql`now() + make_interval(secs => ${ttlSeconds})` })
          .returning(metaColumns);
        return row!;
      }),
    findByJobs: async (jobIds) =>
      jobIds.length === 0 ? [] : inTenant((tx) => tx.select(metaColumns).from(designExports).where(and(inArray(designExports.jobId, [...jobIds]), alive()))),
    read: (jobId) => inTenant(async (tx) => (await tx.select().from(designExports).where(and(eq(designExports.jobId, jobId), alive())))[0] ?? null),
  };
}
