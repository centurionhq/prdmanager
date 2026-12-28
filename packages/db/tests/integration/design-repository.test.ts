/**
 * Design storage (SDD-141, WO-919): the repository's writes and versions, and the isolation of one
 * organization's designs from another's, as `prdm_app`.
 */
import { randomUUID } from 'node:crypto';
import { createTenantDb, withTenantTx, type OrgRepositories } from '@prdm/db';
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

async function fixture(): Promise<{ orgId: string; projectId: string; userId: string; repos: OrgRepositories; designId: string }> {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const design = await repos.designs.create({ projectId: project.id, title: 'Onboarding', kind: 'web_prototype', createdBy: user.id });
  return { orgId: org.id, projectId: project.id, userId: user.id, repos, designId: design.id };
}

describe('designs repository (WO-919)', () => {
  test('a new design has no document, no files and revision 0', async () => {
    const { repos, designId, projectId } = await fixture();

    expect(await repos.designs.findById(designId)).toMatchObject({ documentId: null, conversationId: null, revision: 0 });
    expect(await repos.designs.listFiles(designId)).toEqual([]);
    expect((await repos.designs.list({ projectId })).map((design) => design.id)).toEqual([designId]);
    expect(await repos.designs.list({ projectId, documentId: randomUUID() })).toEqual([]);
  });

  test('every write gets a version the file never had, and each revision keeps the files as they were', async () => {
    const { repos, designId, userId } = await fixture();
    const write = (content: string) =>
      repos.designs.withLockedDesign(designId, async (design) => {
        const file = await design.putFile({ path: 'index.html', content, createdBy: userId });
        await design.addRevision({ origin: 'agent', summary: content, createdBy: userId });
        return file;
      });

    expect(await write('uno')).toEqual({ path: 'index.html', version: 1, bytes: 3 });
    expect(await write('dós')).toEqual({ path: 'index.html', version: 2, bytes: 4 });
    await repos.designs.withLockedDesign(designId, async (design) => {
      expect(await design.deleteFile('index.html')).toBe(true);
      expect(await design.deleteFile('index.html')).toBe(false);
      await design.addRevision({ origin: 'manual', summary: 'borrado', createdBy: userId });
    });
    expect(await write('tres')).toMatchObject({ version: 3 });

    expect(await repos.designs.readFile(designId, 'index.html')).toMatchObject({ content: 'tres', version: 3 });
    expect(await repos.designs.readFileVersion(designId, 'index.html', 1)).toBe('uno');
    const revisions = await repos.designs.listRevisions(designId);
    expect(revisions.map((revision) => [revision.number, revision.files.map((file) => file.version)])).toEqual([
      [4, [3]],
      [3, []],
      [2, [2]],
      [1, [1]],
    ]);
    expect(await repos.designs.findById(designId)).toMatchObject({ revision: 4 });
  });

  test('two writers of the same design take turns', async () => {
    const { repos, designId, userId } = await fixture();
    const write = () => repos.designs.withLockedDesign(designId, (design) => design.putFile({ path: 'a.css', content: 'x', createdBy: userId }));

    const versions = (await Promise.all([write(), write(), write()])).map((file) => file!.version);

    expect(versions.sort()).toEqual([1, 2, 3]);
  });

  test('a failed write leaves nothing behind', async () => {
    const { repos, designId, userId } = await fixture();

    await expect(
      repos.designs.withLockedDesign(designId, async (design) => {
        await design.putFile({ path: 'a.css', content: 'x', createdBy: userId });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(await repos.designs.listFiles(designId)).toEqual([]);
  });

  test('the database refuses a file over 1 MB', async () => {
    const { repos, designId, userId } = await fixture();

    await expect(repos.designs.withLockedDesign(designId, (design) => design.putFile({ path: 'a.html', content: 'x'.repeat(1024 * 1024 + 1), createdBy: userId }))).rejects.toThrow();
  });

  test('another organization neither sees nor writes a design', async () => {
    const mine = await fixture();
    const theirs = await fixture();
    await mine.repos.designs.withLockedDesign(mine.designId, async (design) => {
      await design.putFile({ path: 'index.html', content: 'secreto', createdBy: mine.userId });
      await design.addRevision({ origin: 'agent', summary: 's', createdBy: mine.userId });
    });
    const other = theirs.repos.designs;

    expect(await other.findById(mine.designId)).toBeNull();
    expect(await other.list({ projectId: mine.projectId })).toEqual([]);
    expect(await other.listFiles(mine.designId)).toEqual([]);
    expect(await other.readFile(mine.designId, 'index.html')).toBeNull();
    expect(await other.readFileVersion(mine.designId, 'index.html', 1)).toBeNull();
    expect(await other.listRevisions(mine.designId)).toEqual([]);
    expect(await other.withLockedDesign(mine.designId, async () => 'entered')).toBeNull();
  });

  test('a design cannot point at another organization’s project', async () => {
    const mine = await fixture();
    const theirs = await fixture();

    await expect(mine.repos.designs.create({ projectId: theirs.projectId, title: 't', kind: 'deck', createdBy: mine.userId })).rejects.toThrow();
  });

  test.each(['design_file_versions', 'design_revisions'])('the application can never rewrite or delete %s', async (table) => {
    const { orgId } = await fixture();

    await expect(withTenantTx(pg.appPool, orgId, (tx) => tx.execute(sql.raw(`UPDATE ${table} SET org_id = org_id`)))).rejects.toThrow();
    await expect(withTenantTx(pg.appPool, orgId, (tx) => tx.execute(sql.raw(`DELETE FROM ${table}`)))).rejects.toThrow();
  });
});
