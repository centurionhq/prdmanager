/** Locking elements of a design (SDD-163, WO-1171): who may, what is kept, and isolation between organizations. */
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { mutationHeaders } from '../helpers/csrf.js';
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
  const { app, env, host, projectBase, design, editor, send, get } = context;
  const lock = (elementId: string, path = 'index.html', cookie?: string) => send('POST', '/locks', { path, elementId }, cookie);
  const unlock = async (elementId: string, path = 'index.html', cookie = editor.cookie) =>
    app.inject({ method: 'DELETE', url: `${projectBase}/designs/${design.id}/locks?${new URLSearchParams({ path, elementId })}`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie) });
  const list = async (cookie?: string) => (await get('/locks', cookie)).json().locks as object[];
  return { ...context, lock, unlock, list };
}

describe('design element locks', () => {
  test('a person locks an element, the list says who and when, and unlocks it', async () => {
    const { lock, unlock, list, editor } = await setup();

    const made = await lock('title');

    expect(made.statusCode).toBe(200);
    const expected = { path: 'index.html', elementId: 'title', lockedBy: editor.id, lockedByName: expect.any(String), lockedAt: expect.any(String) };
    expect(made.json()).toEqual({ lock: expected });
    expect(await list()).toEqual([expected]);
    expect((await unlock('title')).statusCode).toBe(204);
    expect(await list()).toEqual([]);
    expect((await unlock('title')).statusCode).toBe(404);
  });

  test('locking again keeps the first author', async () => {
    const { lock, list, user, editor } = await setup();
    await lock('title');

    expect((await lock('title', 'index.html', (await user('editor')).cookie)).statusCode).toBe(200);

    expect(await list()).toMatchObject([{ lockedBy: editor.id }]);
  });

  test('only an element that is there can be locked', async () => {
    const { lock, list, send } = await setup();

    expect((await lock('nobody')).statusCode).toBe(404);
    expect((await lock('title', 'other.html')).statusCode).toBe(404);
    expect((await lock('title', 'styles.css')).statusCode).toBe(400);
    expect((await lock('bad id')).statusCode).toBe(400);
    expect((await send('POST', '/locks', { path: 'index.html', elementId: 'title', extra: 1 })).statusCode).toBe(400);
    expect(await list()).toEqual([]);
  });

  test('locking and unlocking take edit_document; listing takes view; an outsider finds nothing', async () => {
    const { lock, unlock, list, get, user } = await setup();
    await lock('title');
    const viewer = await user('viewer');
    const commenter = await user('commenter');
    const outsider = await user();

    for (const { cookie } of [viewer, commenter]) {
      expect((await lock('lead', 'index.html', cookie)).statusCode).toBe(403);
      expect((await unlock('title', 'index.html', cookie)).statusCode).toBe(403);
      expect(await list(cookie)).toHaveLength(1);
    }
    expect((await get('/locks', outsider.cookie)).statusCode).toBe(404);
    expect((await lock('lead', 'index.html', outsider.cookie)).statusCode).toBe(404);
    expect((await unlock('title', 'index.html', outsider.cookie)).statusCode).toBe(404);
    expect(await list()).toHaveLength(1);
  });

  test('a token is not a person: without a session nothing is locked or unlocked', async () => {
    const { app, lock, list, projectBase, design, host } = await setup();
    await lock('title');
    const url = `${projectBase}/designs/${design.id}/locks?path=index.html&elementId=title`;

    const res = await app.inject({ method: 'DELETE', url, headers: { host, authorization: 'Bearer anything' } });

    expect([401, 403]).toContain(res.statusCode);
    expect(await list()).toHaveLength(1);
  });

  test('another organization neither sees, adds nor removes a lock', async () => {
    const { lock, design, editor, tenant } = await setup();
    await lock('title');
    const other = createTenantDb(pg.appPool).forOrg((await createOrganizationFixture(pg)).id).designs;

    expect(await other.listLocks(design.id)).toEqual([]);
    expect(await other.withLockedDesign(design.id, (locked) => locked.removeLock('index.html', 'title'))).toBeNull();
    expect(await other.withLockedDesign(design.id, (locked) => locked.addLock({ path: 'index.html', elementId: 'lead', lockedBy: editor.id }))).toBeNull();
    expect(await tenant.designs.listLocks(design.id)).toHaveLength(1);
  });

  test('row level security hides locks without the tenant, and they are never rewritten', async () => {
    const { lock } = await setup();
    await lock('title');

    expect((await pg.appPool.query('SELECT * FROM design_element_locks')).rows).toEqual([]);
    await expect(pg.appPool.query(`INSERT INTO design_element_locks (org_id, design_id, path, element_id, locked_by) VALUES ('x', gen_random_uuid(), 'a.html', 'a', 'u')`)).rejects.toThrow(/row-level security/);
    await expect(pg.appPool.query(`UPDATE design_element_locks SET element_id = 'lead'`)).rejects.toThrow(/permission denied/);
  });
});
