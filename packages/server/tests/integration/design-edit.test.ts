/** Editing a design by hand, and going back and forth over it (SDD-142, WO-949). */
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
  const edit = (operations: object[], expectedVersion: number, cookie?: string) => context.send('POST', '/edit', { path: 'index.html', expectedVersion, operations }, cookie);
  const step = (direction: 'undo' | 'redo', expectedRevision: number, cookie?: string) => context.send('POST', `/${direction}`, { expectedRevision }, cookie);
  const title = async () => /<h1[^>]*>([^<]*)</.exec((await context.read()).content)![1];
  return { ...context, edit, step, title };
}

const retitle = (value: string) => ({ kind: 'set-text', id: 'title', value });

describe('manual edit', () => {
  test('applies the operations over the source as one manual revision, without spending tokens', async () => {
    const { edit, read, tenant, design } = await setup();
    const before = (await read()).content;

    const res = await edit([retitle('Nuevo'), { kind: 'set-style', id: 'lead', styles: { color: '#333' } }], 1);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ file: { path: 'index.html', version: 2 }, revision: 2 });
    expect((await read()).content).toBe(before.replace('>Alta</h1>', '>Nuevo</h1>').replace('data-cn-id="lead"', 'data-cn-id="lead" style="color: #333"'));
    expect((await tenant.designs.findRevision(design.id, 2))!).toMatchObject({ origin: 'manual', summary: 'manual edit: set-text, set-style' });
    expect((await pg.ownerPool.query('SELECT 1 FROM llm_usage')).rowCount).toBe(0);
  });

  test('refuses a version that moved on, and applies nothing when one operation cannot be done', async () => {
    const { edit, read } = await setup();
    const before = (await read()).content;

    expect((await edit([retitle('x')], 7)).statusCode).toBe(409);
    expect((await edit([retitle('x'), { kind: 'remove', id: 'nobody' }], 1)).statusCode).toBe(400);
    expect((await read()).content).toBe(before);
  });

  test('refuses an edit that would point the design outside itself', async () => {
    const { edit, read } = await setup();
    const before = (await read()).content;

    for (const attributes of [{ href: 'https://evil.example' }, { srcset: '//evil.example/a.png' }]) {
      const res = await edit([{ kind: 'set-attributes', id: 'go', attributes }], 1);
      expect(res.statusCode, JSON.stringify(attributes)).toBe(400);
    }
    expect((await read()).content).toBe(before);
  });

  test('refuses an outside address in a drawing’s paint', async () => {
    const { edit, send, read, store, design, editor } = await setup();
    const file = await read();
    await store.writeFile(design.id, { path: 'index.html', content: file.content.replace('</body>', '<svg data-cn-id="art"></svg></body>'), expectedVersion: file.version }, { createdBy: editor.id, origin: 'agent', summary: 'x' });

    for (const fill of ['url(https://evil.example/x)', 'u\\72l(//evil.example/x)', 'url( "//evil.example/x")']) {
      expect((await edit([{ kind: 'set-attributes', id: 'art', attributes: { fill } }], 2)).statusCode, fill).toBe(400);
    }
    expect((await edit([{ kind: 'set-attributes', id: 'art', attributes: { fill: 'url(#grad)' } }], 2)).statusCode).toBe(200);
  });

  test('bounds the work of one request by the size of the screen times its operations', async () => {
    const { edit, store, design, editor, read } = await setup();
    const file = await read();
    const content = file.content.replace('</body>', `<p>${'x '.repeat(100_000)}</p></body>`);
    await store.writeFile(design.id, { path: 'index.html', content, expectedVersion: file.version }, { createdBy: editor.id, origin: 'agent', summary: 'x' });

    expect((await edit(Array.from({ length: 30 }, () => retitle('x')), 2)).statusCode).toBe(400);
    expect((await edit([retitle('x')], 2)).statusCode).toBe(200);
  });

  test('is for whoever may edit documents, on a design of this project', async () => {
    const { edit, step, user, send } = await setup();
    const viewer = await user('viewer');
    const commenter = await user('commenter');
    const outsider = await user();

    for (const cookie of [viewer.cookie, commenter.cookie]) {
      expect((await edit([retitle('x')], 1, cookie)).statusCode).toBe(403);
      expect((await step('undo', 1, cookie)).statusCode).toBe(403);
    }
    expect((await edit([retitle('x')], 1, outsider.cookie)).statusCode).toBe(404);
    expect((await send('POST', '/edit', { path: 'index.html', expectedVersion: 1, operations: [] })).statusCode).toBe(400);
    expect((await edit([{ kind: 'set-html', id: 'title', value: '<b>' }], 1)).statusCode).toBe(400);
    expect((await send('POST', '/edit', { path: 'no.html', expectedVersion: 1, operations: [retitle('x')] })).statusCode).toBe(404);
  });
});

describe('undo and redo', () => {
  test('walk back and forward over the revisions, each step a new revision', async () => {
    const { edit, step, title, tenant, design } = await setup();
    await edit([retitle('Dos')], 1);
    await edit([retitle('Tres')], 2);

    expect((await step('redo', 3)).statusCode).toBe(409);
    expect((await step('undo', 3)).json()).toEqual({ revision: 4 });
    expect(await title()).toBe('Dos');
    await step('undo', 4);
    expect(await title()).toBe('Alta');
    expect((await step('undo', 5)).statusCode).toBe(409);
    await step('redo', 5);
    expect(await title()).toBe('Dos');
    await step('redo', 6);
    expect(await title()).toBe('Tres');
    expect((await step('redo', 7)).statusCode).toBe(409);
    await step('undo', 7);
    expect(await title()).toBe('Dos');
    expect((await tenant.designs.findRevision(design.id, 8))!).toMatchObject({ origin: 'restore', historyStep: 'undo' });
  });

  test('a new edit after undoing drops what could be redone, and undo goes back through it', async () => {
    const { edit, step, title, read } = await setup();
    await edit([retitle('Dos')], 1);
    await step('undo', 2);
    await edit([retitle('Otro')], (await read()).version);

    expect((await step('redo', 4)).statusCode).toBe(409);
    await step('undo', 4);
    expect(await title()).toBe('Alta');
  });

  test('refuses a step made against a revision that is no longer the current one', async () => {
    const { edit, step, title } = await setup();
    await edit([retitle('Dos')], 1);

    expect((await step('undo', 1)).statusCode).toBe(409);
    expect(await title()).toBe('Dos');
  });
});

describe('an edit by operations made by the agent (SDD-161, WO-1145)', () => {
  const operations = [{ kind: 'set-text' as const, id: 'title', value: 'Nuevo' }, { kind: 'set-style' as const, id: 'lead', styles: { color: '#333' } }];

  test('is one revision of the agent, with what was asked, and undo takes all of it back', async () => {
    const { store, read, tenant, design, editor, step } = await setup();
    const before = (await read()).content;

    const write = await store.editFile(design.id, { path: 'index.html', expectedVersion: 1, operations }, { createdBy: editor.id, origin: 'agent', summary: 'ponelo en el color de acento' });

    expect(write).toMatchObject({ file: { version: 2 }, revision: 2 });
    expect((await tenant.designs.findRevision(design.id, 2))!).toMatchObject({ origin: 'agent', createdBy: editor.id, summary: 'ponelo en el color de acento' });
    expect((await step('undo', 2)).statusCode).toBe(200);
    expect((await read()).content).toBe(before);
  });
});
