/** WO-923 with WO-922 and SDD-144 H-13: screens are written with their ids, and only after the skill was read. */
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { DESIGN_FILE_TOOLS } from '../../src/agent/tools/design-files.js';
import type { AgentToolContext } from '../../src/agent/tools/context.js';
import { createDesignStore } from '../../src/design/store.js';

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

async function setup() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const design = await designs.create({ projectId: project.id, title: 't', kind: 'landing', createdBy: user.id });
  const store = createDesignStore(pg.appPool, org.id);
  const author = { createdBy: user.id, origin: 'agent' as const, summary: 's' };
  const content = async (path = 'index.html') => (await designs.readFile(design.id, path))!.content;
  const idOf = (html: string, tag: string) => new RegExp(`<${tag} data-cn-id="(cn-[0-9a-f]+)"`).exec(html)?.[1];
  return { org, project, user, design, store, author, content, idOf };
}

describe('screens are written with stable ids', () => {
  test('a new screen gets them, a patch and an append keep the ones it had', async () => {
    const { design, store, author, content, idOf } = await setup();

    await store.writeFile(design.id, { path: 'index.html', content: '<body><h1>Alta</h1></body>', expectedVersion: null }, author);
    const id = idOf(await content(), 'h1');
    await store.patchFile(design.id, { path: 'index.html', expectedText: 'Alta', replacement: 'Registro' }, author);
    await store.appendFile(design.id, { path: 'index.html', content: '<p>pie</p>' }, author);

    expect(id).toBeDefined();
    expect(idOf(await content(), 'h1')).toBe(id);
    expect(idOf(await content(), 'p')).toBeDefined();
  });

  test('other files are stored as written', async () => {
    const { design, store, author, content } = await setup();

    await store.writeFile(design.id, { path: 'a.css', content: 'b{}', expectedVersion: null }, author);

    expect(await content('a.css')).toBe('b{}');
  });

  test('a screen too complex to show is refused', async () => {
    const { design, store, author } = await setup();

    const write = store.writeFile(design.id, { path: 'index.html', content: '<div>'.repeat(2_000), expectedVersion: null }, author);

    await expect(write).rejects.toMatchObject({ code: 'invalid_content' });
  });
});

describe('the write tools wait for the skill to be read', () => {
  const tool = (name: string) => DESIGN_FILE_TOOLS.find((candidate) => candidate.name === name)!;

  test.each([
    ['create_design_file', { path: 'a.css', content: 'b{}' }],
    ['append_design_file', { path: 'a.css', content: 'b{}' }],
    ['patch_design_file', { path: 'a.css', expectedText: 'b', replacement: 'i' }],
    ['delete_design_file', { path: 'a.css' }],
  ])('%s refuses while the ledger says why not', async (name, input) => {
    const { org, project, user, design } = await setup();
    const skillReading = { load: () => {}, read: () => {}, blocker: () => 'read the checklist first' };
    const ctx = { pool: pg.appPool, orgId: org.id, project, requestedBy: user.id, design: { id: design.id, request: 'r' }, skillReading } as unknown as AgentToolContext;

    await expect(tool(name).execute(ctx, input)).rejects.toMatchObject({ code: 'skill_not_read', message: 'read the checklist first' });
  });
});
