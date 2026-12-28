/** WO-1011 and WO-1013: a design system taken out and brought back, or made from text files; always a draft. */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { buildServer } from '../../src/build-server.js';
import { designSystemSetup } from '../helpers/design-system-setup.js';

const apps: ReturnType<typeof buildServer>[] = [];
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

const b64 = (files: Record<string, Uint8Array>) => Buffer.from(zipSync(files)).toString('base64');

async function setup() {
  const ctx = await designSystemSetup(pg, apps);
  const id = (await ctx.send('POST', '', { name: 'Acme', from: 'clean' })).json().id as string;
  const download = async (format: string, system = id) => ctx.get(`/${system}/export?format=${format}`);
  return { ...ctx, id, download };
}

describe('export and import (WO-1011)', () => {
  test('a downloaded archive comes back as a new draft with the same document', async () => {
    const { download, send, get, id } = await setup();
    await send('POST', `/${id}/approve`, { version: 1 });
    const res = await download('zip');
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="acme.design-system.zip"$/);
    expect(Object.keys(unzipSync(res.rawPayload)).sort()).toEqual(['design-system.json', 'tokens.css', 'tokens.json']);

    const imported = await send('POST', '/import', { archive: res.rawPayload.toString('base64') });

    expect(imported.statusCode).toBe(201);
    expect(imported.json()).toMatchObject({ version: 1, status: 'draft', origin: { kind: 'import' } });
    expect(imported.json().document).toEqual((await get(`/${id}`)).json().document);
  });

  test('serves the tokens as JSON, CSS and Tailwind, for shipped systems too', async () => {
    const { download } = await setup();

    expect((await download('css')).body).toContain('--accent: #111111;');
    expect((await download('tailwind', 'clean')).body).toContain('export default ');
    expect((await download('json')).json()).toMatchObject({ format: 'centurion.design-tokens' });
    expect((await download('exe')).statusCode).toBe(400);
    expect((await download('zip', 'nope')).statusCode).toBe(404);
  });

  test('refuses traversal, bombs, extra files and bad content, and writes nothing', async () => {
    const { send, get } = await setup();
    const good = strToU8(JSON.stringify({ format: 'centurion.design-system', version: 1, document: (await get('/clean')).json().document }));
    const hostile: [string, string][] = [
      ['traversal', b64({ '../design-system.json': good })],
      ['extra file', b64({ 'design-system.json': good, 'run.sh': strToU8('x') })],
      ['bomb', b64({ 'design-system.json': new Uint8Array(8 * 1024 * 1024) })],
      ['bad json', b64({ 'design-system.json': strToU8('{') })],
      ['wrong format', b64({ 'design-system.json': strToU8('{"document":{}}') })],
      ['no document', b64({ 'tokens.css': strToU8('') })],
      ['not a zip', Buffer.from('hello').toString('base64')],
    ];

    for (const [name, archive] of hostile) expect((await send('POST', '/import', { archive })).statusCode, name).toBe(400);
    expect((await get()).json().total).toBe(13);
  });

  test('an imported component is cleaned, and a viewer cannot import', async () => {
    const { send, get, user } = await setup();
    const document = { ...(await get('/clean')).json().document, components: [{ name: 'x', description: '', markup: '<script>alert(1)</script><b>ok</b>' }] };
    const archive = b64({ 'design-system.json': strToU8(JSON.stringify({ format: 'centurion.design-system', version: 1, document })) });

    expect((await send('POST', '/import', { archive })).json().document.components[0].markup).toBe('<b>ok</b>');
    expect((await send('POST', '/import', { archive }, await user('viewer'))).statusCode).toBe(403);
  });
});

describe('a draft from files over the API (WO-1013)', () => {
  test('creates a draft and reports what it did not recognize, within the size cap', async () => {
    const { send, user } = await designSystemSetup(pg, apps);
    const files = [{ name: 'a.css', content: ':root{--accent:#123456; --x: url(y)}' }];

    const res = await send('POST', '/from-files', { name: 'Mine', files });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ system: { status: 'draft', origin: { kind: 'files' } }, unrecognized: ['a.css: --x'] });
    expect((await send('POST', '/from-files', { name: 'x', files: [{ name: 'a.css', content: 'a'.repeat(100_001) }] })).statusCode).toBe(400);
    expect((await send('POST', '/from-files', { name: 'x', files }, await user('viewer'))).statusCode).toBe(403);
  });
});
