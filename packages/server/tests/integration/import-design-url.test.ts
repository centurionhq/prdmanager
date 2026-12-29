/** Importing a page by its address into a new design (SDD-155; WO-1082). */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { importFromUrl, ImportError } from '../../src/import/url.js';
import { fakeEgress } from '../helpers/egress.js';
import { mutationHeaders } from '../helpers/csrf.js';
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

const PAGE = `<!doctype html><html><head><title> Precios  de la casa </title><link rel="stylesheet" href="/s.css"><link rel="stylesheet" href="https://cdn.evil.test/t.css">
<link rel="preconnect" href="https://t.test"><script src="https://t.test/a.js"></script></head><body onload="x()"><h1>Planes</h1><img src="https://t.test/pixel.gif"><a href="https://t.test/go">ir</a><iframe src="https://t.test"></iframe></body></html>`;
const SITE = { 'https://site.test/precios': { body: PAGE }, 'https://site.test/s.css': { type: 'text/css', body: 'h1{color:teal}@import url(https://t.test/i.css);' } };

describe('import from an address (WO-1082)', () => {
  test('gives one clean page with the allowed stylesheets inside, and says what it left out', async () => {
    const { egress, requests } = fakeEgress(SITE);

    const imported = await importFromUrl(egress, 'https://site.test/precios');

    expect(imported.title).toBe('Precios de la casa');
    const [file] = imported.files;
    expect(file!.path).toBe('index.html');
    expect(file!.content).toContain('h1{color:teal}');
    expect(file!.content).toContain('Planes');
    expect(file!.content).not.toMatch(/t\.test|evil|<script|onload|<iframe|@import/);
    expect(requests.map((request) => request.url.href)).toEqual(['https://site.test/precios', 'https://site.test/s.css']);
    expect(imported.notes.join(' ')).toContain('1 hoja de estilos');
  });

  test('asks for a few stylesheets at most, whatever the page lists (security review M3)', async () => {
    const links = Array.from({ length: 500 }, (_, i) => `<link rel="stylesheet" href="/s${i % 250}.css">`).join('');
    const { egress, requests } = fakeEgress({ 'https://site.test/x': { body: `<head>${links}</head>` } });

    await importFromUrl(egress, 'https://site.test/x');

    expect(requests).toHaveLength(11);
  });

  test.each([
    ['a destination that is not allowed', 'https://other.test/', 'host_not_allowed'],
    ['what is not a page', 'https://site.test/s.css', 'not_html'],
    ['a page that is not there', 'https://site.test/nada', 'bad_status'],
  ])('refuses %s', async (_name, url, code) => {
    await expect(importFromUrl(fakeEgress(SITE).egress, url)).rejects.toMatchObject({ code });
  });

  test('refuses a page too complex to clean', async () => {
    const { egress } = fakeEgress({ 'https://site.test/x': { body: '<div>'.repeat(600) } });

    await expect(importFromUrl(egress, 'https://site.test/x')).rejects.toBeInstanceOf(ImportError);
  });
});

describe('import API (WO-1082, WO-1087)', () => {
  async function setup(deps: Parameters<typeof setupDesign>[1] = {}) {
    const fixture = await setupDesign(pg, deps);
    const { app, env, host, editor, projectBase } = fixture;
    const url = `${projectBase}/design-import`;
    const post = async (payload: object, cookie = editor.cookie) => app.inject({ method: 'POST', url, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload });
    const get = (cookie = editor.cookie) => app.inject({ method: 'GET', url, headers: { host, cookie } });
    return { ...fixture, post, importCapabilities: get };
  }

  test('with no allowed destination, importing is off and says why', async () => {
    const { post, importCapabilities } = await setup();

    const { capabilities } = (await importCapabilities()).json();

    expect(capabilities).toContainEqual({ source: 'url', available: false, reason: 'network_disabled', message: expect.any(String) });
    expect(capabilities).toContainEqual({ source: 'capture', available: true });
    expect((await post({ source: 'url', url: 'https://site.test/precios' })).statusCode).toBe(409);
  });

  test('creates a design with a revision from the page', async () => {
    const { post, tenant, project } = await setup({ egress: fakeEgress(SITE).egress });

    const res = await post({ source: 'url', url: 'https://site.test/precios' });

    expect(res.statusCode).toBe(201);
    const { designId } = res.json();
    expect(await tenant.designs.findById(designId)).toMatchObject({ projectId: project.id, title: 'Precios de la casa', revision: 1 });
    expect((await tenant.designs.readFile(designId, 'index.html'))!.content).toContain('Planes');
  });

  test('a failed import leaves no design behind', async () => {
    const { post, tenant, project } = await setup({ egress: fakeEgress({}).egress });

    expect((await post({ source: 'url', url: 'https://site.test/nada' })).statusCode).toBe(400);
    expect(await tenant.designs.list({ projectId: project.id })).toHaveLength(1);
  });

  test('leaves no design behind when one of the files cannot be stored', async () => {
    const api = 'https://api.github.com/repos/acme/web/contents/';
    const { egress } = fakeEgress({ [`${api}a.css`]: { body: 'h1{}' }, [`${api}b.json`]: { body: 'a\u0000b' } });
    const { post, tenant, project } = await setup({ egress });

    expect((await post({ source: 'repository', repository: 'acme/web', paths: ['a.css', 'b.json'] })).statusCode).toBe(400);
    expect(await tenant.designs.list({ projectId: project.id })).toHaveLength(1);
  });

  test('needs edit_document', async () => {
    const { post, importCapabilities, user } = await setup({ egress: fakeEgress(SITE).egress });
    const viewer = await user('viewer');

    expect((await post({ source: 'url', url: 'https://site.test/precios' }, viewer.cookie)).statusCode).toBe(403);
    expect((await importCapabilities(viewer.cookie)).statusCode).toBe(403);
  });

  test.each([{ source: 'url', url: 'http://site.test/' }, { source: 'url', url: 'https://u:p@site.test/' }, { source: 'ftp' }])('refuses %o', async (body) => {
    const { post } = await setup({ egress: fakeEgress(SITE).egress });

    expect((await post(body)).statusCode).toBe(400);
  });

  test('a capture becomes a reference layer of a new design, only for the conversation’s owner', async () => {
    const { post, tenant, project, editor, user } = await setup();
    const conversation = await tenant.agent.conversations.create({ projectId: project.id, ownerId: editor.id, origin: 'construir' });
    const add = async (mediaType: string, assetStem: string | null) =>
      (await tenant.attachments.add(
        { conversationId: conversation.id, uploadedBy: editor.id, name: 'captura.png', mediaType, content: Buffer.from('px'), width: 800, height: 600, extractedText: null, assetStem, assetExtension: assetStem && 'png' },
        { maxPerConversation: 9, maxBytesPerConversation: 1e6, maxBytesPerOrg: 1e6 },
      )) as { id: string };
    const image = await add('image/png', 'captura');
    const text = await add('text/plain', null);
    const admin = await user('admin');

    expect((await post({ source: 'capture', attachmentId: image.id }, admin.cookie)).statusCode).toBe(404);
    expect((await post({ source: 'capture', attachmentId: text.id })).statusCode).toBe(400);
    const res = await post({ source: 'capture', attachmentId: image.id });
    expect(res.statusCode).toBe(201);
    const html = (await tenant.designs.readFile(res.json().designId, 'index.html'))!.content;
    expect(html).toContain('src="assets/captura.png"');
    expect(html).toContain('data-cn-reference');
  });
});
