/** Comments on a design (SDD-142, WO-959; PRD-046 R11.1, R11.3). */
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
  const comment = (body: object, cookie?: string) => context.send('POST', '/comments', { path: 'index.html', anchor: { type: 'element', elementId: 'lead' }, body: 'aclarar', ...body }, cookie);
  const list = async (cookie?: string) => (await context.get('/comments', cookie)).json().comments;
  return { ...context, comment, list };
}

describe('design comments', () => {
  test('are made by whoever may comment, with their author and status', async () => {
    const { comment, list, user, send } = await setup();
    const commenter = await user('commenter');

    const res = await comment({}, commenter.cookie);

    expect(res.statusCode).toBe(200);
    const made = res.json().comment;
    expect(made).toMatchObject({ path: 'index.html', body: 'aclarar', status: 'open', anchorState: 'current', authorId: commenter.id, authorName: expect.any(String), resolvedAt: null });
    expect(await list()).toEqual([made]);

    const resolved = await send('PATCH', `/comments/${made.id}`, { status: 'resolved' }, commenter.cookie);
    expect(resolved.json().comment).toMatchObject({ status: 'resolved', resolvedBy: commenter.id, resolvedAt: expect.any(String) });
  });

  test('follow their element through edits, and are never dropped', async () => {
    const { comment, list, send, store, design, editor, read } = await setup();
    await comment({});
    await comment({ anchor: { type: 'point', x: 0.1, y: 0.2 }, body: 'acá' });
    const states = async () => (await list()).map((c: { anchorState: string }) => c.anchorState);
    const edit = async (operation: object) => send('POST', '/edit', { path: 'index.html', expectedVersion: (await read()).version, operations: [operation] });

    await edit({ kind: 'move', id: 'lead', targetId: 'title', position: 'before' });
    expect(await states()).toEqual(['moved', 'outdated']);
    await edit({ kind: 'set-text', id: 'lead', value: 'Otra cosa' });
    expect(await states()).toEqual(['outdated', 'outdated']);
    await edit({ kind: 'remove', id: 'lead' });
    expect(await states()).toEqual(['lost', 'outdated']);
    await store.deleteFile(design.id, { path: 'index.html' }, { createdBy: editor.id, origin: 'agent', summary: 'x' });
    expect(await states()).toEqual(['lost', 'lost']);
  });

  test('are capped per design', async () => {
    const { comment, tenant, design, editor } = await setup();
    for (let i = 0; i < 200; i += 1) await tenant.designComments.create({ designId: design.id, path: 'index.html', anchor: { type: 'point', x: 0, y: 0 }, snapshot: { file: 'x' }, body: 'b', createdBy: editor.id });

    expect((await comment({})).statusCode).toBe(409);
  });

  test('refuse an anchor that is not there, another design’s comment and whoever may not', async () => {
    const { comment, send, user, get, tenant, project, editor } = await setup();
    const viewer = await user('viewer');
    const outsider = await user();

    expect((await comment({ anchor: { type: 'element', elementId: 'nobody' } })).statusCode).toBe(400);
    expect((await comment({ path: 'no.html' })).statusCode).toBe(404);
    expect((await comment({ body: '   ' })).statusCode).toBe(400);
    expect((await comment({}, viewer.cookie)).statusCode).toBe(403);
    expect((await comment({}, outsider.cookie)).statusCode).toBe(404);
    expect((await get('/comments', viewer.cookie)).statusCode).toBe(200);
    expect((await get('/comments', outsider.cookie)).statusCode).toBe(404);

    const other = await tenant.designs.create({ projectId: project.id, title: 'Otro', kind: 'landing', createdBy: editor.id });
    const foreign = await tenant.designComments.create({ designId: other.id, path: 'index.html', anchor: { type: 'point', x: 0, y: 0 }, snapshot: { file: 'x' }, body: 'b', createdBy: editor.id });
    expect((await send('PATCH', `/comments/${foreign.id}`, { status: 'resolved' })).statusCode).toBe(404);
    expect((await send('PATCH', '/comments/nope', { status: 'resolved' })).statusCode).toBe(404);
  });
});
