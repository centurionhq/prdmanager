/** WO-1043 (SDD-154 F5-22): the slides of a deck moved, duplicated and deleted over the API, with undo. */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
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

const DECK = `<!doctype html>\n<html><head><title>d</title></head>\n<body>\n${['Uno', 'Dos', 'Tres'].map((title, at) => `  <section class="slide" id="s${at + 1}"><h2 data-cn-id="h${at + 1}">${title}</h2></section>`).join('\n')}\n</body></html>\n`;

async function setup() {
  const context = await setupDesign(pg);
  apps.push(context.app);
  const { tenant, project, editor, store, projectBase, host, env, app } = context;
  const deck = await tenant.designs.create({ projectId: project.id, title: 'Propuesta', kind: 'deck', createdBy: editor.id });
  await store.writeFile(deck.id, { path: 'index.html', content: DECK, expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 'primera' });
  const post = async (path: string, payload: object, cookie = editor.cookie) =>
    app.inject({ method: 'POST', url: `${projectBase}/designs/${deck.id}${path}`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload });
  const slides = (operation: object, expectedRevision: number, cookie?: string) => post('/slides', { expectedRevision, operation }, cookie);
  const titles = async () => [...(await tenant.designs.readFile(deck.id, 'index.html'))!.content.matchAll(/<h2[^>]*>([^<]*)</g)].map((match) => match[1]);
  return { ...context, deck, post, slides, titles };
}

describe('POST /designs/:designId/slides', () => {
  test('moves, duplicates and deletes, each as one manual revision that undo takes back', async () => {
    const { slides, post, titles, tenant, deck } = await setup();

    expect((await slides({ kind: 'move', slideId: 's3', to: 1 }, 1)).json()).toEqual({ revision: 2, slide: { id: 's3', number: 1, title: 'Tres' } });
    expect((await slides({ kind: 'duplicate', slideId: 's1' }, 2)).json()).toMatchObject({ revision: 3, slide: { id: 's1-copia', number: 3 } });
    expect(await titles()).toEqual(['Tres', 'Uno', 'Uno', 'Dos']);
    expect((await slides({ kind: 'delete', slideId: 's2' }, 3)).json()).toMatchObject({ revision: 4, slide: { id: 's2', title: 'Dos' } });
    expect(await titles()).toEqual(['Tres', 'Uno', 'Uno']);
    expect((await tenant.designs.findRevision(deck.id, 4))!).toMatchObject({ origin: 'manual', summary: 'manual edit: slide delete' });

    expect((await post('/undo', { expectedRevision: 4 })).statusCode).toBe(200);
    expect(await titles()).toEqual(['Tres', 'Uno', 'Uno', 'Dos']);
  });

  test('refuses a stale revision, a viewer, markup, and a design that is not a deck', async () => {
    const { slides, user, send, titles } = await setup();
    const viewer = await user('viewer');
    const commenter = await user('commenter');

    expect((await slides({ kind: 'delete', slideId: 's1' }, 9)).statusCode).toBe(409);
    for (const person of [viewer, commenter]) expect((await slides({ kind: 'delete', slideId: 's1' }, 1, person.cookie)).statusCode).toBe(403);
    expect((await slides({ kind: 'duplicate', slideId: 's1', html: '<script>' }, 1)).statusCode).toBe(400);
    expect((await send('POST', '/slides', { expectedRevision: 1, operation: { kind: 'delete', slideId: 's1' } })).statusCode).toBe(400);
    expect(await titles()).toEqual(['Uno', 'Dos', 'Tres']);
  });

  test('does not take away what a person locked', async () => {
    const { slides, tenant, deck, editor, titles } = await setup();
    await tenant.designs.withLockedDesign(deck.id, (design) => design.addLock({ path: 'index.html', elementId: 'h2', lockedBy: editor.id }));

    expect((await slides({ kind: 'delete', slideId: 's2' }, 1)).json()).toMatchObject({ error: { code: 'element_locked' } });
    expect(await titles()).toEqual(['Uno', 'Dos', 'Tres']);
    expect((await slides({ kind: 'move', slideId: 's2', to: 1 }, 1)).statusCode).toBe(200);
  });
});
