/** Uploading a file to a Construir conversation (SDD-155, R18.1; WO-1075). */
import { createTenantDb } from '@prdm/db';
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createRenderService } from '../../src/render/service.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { setupDesign } from '../helpers/design.js';
import { pdfWith } from '../helpers/pdf.js';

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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAE0lEQVR4nGNk+P+/noGBgQEDAABSkAOBdyl3QwAAAABJRU5ErkJggg==', 'base64');

function multipart(name: string, content: Buffer, field = 'file') {
  const boundary = 'xxBOUNDARYxx';
  return {
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n`),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    type: `multipart/form-data; boundary=${boundary}`,
  };
}

async function setup(deps: Parameters<typeof setupDesign>[1] = {}) {
  const fixture = await setupDesign(pg, deps);
  const { app, env, host, editor, projectBase, tenant, project } = fixture;
  const conversation = await tenant.agent.conversations.create({ projectId: project.id, ownerId: editor.id, origin: 'construir' });
  const base = `${projectBase}/construir/conversations/${conversation.id}/attachments`;
  const upload = async (name: string, content: Buffer, cookie = editor.cookie, field?: string) => {
    const body = multipart(name, content, field);
    const headers = await mutationHeaders(app, { host }, env.publicUrl, cookie);
    return app.inject({ method: 'POST', url: base, headers: { ...headers, 'content-type': body.type }, payload: body.payload });
  };
  const get = (path = '', cookie = editor.cookie) => app.inject({ method: 'GET', url: `${base}${path}`, headers: { host, cookie } });
  const remove = async (id: string, cookie = editor.cookie) => app.inject({ method: 'DELETE', url: `${base}/${id}`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie) });
  return { ...fixture, conversation, base, upload, get, remove };
}

describe('attachments API (WO-1075)', () => {
  test('keeps an image with its type, size and path, and lists and serves it', async () => {
    const { upload, get } = await setup();

    const res = await upload('../Mi Foto.txt', PNG);

    expect(res.statusCode).toBe(201);
    const { attachment } = res.json();
    expect(attachment).toMatchObject({ name: 'Mi Foto.txt', type: 'image/png', bytes: PNG.length, width: 2, height: 3, path: 'assets/mi-foto.png' });
    expect((await get()).json().attachments).toEqual([attachment]);
    const file = await get(`/${attachment.id}/content`);
    expect(file.rawPayload).toEqual(PNG);
    expect(file.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff' });
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''Mi%20Foto\.txt$/);
    expect(file.headers['content-security-policy']).toContain('sandbox');
  });

  test('an SVG is stored without its script', async () => {
    const { upload, get } = await setup();

    const { attachment } = (await upload('i.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>'))).json();

    expect(attachment.type).toBe('image/svg+xml');
    expect((await get(`/${attachment.id}/content`)).body).not.toContain('script');
  });

  test.each([
    ['a binary disguised as text', 'notas.txt', Buffer.from([0x4d, 0x5a, 0, 1, 2]), 400],
    ['an empty file', 'a.txt', Buffer.alloc(0), 400],
    ['text over its cap', 'a.txt', Buffer.alloc(1024 * 1024 + 1, 0x61), 413],
    ['anything over the largest cap', 'a.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024)]), 413],
  ])('refuses %s', async (_name, file, content, status) => {
    const { upload, get } = await setup();

    expect((await upload(file, content)).statusCode).toBe(status);
    expect((await get()).json().attachments).toEqual([]);
  });

  test('refuses a request that is not one file', async () => {
    const { upload, app, env, host, editor, base } = await setup();

    expect((await upload('a.txt', Buffer.from('x'), editor.cookie, 'other')).statusCode).toBe(400);
    const json = await app.inject({ method: 'POST', url: base, headers: await mutationHeaders(app, { host }, env.publicUrl, editor.cookie), payload: { file: 'x' } });
    expect(json.statusCode).toBe(400);
  });

  test('needs the CSRF token', async () => {
    const { app, host, editor, base } = await setup();
    const body = multipart('a.txt', Buffer.from('x'));

    const res = await app.inject({ method: 'POST', url: base, headers: { host, cookie: editor.cookie, 'content-type': body.type }, payload: body.payload });

    expect(res.statusCode).toBe(403);
  });

  test('only the conversation’s owner reaches its files', async () => {
    const { upload, get, remove, user } = await setup();
    const other = await user('admin');
    const { attachment } = (await upload('a.txt', Buffer.from('secreto'))).json();

    expect((await get('', other.cookie)).statusCode).toBe(404);
    expect((await get(`/${attachment.id}/content`, other.cookie)).statusCode).toBe(404);
    expect((await upload('b.txt', Buffer.from('x'), other.cookie)).statusCode).toBe(404);
    expect((await remove(attachment.id, other.cookie)).statusCode).toBe(404);
  });

  test('a file of another conversation is not found through this one', async () => {
    const { upload, get, remove, tenant, project, editor, conversation } = await setup();
    const elsewhere = await tenant.agent.conversations.create({ projectId: project.id, ownerId: editor.id, origin: 'construir' });
    const { attachment } = (await upload('a.txt', Buffer.from('x'))).json();
    const path = `/../../${elsewhere.id}/attachments/${attachment.id}`;

    expect(conversation.id).not.toBe(elsewhere.id);
    expect((await get(`${path}/content`)).statusCode).toBe(404);
    expect((await remove(`../../${elsewhere.id}/attachments/${attachment.id}`)).statusCode).toBe(404);
  });

  test('refuses the file past the count of the conversation, and removes on request', async () => {
    const { upload, get, remove } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) ids.push((await upload(`${i}.txt`, Buffer.from(`${i}`))).json().attachment.id);

    expect((await upload('21.txt', Buffer.from('x'))).statusCode).toBe(409);
    expect((await remove(ids[0]!)).statusCode).toBe(204);
    expect((await get()).json().attachments).toHaveLength(19);
  }, 60_000);

  test('a full conversation is refused before anything is read out of the file (security review H2)', async () => {
    let extracted = 0;
    const renderer = { ...createRenderService({ enabled: false }), pdfText: async () => ({ text: `${++extracted}`, truncated: false }) };
    const { upload } = await setup({ renderer });
    for (let i = 0; i < 20; i += 1) await upload(`${i}.txt`, Buffer.from(`${i}`));

    expect((await upload('r.pdf', pdfWith('x'))).statusCode).toBe(409);
    expect(extracted).toBe(0);
  }, 60_000);

  test('an organization has a few uploads at once, no more (security review H2)', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const renderer = { ...createRenderService({ enabled: false }), pdfText: async () => (await held, { text: 'x', truncated: false }) };
    const { upload } = await setup({ renderer });
    const open = [upload('a.pdf', pdfWith('a')), upload('b.pdf', pdfWith('b'))];
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect((await upload('c.pdf', pdfWith('c'))).statusCode).toBe(429);
    release();
    expect((await Promise.all(open)).map((res) => res.statusCode)).toEqual([201, 201]);
  }, 60_000);

  test('takes the text out of a PDF where it can isolate the extractor, and says when it could not', async () => {
    const on = await setup();
    const readable = await createRenderService().canReadPdf();
    const made = (await on.upload('r.pdf', pdfWith('Requisito unico'))).json().attachment;

    expect(made).toMatchObject({ type: 'application/pdf', readable });
    const stored = await createTenantDb(pg.appPool).forOrg(on.org.id).attachments.read(made.id);
    if (readable) expect(stored!.extractedText).toContain('Requisito unico');

    const off = await setup({ renderer: createRenderService({ enabled: false }) });
    expect((await off.upload('r.pdf', pdfWith('x'))).json().attachment).toMatchObject({ readable: false });
  }, 60_000);
});
