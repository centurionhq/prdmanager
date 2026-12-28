/**
 * WO-1048 (SDD-154, PRD-046 R15): a project's preferences are bounded text with an author and a date, can be
 * deleted, and are kept apart by the database itself.
 */
import { createTenantDb, PREFERENCE_MAX_LENGTH, PREFERENCE_MAX_PER_PROJECT, withTenantTx } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

describe('project preferences (WO-1048)', () => {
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
    const user = await createUserFixture(pg);
    const preferences = createTenantDb(pg.appPool).forOrg(org.id).preferences;
    return { org, project, user, preferences };
  }

  test('a preference is kept with its author and date, oldest first, until it is deleted', async () => {
    const { org, project, user, preferences } = await tenant();

    const first = await preferences.add({ projectId: project.id, text: '  Escribí en voseo.  ', createdBy: user.id });
    const second = await preferences.add({ projectId: project.id, text: 'Sin emojis.', createdBy: user.id });

    expect(first).toMatchObject({ orgId: org.id, projectId: project.id, text: 'Escribí en voseo.', createdBy: user.id });
    expect(first.createdAt).toBeInstanceOf(Date);
    expect((await preferences.list(project.id)).map((preference) => preference.id)).toEqual([first.id, second.id]);

    expect(await preferences.remove(project.id, first.id)).toBe(true);
    expect(await preferences.remove(project.id, first.id)).toBe(false);
    expect((await preferences.list(project.id)).map((preference) => preference.id)).toEqual([second.id]);
    expect((await pg.ownerPool.query(`SELECT count(*)::int AS n FROM project_preferences`)).rows[0].n).toBe(1);
  });

  test('the text is bounded, by the repository and by the database', async () => {
    const { org, project, user, preferences } = await tenant();
    const add = (text: string) => preferences.add({ projectId: project.id, text, createdBy: user.id });

    expect((await add('á'.repeat(PREFERENCE_MAX_LENGTH))).text).toHaveLength(PREFERENCE_MAX_LENGTH);
    await expect(add('a'.repeat(PREFERENCE_MAX_LENGTH + 1))).rejects.toThrow(/between 1 and/);
    await expect(add('   ')).rejects.toThrow(/between 1 and/);
    for (const text of ['', 'a'.repeat(PREFERENCE_MAX_LENGTH + 1)]) {
      await expect(
        pg.ownerPool.query(`INSERT INTO project_preferences (org_id, project_id, text, created_by) VALUES ($1, $2, $3, $4)`, [org.id, project.id, text, user.id]),
      ).rejects.toThrow(/project_preferences_text_length/);
    }
  });

  test('a project keeps a bounded number of them', async () => {
    const { project, user, preferences } = await tenant();
    const add = () => preferences.add({ projectId: project.id, text: 'Una.', createdBy: user.id });
    for (let index = 0; index < PREFERENCE_MAX_PER_PROJECT - 1; index += 1) await add();

    const results = await Promise.allSettled([add(), add(), add()]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await preferences.list(project.id)).toHaveLength(PREFERENCE_MAX_PER_PROJECT);
  });

  test('another organization can neither read, delete nor write them', async () => {
    const a = await tenant();
    const b = await tenant();
    const kept = await a.preferences.add({ projectId: a.project.id, text: 'Sólo de A.', createdBy: a.user.id });

    expect(await b.preferences.list(a.project.id)).toEqual([]);
    expect(await b.preferences.remove(a.project.id, kept.id)).toBe(false);
    // Its own organization on someone else's project: the composite key refuses it.
    await expect(b.preferences.add({ projectId: a.project.id, text: 'intruso', createdBy: b.user.id })).rejects.toThrow();
    // Someone else's organization on the row itself: the policy refuses it.
    await expect(
      withTenantTx(pg.appPool, b.org.id, (tx) => tx.execute(sql`INSERT INTO project_preferences (org_id, project_id, text, created_by) VALUES (${a.org.id}, ${a.project.id}, 'x', ${b.user.id})`)),
    ).rejects.toThrow();
    expect(await a.preferences.list(a.project.id)).toHaveLength(1);
  });

  test('a preference of another project of the same organization is not removed from this one', async () => {
    const { org, project, user, preferences } = await tenant();
    const other = await createProjectFixture(pg, { orgId: org.id });
    const kept = await preferences.add({ projectId: other.id, text: 'De otro proyecto.', createdBy: user.id });

    expect(await preferences.remove(project.id, kept.id)).toBe(false);
    expect(await preferences.list(project.id)).toEqual([]);
  });

  test('without a tenant nothing is visible, and the server cannot rewrite a preference', async () => {
    const { org, project, user, preferences } = await tenant();
    await preferences.add({ projectId: project.id, text: 'Fija.', createdBy: user.id });

    expect((await pg.appPool.query(`SELECT * FROM project_preferences`)).rows).toEqual([]);
    await expect(withTenantTx(pg.appPool, org.id, (tx) => tx.execute(sql`UPDATE project_preferences SET text = 'otra'`))).rejects.toMatchObject({
      cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }),
    });
  });
});
