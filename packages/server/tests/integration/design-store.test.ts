/** The design store (SDD-141, WO-920): paths, limits, expected versions and revisions. */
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

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const design = await designs.create({ projectId: project.id, title: 't', kind: 'web_prototype', createdBy: user.id });
  const author: DesignAuthor = { createdBy: user.id, origin: 'agent', summary: 'pedido' };
  return { store: createDesignStore(pg.appPool, org.id), designs, designId: design.id, author, orgId: org.id };
}

describe('design store (WO-920)', () => {
  test('creates, appends, patches and deletes, each making a revision with its author', async () => {
    const { store, designs, designId, author } = await fixture();

    expect(await store.writeFile(designId, { path: 'notes.txt', content: '<p>uno</p>', expectedVersion: null }, author)).toMatchObject({ file: { version: 1 }, revision: 1 });
    await store.appendFile(designId, { path: 'notes.txt', content: '<p>dos</p>' }, author);
    await store.patchFile(designId, { path: 'notes.txt', expectedText: 'dos', replacement: 'tres', expectedVersion: 2 }, author);
    expect((await designs.readFile(designId, 'notes.txt'))!.content).toBe('<p>uno</p><p>tres</p>');
    expect(await store.deleteFile(designId, { path: 'notes.txt' }, author)).toEqual({ revision: 4 });
    expect((await designs.listRevisions(designId))[0]).toMatchObject({ number: 4, origin: 'agent', summary: 'pedido', files: [] });
  });

  test.each(['../x.html', '.env', 'app.js', '/etc/passwd', 'a/../../b.css'])('refuses the path %s on every operation', async (path) => {
    const { store, designId, author } = await fixture();
    const invalid = { code: 'invalid_path' };

    await expect(store.writeFile(designId, { path, content: 'x', expectedVersion: null }, author)).rejects.toMatchObject(invalid);
    await expect(store.appendFile(designId, { path, content: 'x' }, author)).rejects.toMatchObject(invalid);
    await expect(store.patchFile(designId, { path, expectedText: 'a', replacement: 'b' }, author)).rejects.toMatchObject(invalid);
    await expect(store.deleteFile(designId, { path }, author)).rejects.toMatchObject(invalid);
  });

  test('refuses a NUL or a lone surrogate', async () => {
    const { store, designId, author } = await fixture();
    for (const content of ['a\0b', 'a\ud800b']) {
      await expect(store.writeFile(designId, { path: 'a.html', content, expectedVersion: null }, author)).rejects.toMatchObject({ code: 'invalid_content' });
    }
  });

  test('a write made against an old version changes nothing', async () => {
    const { store, designs, designId, author } = await fixture();
    await store.writeFile(designId, { path: 'a.css', content: 'v1', expectedVersion: null }, author);
    await store.writeFile(designId, { path: 'a.css', content: 'v2', expectedVersion: 1 }, author);
    const conflict = { code: 'version_conflict' };

    await expect(store.writeFile(designId, { path: 'a.css', content: 'x', expectedVersion: 1 }, author)).rejects.toMatchObject(conflict);
    await expect(store.appendFile(designId, { path: 'a.css', content: 'x', expectedVersion: 1 }, author)).rejects.toMatchObject(conflict);
    await expect(store.deleteFile(designId, { path: 'a.css', expectedVersion: 1 }, author)).rejects.toMatchObject(conflict);
    await expect(store.writeFile(designId, { path: 'a.css', content: 'x', expectedVersion: null }, author)).rejects.toMatchObject({ code: 'file_exists' });
    await expect(store.appendFile(designId, { path: 'no.css', content: 'x' }, author)).rejects.toMatchObject({ code: 'file_not_found' });
    expect((await designs.readFile(designId, 'a.css'))!.content).toBe('v2');
    expect(await designs.findById(designId)).toMatchObject({ revision: 2 });
  });

  test('a patch needs its text to be there exactly once, or to say which one', async () => {
    const { store, designs, designId, author } = await fixture();
    await store.writeFile(designId, { path: 'a.txt', content: 'x x', expectedVersion: null }, author);
    const patch = (expectedText: string, occurrence?: number) => store.patchFile(designId, { path: 'a.txt', expectedText, replacement: '$&', occurrence }, author);

    await expect(patch('y')).rejects.toMatchObject({ code: 'text_not_found' });
    await expect(patch('x')).rejects.toMatchObject({ code: 'text_ambiguous' });
    await expect(patch('x', 2)).rejects.toMatchObject({ code: 'text_not_found' });
    await patch('x', 1);
    expect((await designs.readFile(designId, 'a.txt'))!.content).toBe('x $&');
  });

  test('holds the limits of a file, of the number of files and of the whole design', async () => {
    const { store, designId, author } = await fixture();
    const big = 'x'.repeat(DESIGN_LIMITS.maxFileBytes);
    const create = (path: string, content: string) => store.writeFile(designId, { path, content, expectedVersion: null }, author);

    await expect(create('a.html', `${big}y`)).rejects.toMatchObject({ code: 'file_too_large' });
    for (let i = 0; i < 5; i++) await create(`big-${i}.txt`, big);
    await expect(create('one-more.txt', 'y')).rejects.toMatchObject({ code: 'design_too_large' });
    await expect(store.appendFile(designId, { path: 'big-0.txt', content: 'y' }, author)).rejects.toMatchObject({ code: 'file_too_large' });
    for (let i = 0; i < 5; i++) await store.writeFile(designId, { path: `big-${i}.txt`, content: 's', expectedVersion: 1 }, author);
    for (let i = 5; i < DESIGN_LIMITS.maxFiles; i++) await create(`f-${i}.txt`, 's');
    await expect(create('fifty-first.txt', 's')).rejects.toMatchObject({ code: 'too_many_files' });
    await expect(store.writeFile(designId, { path: 'f-5.txt', content: 'still fine', expectedVersion: 1 }, author)).resolves.toBeDefined();
  });

  test('restoring a revision brings its files back as a new revision', async () => {
    const { store, designs, designId, author } = await fixture();
    await store.writeFile(designId, { path: 'a.html', content: 'a1', expectedVersion: null }, author);
    await store.writeFile(designId, { path: 'b.css', content: 'b1', expectedVersion: null }, author);
    await store.writeFile(designId, { path: 'a.html', content: 'a2', expectedVersion: 1 }, author);
    await store.deleteFile(designId, { path: 'b.css' }, author);
    await store.writeFile(designId, { path: 'c.txt', content: 'c1', expectedVersion: null }, author);

    expect(await store.restoreRevision(designId, 2, { createdBy: author.createdBy })).toEqual({ revision: 6 });

    expect((await designs.listFiles(designId)).map((file) => file.path)).toEqual(['a.html', 'b.css']);
    expect((await designs.readFile(designId, 'a.html'))!.content).toBe('a1');
    expect((await designs.findRevision(designId, 6))!.origin).toBe('restore');
    await expect(store.restoreRevision(designId, 99, { createdBy: author.createdBy })).rejects.toMatchObject({ code: 'revision_not_found' });
  });

  test('another organization’s design does not exist', async () => {
    const mine = await fixture();
    const theirs = await fixture();

    await expect(theirs.store.writeFile(mine.designId, { path: 'a.html', content: 'x', expectedVersion: null }, theirs.author)).rejects.toMatchObject({ code: 'not_found' });
    await expect(theirs.store.restoreRevision(mine.designId, 1, { createdBy: theirs.author.createdBy })).rejects.toMatchObject({ code: 'revision_not_found' });
  });

  test('bounds what every version of a design adds up to (SDD-159 M1)', async () => {
    const { store, designs, designId, author } = await fixture();
    await store.writeFile(designId, { path: 'a.txt', content: 'uno', expectedVersion: null }, author);
    await store.writeFile(designId, { path: 'a.txt', content: 'dos', expectedVersion: 1 }, author);
    // A history that reached the cap, without writing it all.
    await pg.ownerPool.query('UPDATE design_file_versions SET bytes = $1 WHERE design_id = $2 AND version = 1', [DESIGN_LIMITS.maxVersionBytes - 3, designId]);
    const full = { code: 'design_too_large' };

    await expect(store.writeFile(designId, { path: 'a.txt', content: 'tres', expectedVersion: 2 }, author)).rejects.toMatchObject(full);
    await expect(store.writeFile(designId, { path: 'b.txt', content: 'x', expectedVersion: null }, author)).rejects.toMatchObject(full);
    await expect(store.restoreRevision(designId, 1, { createdBy: author.createdBy })).rejects.toMatchObject(full);
    expect((await designs.readFile(designId, 'a.txt'))!.content).toBe('dos');
    await expect(store.deleteFile(designId, { path: 'a.txt' }, author)).resolves.toBeDefined();
  });
});
