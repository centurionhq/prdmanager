/** Exported files (SDD-155, WO-1059): expiry, the per-organization cap, the purge and isolation, as `prdm_app`. */
import { createTenantDb, purgeExpiredExports, withTenantTx, type NewExportFile } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});
afterEach(async () => {
  await truncateAll(pg.ownerPool);
});
afterAll(async () => {
  await pg.close();
});

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const design = await repos.designs.create({ projectId: project.id, title: 't', kind: 'landing', createdBy: user.id });
  const job = async () => (await repos.jobs.createWithinLimit({ designId: design.id, request: {}, requestedBy: user.id }, { since: new Date(0), max: 1000 }))!;
  const file = async (over: Partial<NewExportFile> = {}): Promise<NewExportFile> => ({
    designId: design.id,
    jobId: (await job()).id,
    format: 'html',
    fileName: 'alta.html',
    mediaType: 'text/html',
    content: Buffer.from('<p>x</p>'),
    notes: ['nota'],
    requestedBy: user.id,
    ttlSeconds: 3600,
    maxBytesPerOrg: 1000,
    ...over,
  });
  return { orgId: org.id, exports: repos.exports, file };
}

const expire = () => pg.ownerPool.query(`UPDATE design_exports SET expires_at = now() - interval '1 second'`);
const count = async () => (await pg.ownerPool.query<{ n: number }>('SELECT count(*)::int AS n FROM design_exports')).rows[0]!.n;

describe('exported files (WO-1059)', () => {
  test('a saved file is read back with its content, and its metadata without it', async () => {
    const { exports, file } = await fixture();
    const input = await file();

    const saved = (await exports.save(input))!;

    expect(saved).toMatchObject({ jobId: input.jobId, fileName: 'alta.html', bytes: 8, notes: ['nota'] });
    expect(saved).not.toHaveProperty('content');
    expect((await exports.read(input.jobId))!.content.toString()).toBe('<p>x</p>');
    expect(await exports.findByJobs([input.jobId])).toEqual([saved]);
  });

  test('saving the same job again replaces its file', async () => {
    const { exports, file } = await fixture();
    const input = await file();
    await exports.save(input);

    await exports.save({ ...input, content: Buffer.from('dos') });

    expect(await count()).toBe(1);
    expect((await exports.read(input.jobId))!.content.toString()).toBe('dos');
  });

  test('an expired file cannot be read and is deleted by the purge', async () => {
    const { exports, file } = await fixture();
    const input = await file();
    await exports.save(input);
    await expire();

    expect(await exports.read(input.jobId)).toBeNull();
    expect(await exports.findByJobs([input.jobId])).toEqual([]);
    expect(await purgeExpiredExports(pg.appPool)).toBe(1);
    expect(await count()).toBe(0);
  });

  test('the organization keeps no more than its cap, and expired files do not count', async () => {
    const { exports, file } = await fixture();
    const first = await file({ content: Buffer.alloc(600) });
    expect(await exports.save(first)).not.toBeNull();

    expect(await exports.save(await file({ content: Buffer.alloc(600) }))).toBeNull();
    await expire();
    expect(await exports.save(await file({ content: Buffer.alloc(600) }))).not.toBeNull();
    expect(await count()).toBe(1);
  });

  test('two saves at once cannot pass the cap together', async () => {
    const { exports, file } = await fixture();
    const inputs = [await file({ content: Buffer.alloc(600) }), await file({ content: Buffer.alloc(600) })];

    const saved = await Promise.all(inputs.map((input) => exports.save(input)));

    expect(saved.filter(Boolean)).toHaveLength(1);
  });

  test('another organization neither sees nor deletes it', async () => {
    const one = await fixture();
    const two = await fixture();
    const input = await one.file();
    await one.exports.save(input);

    expect(await two.exports.read(input.jobId)).toBeNull();
    const seen = await withTenantTx(pg.appPool, two.orgId, (tx) => tx.execute(sql`SELECT * FROM design_exports`));
    expect(seen.rows).toEqual([]);
    const deleted = await withTenantTx(pg.appPool, two.orgId, (tx) => tx.execute(sql`DELETE FROM design_exports`));
    expect(deleted.rowCount).toBe(0);
    expect((await pg.appPool.query('SELECT * FROM design_exports')).rows).toEqual([]);
  });

  test('a file cannot be attached to another organization’s design', async () => {
    const one = await fixture();
    const two = await fixture();
    const input = await one.file();

    await expect(two.exports.save(input)).rejects.toThrow();
  });
});
