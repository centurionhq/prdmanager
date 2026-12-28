/** Manual edits and undos per design (SDD-142, WO-968). */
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

describe('design edit metrics', () => {
  test('counts the manual edits, undos and redos of each design of the project, for whoever may see it', async () => {
    const { app, projectBase, host, design, editor, tenant, project, send, user } = await setupDesign(pg);
    apps.push(app);
    const untouched = await tenant.designs.create({ projectId: project.id, title: 'Sin tocar', kind: 'landing', createdBy: editor.id });
    await send('POST', '/edit', { path: 'index.html', expectedVersion: 1, operations: [{ kind: 'set-text', id: 'title', value: 'Dos' }] });
    await send('POST', '/undo', { expectedRevision: 2 });
    await send('POST', '/redo', { expectedRevision: 3 });
    await send('POST', '/undo', { expectedRevision: 4 });
    const read = (cookie: string) => app.inject({ method: 'GET', url: `${projectBase}/construir-metrics`, headers: { host, cookie } });

    expect((await read((await user('viewer')).cookie)).json()).toEqual({
      designs: [
        { designId: design.id, title: 'Alta', manualEdits: 1, undos: 2, redos: 1 },
        { designId: untouched.id, title: 'Sin tocar', manualEdits: 0, undos: 0, redos: 0 },
      ],
      totals: { manualEdits: 1, undos: 2, redos: 1 },
    });
    expect((await read((await user()).cookie)).statusCode).toBe(404);
  });
});
