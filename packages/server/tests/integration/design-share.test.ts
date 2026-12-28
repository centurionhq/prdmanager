/** A design shared inside the organization, by the project's permissions (SDD-142, WO-967; PRD-046 R13.3). */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { setupDesign } from '../helpers/design.js';

const apps: { close(): Promise<void> }[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await truncateAll(pg.ownerPool);
});
afterAll(async () => {
  await pg.close();
});

async function setup() {
  const context = await setupDesign(pg);
  apps.push(context.app);
  return context;
}

const READS = ['', '/file?path=index.html', '/revisions', '/comments', '/share'];

describe('sharing a design', () => {
  test('lets every role of the project see it, and says what each may do', async () => {
    const { user, get } = await setup();

    for (const [role, comment, edit] of [['viewer', false, false], ['commenter', true, false], ['editor', true, true]] as const) {
      const person = await user(role);
      for (const path of READS) expect((await get(path, person.cookie)).statusCode, `${role} ${path}`).toBe(200);
      expect((await get('/share', person.cookie)).json()).toEqual({ share: { scope: 'project', publicLink: false, canComment: comment, canEdit: edit } });
    }
  });

  test('hides it from a member of the organization with no role in the project, and from no session', async () => {
    const { user, get, app, projectBase, design, host } = await setup();
    const outsider = await user();

    for (const path of READS) {
      expect((await get(path, outsider.cookie)).statusCode, path).toBe(404);
      expect((await app.inject({ method: 'GET', url: `${projectBase}/designs/${design.id}${path}`, headers: { host } })).statusCode, path).toBe(401);
    }
  });

  test('never reaches another organization, even with a role there', async () => {
    const mine = await setup();
    const theirs = await setup();

    for (const path of READS) {
      expect((await mine.get(path, theirs.editor.cookie)).statusCode, path).toBe(404);
      const crossed = await theirs.app.inject({ method: 'GET', url: `${theirs.projectBase}/designs/${mine.design.id}${path}`, headers: { host: theirs.host, cookie: theirs.editor.cookie } });
      expect(crossed.statusCode, path).toBe(404);
    }
  });
});
