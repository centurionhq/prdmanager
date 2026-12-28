/** WO-1162 — several files of a design change in one transaction and one revision. */
import { createTenantDb } from '@prdm/db';
import { DESIGN_LIMITS } from '@prdm/contracts';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore, type DesignAuthor } from '../../src/design/store.js';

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

const PATHS = ['a.css', 'b.css', 'c.txt'];

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const { id: designId } = await designs.create({ projectId: project.id, title: 't', kind: 'web_prototype', createdBy: user.id });
  const author: DesignAuthor = { createdBy: user.id, origin: 'agent', summary: 'el acento' };
  const store = createDesignStore(pg.appPool, org.id);
  for (const path of PATHS) await store.writeFile(designId, { path, content: `v1 ${path}`, expectedVersion: null }, author);
  const contents = () => Promise.all(PATHS.map(async (path) => (await designs.readFile(designId, path))!.content));
  return { store, designs, designId, author, contents };
}

const changed = (paths: string[] = PATHS) => paths.map((path) => ({ path, content: `v2 ${path}` }));

describe('editing several files at once (WO-1162)', () => {
  test('stops at what every version of a design may add up to (SDD-159 M1)', async () => {
    const { store, designId, author, contents } = await fixture();
    await pg.ownerPool.query('UPDATE design_file_versions SET bytes = $1 WHERE design_id = $2 AND path = $3', [DESIGN_LIMITS.maxVersionBytes - 3, designId, 'a.css']);

    await expect(store.editFiles(designId, { expectedRevision: 3, files: changed() }, author)).rejects.toMatchObject({ code: 'design_too_large' });
    expect(await contents()).toEqual(PATHS.map((path) => `v1 ${path}`));
  });

  test('makes one revision, which one undo takes back whole', async () => {
    const { store, designs, designId, author, contents } = await fixture();

    const result = await store.editFiles(designId, { expectedRevision: 3, files: changed() }, author);

    expect(result).toMatchObject({ revision: 4, files: PATHS.map((path) => ({ path, version: 2 })) });
    expect((await designs.listRevisions(designId))[0]).toMatchObject({ number: 4, origin: 'agent', summary: 'el acento' });
    expect(await contents()).toEqual(changed().map((file) => file.content));

    await store.undo(designId, { createdBy: author.createdBy, expectedRevision: 4 });
    expect(await contents()).toEqual(PATHS.map((path) => `v1 ${path}`));
  });

  test('writes nothing against a revision that is no longer the current one', async () => {
    const { store, designs, designId, author, contents } = await fixture();

    await expect(store.editFiles(designId, { expectedRevision: 2, files: changed() }, author)).rejects.toMatchObject({ code: 'version_conflict' });

    expect(await contents()).toEqual(PATHS.map((path) => `v1 ${path}`));
    expect(await designs.findById(designId)).toMatchObject({ revision: 3 });
  });

  test.each([
    ['a file that does not exist', { path: 'new.css', content: 'x' }, 'file_not_found'],
    ['a path outside the design', { path: '../x.css', content: 'x' }, 'invalid_path'],
    ['content with a NUL', { path: 'c.txt', content: 'a\0' }, 'invalid_content'],
    ['a file over the limit', { path: 'c.txt', content: 'x'.repeat(DESIGN_LIMITS.maxFileBytes + 1) }, 'file_too_large'],
  ])('is all or nothing: %s', async (_name, bad, code) => {
    const { store, designs, designId, author, contents } = await fixture();

    await expect(store.editFiles(designId, { expectedRevision: 3, files: [...changed(['a.css', 'b.css']), bad] }, author)).rejects.toMatchObject({ code });

    expect(await contents()).toEqual(PATHS.map((path) => `v1 ${path}`));
    expect(await designs.findById(designId)).toMatchObject({ revision: 3 });
  });

  test('holds the total size of the design over the whole change', async () => {
    const { store, designId, author } = await fixture();
    const big = 'x'.repeat(DESIGN_LIMITS.maxFileBytes);
    const more = Array.from({ length: 4 }, (_, index) => `d${index}.txt`);
    for (const path of more) await store.writeFile(designId, { path, content: big, expectedVersion: null }, author);

    await expect(store.editFiles(designId, { expectedRevision: 7, files: [{ path: 'a.css', content: big }, { path: 'b.css', content: big }] }, author)).rejects.toMatchObject({
      code: 'design_too_large',
    });
  });

  test('refuses no files or the same one twice', async () => {
    const { store, designId, author } = await fixture();
    for (const files of [[], changed(['a.css', 'a.css'])]) {
      await expect(store.editFiles(designId, { expectedRevision: 3, files }, author)).rejects.toMatchObject({ code: 'invalid_content' });
    }
  });

  test('cannot reach the design of another organization', async () => {
    const { designId, author } = await fixture();
    const other = await createOrganizationFixture(pg);

    await expect(createDesignStore(pg.appPool, other.id).editFiles(designId, { expectedRevision: 3, files: changed() }, author)).rejects.toMatchObject({ code: 'not_found' });
  });
});
