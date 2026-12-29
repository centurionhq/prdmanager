/** A person changing a shared style of a design, for every screen at once (SDD-142 F3-10, WO-956). */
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

const CSS = ':root{--accent:#1f4fa0;--paro:#b8322a}\nh1{color:var(--accent)}\n';

async function setup() {
  const context = await setupDesign(pg);
  apps.push(context.app);
  const { store, design, editor, send, tenant } = context;
  await store.writeFile(design.id, { path: 'estilos.css', content: CSS, expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 'estilos' });
  const screen = await context.read();
  await store.writeFile(design.id, { path: 'index.html', content: screen.content.replace('</head>', '<link rel="stylesheet" href="estilos.css"></head>'), expectedVersion: screen.version }, { createdBy: editor.id, origin: 'agent', summary: 'enlace' });
  const revision = async () => (await tenant.designs.findById(design.id))!.revision;
  const tweak = (value: string, expectedRevision: number, cookie?: string, name = '--accent') => send('POST', '/tweaks', { expectedRevision, changes: [{ name, value }] }, cookie);
  return { ...context, revision, tweak };
}

describe('design tweaks', () => {
  test('gives a variable a new value as one manual revision, without spending tokens', async () => {
    const { tweak, revision, read, tenant, design } = await setup();
    const before = await revision();

    const res = await tweak('#1e7f4f', before);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ revision: before + 1, screens: ['index.html'], files: ['estilos.css'] });
    expect((await read('estilos.css')).content).toBe(CSS.replace('#1f4fa0', '#1e7f4f'));
    expect(await tenant.designs.findRevision(design.id, before + 1)).toMatchObject({ origin: 'manual' });
    expect((await pg.ownerPool.query('SELECT 1 FROM llm_usage')).rowCount).toBe(0);
  });

  test('writes nothing over a design that moved on, nor a variable or value it does not know', async () => {
    const { tweak, revision, read } = await setup();
    const now = await revision();

    expect((await tweak('#000', now - 1)).statusCode).toBe(409);
    expect((await tweak('#000', now, undefined, '--nope')).statusCode).toBe(400);
    for (const value of ['url(https://evil.example/x)', 'red;}body{display:none', '</style>']) expect((await tweak(value, now)).statusCode, value).toBe(400);
    expect((await read('estilos.css')).content).toBe(CSS);
  });

  test('says when there is nothing to change', async () => {
    const { tweak, revision } = await setup();
    const now = await revision();

    const res = await tweak('#1f4fa0', now);

    expect(res.json()).toMatchObject({ revision: now, files: [] });
  });

  test('is for whoever may edit documents, on a design of this project', async () => {
    const { tweak, revision, user } = await setup();
    const now = await revision();
    const viewer = await user('viewer');
    const outsider = await user();

    expect((await tweak('#000', now, viewer.cookie)).statusCode).toBe(403);
    expect((await tweak('#000', now, outsider.cookie)).statusCode).toBe(404);
  });
});
