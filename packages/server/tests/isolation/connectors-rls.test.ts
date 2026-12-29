/**
 * WO-1101 (SDD-156): a connector's credential is kept encrypted, is never part of what is read back, and the
 * database keeps each organization's connectors apart.
 */
import { createTenantDb, withTenantTx } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createSecretBox } from '../../src/connectors/secrets.js';

const KEY = 'ab'.repeat(32);

describe('secret box', () => {
  const box = createSecretBox(KEY)!;

  test('opens only with the same key and binding', () => {
    const sealed = box.seal('token-123', 'p:c');

    expect(sealed).not.toContain('token');
    expect(box.open(sealed, 'p:c')).toBe('token-123');
    expect(box.seal('token-123', 'p:c')).not.toBe(sealed);
    expect(() => box.open(sealed, 'p:other')).toThrow();
    expect(() => createSecretBox('cd'.repeat(32))!.open(sealed, 'p:c')).toThrow();
    expect(() => box.open('v1.x', 'p:c')).toThrow();
  });

  test('there is none without a key', () => {
    expect(createSecretBox(undefined)).toBeUndefined();
    expect(() => createSecretBox('abcd')).toThrow();
  });
});

describe('connectors (WO-1101)', () => {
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

  async function tenant() {
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const author = await createUserFixture(pg);
    const connectors = createTenantDb(pg.appPool).forOrg(org.id).connectors;
    const create = (key = 'tickets', max = 20) =>
      connectors.create({ projectId: project.id, key, createdBy: author.id, max, name: 'Tickets', url: 'https://api.test/t', minIntervalSeconds: 300, secret: (id) => `sealed-for-${id}` });
    return { org, project, connectors, create };
  }

  test('what is read says whether there is a credential and never carries it', async () => {
    const { project, connectors, create } = await tenant();

    const made = (await create())!;

    expect(made.hasCredential).toBe(true);
    expect(JSON.stringify([made, await connectors.list(project.id), await connectors.find(project.id, made.id)])).not.toContain('sealed-for');
    expect(await connectors.readSecret(project.id, made.id)).toBe(`sealed-for-${made.id}`);
    expect(await create()).toBeNull();
    expect(await create('otra', 1)).toBeNull();
  });

  test('an interval has one turn, a change forgets the cache and keeps the credential', async () => {
    const { project, connectors, create } = await tenant();
    const { id } = (await create())!;
    const at = new Date('2026-01-01T10:00:00Z');

    expect(await connectors.claimRefresh(project.id, id, at)).toMatchObject({ url: expect.any(String) });
    expect(await connectors.claimRefresh(project.id, id, new Date(at.getTime() + 299_000))).toBeNull();
    expect(await connectors.claimRefresh(project.id, id, new Date(at.getTime() + 300_000))).not.toBeNull();
    const claim = (await connectors.claimRefresh(project.id, id, new Date(at.getTime() + 900_000)))!;
    await connectors.recordSuccess(project.id, id, claim, { total: 4 }, at);
    await connectors.recordFailure(project.id, id, claim, new Date(at.getTime() + 1000));
    expect(await connectors.find(project.id, id)).toMatchObject({ cachedData: { total: 4 }, lastSuccessAt: at, lastFailureAt: new Date(at.getTime() + 1000) });

    const changed = await connectors.update(project.id, id, { name: 'T', url: 'https://api.test/2', minIntervalSeconds: 600 });

    expect(changed).toMatchObject({ url: 'https://api.test/2', hasCredential: true, cachedData: null, lastSuccessAt: null, attemptedAt: null });
  });

  test('another organization can neither read nor write it, and nothing deletes it', async () => {
    const a = await tenant();
    const b = await tenant();
    const { id } = (await a.create())!;

    expect(await b.connectors.list(a.project.id)).toEqual([]);
    expect(await b.connectors.readSecret(a.project.id, id)).toBeNull();
    expect(await b.connectors.update(a.project.id, id, { name: 'x', url: 'https://x.test/', minIntervalSeconds: 60 })).toBeNull();
    expect(await b.connectors.claimRefresh(a.project.id, id, new Date())).toBeNull();
    expect((await pg.appPool.query(`SELECT * FROM project_connectors`)).rows).toEqual([]);
    await expect(withTenantTx(pg.appPool, a.org.id, (tx) => tx.execute(sql`DELETE FROM project_connectors`))).rejects.toMatchObject({
      cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }),
    });
  });
});
