/**
 * WO-1036 (SDD-154 F5-15, PRD-046 R15.5): a project's own skills and templates are versioned, a change waits
 * for approval again, and the database itself keeps each organization's apart.
 */
import { createTenantDb, withTenantTx } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

describe('user content (WO-1036)', () => {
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
    const admin = await createUserFixture(pg);
    const content = createTenantDb(pg.appPool).forOrg(org.id).userContent;
    const save = (text = 'uno') => content.save({ projectId: project.id, createdBy: author.id, type: 'skill', name: 'Checklist', whenToUse: 'Antes de entregar', kinds: ['dashboard'], files: { 'SKILL.md': text } });
    return { org, project, author, admin, content, save };
  }

  test('is born pending, is approved with who approved it, and a change is a new pending version', async () => {
    const { project, admin, content, save } = await tenant();
    const first = await save();
    expect(first).toMatchObject({ status: 'pending', version: 1, reviewedBy: null });

    const approved = await content.review(project.id, first.id, { version: 1, status: 'approved', reviewedBy: admin.id });
    expect(approved).toMatchObject({ status: 'approved', reviewedBy: admin.id, reviewedAt: expect.any(Date) });

    const changed = await save('dos');
    expect(changed).toMatchObject({ id: first.id, status: 'pending', version: 2, reviewedBy: null, reviewedAt: null });
    // What was read as version 1 cannot approve version 2.
    expect(await content.review(project.id, first.id, { version: 1, status: 'approved', reviewedBy: admin.id })).toBeNull();
    expect(await content.review(project.id, first.id, { version: 2, status: 'rejected', reviewedBy: admin.id, reason: 'no' })).toMatchObject({ status: 'rejected', reason: 'no' });
    expect(await content.review(project.id, first.id, { version: 2, status: 'approved', reviewedBy: admin.id })).toBeNull();
    expect(await content.list(project.id)).toMatchObject([{ id: first.id, createdByName: expect.any(String), files: { 'SKILL.md': 'dos' } }]);
  });

  test('another organization can neither read, review nor write it, and nothing deletes it', async () => {
    const a = await tenant();
    const b = await tenant();
    const kept = await a.save();

    expect(await b.content.list(a.project.id)).toEqual([]);
    expect(await b.content.find(a.project.id, kept.id)).toBeNull();
    expect(await b.content.review(a.project.id, kept.id, { version: 1, status: 'approved', reviewedBy: b.admin.id })).toBeNull();
    await expect(b.content.save({ projectId: a.project.id, createdBy: b.author.id, type: 'skill', name: 'x', whenToUse: 'x', kinds: [], files: {} })).rejects.toThrow();
    expect((await pg.appPool.query(`SELECT * FROM user_content`)).rows).toEqual([]);
    await expect(withTenantTx(pg.appPool, a.org.id, (tx) => tx.execute(sql`DELETE FROM user_content`))).rejects.toMatchObject({
      cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }),
    });
  });
});
