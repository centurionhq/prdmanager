/** `.../designs/:designId/exports` (SDD-155, WO-1072): who may ask, poll and download, and for how long. */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createExportJobRunner } from '../../src/export/export-job.js';
import { createRenderService, type RenderService } from '../../src/render/service.js';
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

async function setup(renderer: RenderService = createRenderService({ enabled: false })) {
  const fixture = await setupDesign(pg, { renderer });
  const runner = createExportJobRunner({ pool: pg.appPool, renderer });
  const run = async () => {
    await runner.tick();
    await runner.idle();
  };
  const exportHtml = async (cookie?: string) => (await fixture.send('POST', '/exports', { format: 'html' }, cookie)).json().export;
  return { ...fixture, run, exportHtml };
}

describe('export API (WO-1072)', () => {
  test('lists what can be exported, saying why not', async () => {
    const { get } = await setup();

    const { capabilities, exports } = (await get('/exports')).json();

    expect(exports).toEqual([]);
    expect(capabilities).toEqual([
      { format: 'html', available: true },
      { format: 'zip', available: true },
      { format: 'markdown', available: false, reason: 'no_document', message: expect.any(String) },
      { format: 'png', available: false, reason: 'isolation_unavailable', message: expect.any(String) },
      { format: 'pdf', available: false, reason: 'isolation_unavailable', message: expect.any(String) },
      { format: 'pptx', available: false, reason: 'not_a_deck', message: expect.any(String) },
      { format: 'react', available: true },
      { format: 'handoff', available: true },
      { format: 'webm', available: false, reason: 'isolation_unavailable', message: 'Exportar video está deshabilitado: falta aislamiento.' },
    ]);
  });

  test('asking queues a job, and once it ran the file downloads as an attachment', async () => {
    const { get, send, run } = await setup();

    const asked = await send('POST', '/exports', { format: 'html' });
    expect(asked.statusCode).toBe(202);
    const { id } = asked.json().export;
    expect(asked.json().export).toMatchObject({ format: 'html', status: 'queued', fileName: null, expiresAt: null });
    expect((await get(`/exports/${id}/download`)).statusCode).toBe(404);

    await run();

    expect((await get(`/exports/${id}`)).json().export).toMatchObject({ status: 'succeeded', fileName: 'alta.html', notes: [], bytes: expect.any(Number), expiresAt: expect.any(String) });
    const file = await get(`/exports/${id}/download`);
    expect(file.statusCode).toBe(200);
    expect(file.headers).toMatchObject({
      'content-disposition': 'attachment; filename="alta.html"',
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    });
    expect(file.headers['content-security-policy']).toContain('sandbox');
    expect(file.body).toContain('Datos del cliente');
  });

  test('an expired file is gone', async () => {
    const { get, run, exportHtml } = await setup();
    const { id } = await exportHtml();
    await run();
    await pg.ownerPool.query(`UPDATE design_exports SET expires_at = now() - interval '1 second'`);

    expect((await get(`/exports/${id}/download`)).statusCode).toBe(404);
    expect((await get(`/exports/${id}`)).json().export.status).toBe('expired');
  });

  test('a viewer exports and downloads; someone outside the project reaches nothing', async () => {
    const { get, send, run, exportHtml, user } = await setup();
    const viewer = await user('viewer');
    const outsider = await user();
    const { id } = await exportHtml(viewer.cookie);
    await run();

    expect((await get(`/exports/${id}/download`, viewer.cookie)).statusCode).toBe(200);
    for (const path of ['/exports', `/exports/${id}`, `/exports/${id}/download`]) expect((await get(path, outsider.cookie)).statusCode).toBe(404);
    expect((await send('POST', '/exports', { format: 'html' }, outsider.cookie)).statusCode).toBe(404);
    expect((await get(`/exports/${id}/download`, 'x=1')).statusCode).toBe(401);
  });

  test('a video is for who may edit: not offered to anyone else, nor queued, nor retried', async () => {
    const records = { available: async () => true, canRecord: async () => true } as unknown as RenderService;
    const { get, send, user } = await setup(records);
    const webm = async (cookie?: string) => (await get('/exports', cookie)).json().capabilities.find((entry: { format: string }) => entry.format === 'webm');
    for (const role of ['viewer', 'commenter'] as const) {
      const { cookie } = await user(role);
      expect(await webm(cookie)).toEqual({ format: 'webm', available: false, reason: 'needs_edit', message: expect.any(String) });
      expect((await send('POST', '/exports', { format: 'webm' }, cookie)).statusCode).toBe(403);
    }
    expect(await webm()).toEqual({ format: 'webm', available: true });
    const asked = await send('POST', '/exports', { format: 'webm' });
    expect(asked.statusCode).toBe(202);
    const { id } = asked.json().export;
    await send('POST', `/exports/${id}/cancel`, {});

    const viewer = await user('viewer');
    expect((await send('POST', `/exports/${id}/retry`, {}, viewer.cookie)).statusCode).toBe(403);
    expect((await get('/exports')).json().exports).toHaveLength(1);
  });

  test('another organization’s session reaches nothing', async () => {
    const { run, exportHtml, app, base, host } = await setup().then(async (first) => ({ ...first, base: `${first.projectBase}/designs/${first.design.id}` }));
    const { id } = await exportHtml();
    await run();
    const stranger = await setupDesign(pg);

    expect((await app.inject({ method: 'GET', url: `${base}/exports/${id}/download`, headers: { host, cookie: stranger.editor.cookie } })).statusCode).toBe(404);
  });

  test('the export of another design is not found through this one', async () => {
    const { get, send, tenant, project, editor, exportHtml } = await setup();
    const { id } = await exportHtml();
    const other = await tenant.designs.create({ projectId: project.id, title: 'Otro', kind: 'landing', createdBy: editor.id });
    const elsewhere = (suffix: string) => `/../${other.id}/exports${suffix}`;

    expect((await get(elsewhere(`/${id}`))).statusCode).toBe(404);
    expect((await send('POST', elsewhere(`/${id}/cancel`), {})).statusCode).toBe(404);
  });

  test('only who asked, or an editor, cancels; a finished one can be retried', async () => {
    const { send, exportHtml, user } = await setup();
    const viewer = await user('viewer');
    const { id } = await exportHtml();

    expect((await send('POST', `/exports/${id}/cancel`, {}, viewer.cookie)).statusCode).toBe(403);
    expect((await send('POST', `/exports/${id}/retry`, {})).statusCode).toBe(409);
    expect((await send('POST', `/exports/${id}/cancel`, {})).json().export.status).toBe('cancelled');
    const again = await send('POST', `/exports/${id}/retry`, {});
    expect(again.json().export).toMatchObject({ status: 'queued', format: 'html' });
  });

  test.each([{ format: 'exe' }, { format: 'html', viewport: 'mobile' }, { format: 'markdown', screen: 'index.html' }, {}])('refuses %o', async (body) => {
    const { send } = await setup();

    expect((await send('POST', '/exports', body)).statusCode).toBe(400);
  });

  test('refuses a format that cannot be made here, without queuing it', async () => {
    const { send, get } = await setup();

    expect((await send('POST', '/exports', { format: 'png' })).statusCode).toBe(409);
    expect((await send('POST', '/exports', { format: 'pptx' })).statusCode).toBe(409);
    expect((await get('/exports')).json().exports).toEqual([]);
  });

  test('needs the CSRF token', async () => {
    const { app, projectBase, design, editor, host } = await setup();

    const res = await app.inject({ method: 'POST', url: `${projectBase}/designs/${design.id}/exports`, headers: { host, cookie: editor.cookie }, payload: { format: 'html' } });

    expect(res.statusCode).toBe(403);
  });
});
