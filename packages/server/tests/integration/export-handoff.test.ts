/** The hand-off package for development, and the link a person adds to the PRD (SDD-155; WO-1071). */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createExportJobRunner } from '../../src/export/export-job.js';
import { createRenderService } from '../../src/render/service.js';
import { setupDesign } from '../helpers/design.js';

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

const renderer = createRenderService({ enabled: false });

async function setup() {
  const fixture = await setupDesign(pg, { renderer });
  const { store, design, editor } = fixture;
  await store.writeFile(
    design.id,
    { path: 'detalle.html', content: '<html><body><p onclick="steal()">Detalle</p><script>steal()</script><a href="https://evil.test">x</a></body></html>', expectedVersion: null },
    { createdBy: editor.id, origin: 'agent', summary: 'x' },
  );
  const runner = createExportJobRunner({ pool: pg.appPool, renderer });
  const run = async () => {
    await runner.tick();
    await runner.idle();
  };
  return { ...fixture, run };
}

const entries = (content: Buffer) => Object.fromEntries(Object.entries(unzipSync(content)).map(([name, bytes]) => [name, strFromU8(bytes)]));

describe('the hand-off package (WO-1071)', () => {
  test('holds the screens, a component, the tokens and the notes, with nothing that runs', async () => {
    const { send, get, run } = await setup();
    const { id } = (await send('POST', '/exports', { format: 'handoff' })).json().export;

    await run();

    const done = (await get(`/exports/${id}`)).json().export;
    expect(done).toMatchObject({ status: 'succeeded', fileName: 'alta-entrega.zip' });
    const files = entries((await get(`/exports/${id}/download`)).rawPayload);
    expect(Object.keys(files).sort()).toEqual(['Alta.tsx', 'detalle.html', 'index.html', 'notas.md', 'tokens.css', 'tokens.json']);
    expect(files['Alta.tsx']).toContain('export default function Alta()');
    expect(JSON.parse(files['tokens.json']!)).toMatchObject({ format: 'centurion.design-tokens' });
    expect(files['tokens.css']).toContain(':root');
    expect(files['notas.md']).toMatch(/# Alta[\s\S]*index\.html[\s\S]*Conversión estática/);
    expect(Object.values(files).join('')).not.toMatch(/steal|<script|evil\.test/);
  });

  test('the link always gives the design as it is now, to whoever can see the project, and writes nothing', async () => {
    const { get, user, store, design, editor, tenant, read } = await setup();
    const viewer = await user('viewer');

    const first = await get('/handoff', viewer.cookie);

    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('application/zip');
    expect(first.headers['content-disposition']).toBe('attachment; filename="alta-entrega.zip"');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['cache-control']).toBe('private, no-store');
    const before = await read();
    await store.writeFile(design.id, { path: 'index.html', content: '<html><body><h1>Cambiado</h1></body></html>', expectedVersion: before.version }, { createdBy: editor.id, origin: 'agent', summary: 'y' });

    expect(entries((await get('/handoff')).rawPayload)['index.html']).toContain('Cambiado');
    expect((await read()).version).toBe(before.version + 1);
    expect(await tenant.jobs.list({ kind: 'export' })).toEqual([]);
  });

  test('someone without the project gets nothing from the link', async () => {
    const { get, user, app, host, projectBase } = await setup();
    const outsider = await user();

    expect((await get('/handoff', outsider.cookie)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `${projectBase}/designs/6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11/handoff`, headers: { host, cookie: outsider.cookie } })).statusCode).toBe(404);
    expect((await get('/handoff', '')).statusCode).toBe(401);
  });
});
