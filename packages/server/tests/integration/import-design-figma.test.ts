/** Importing a Figma file through its API, with a token only the server holds (SDD-155; WO-1085). */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { importFromFigma } from '../../src/import/figma.js';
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

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const FILE = {
  name: 'Alta <script>',
  document: {
    children: [
      {
        type: 'CANVAS',
        children: [
          {
            type: 'FRAME',
            name: 'Portada',
            absoluteBoundingBox: box(100, 100, 375, 600),
            fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
            children: [
              { type: 'TEXT', characters: 'Hola </div><script>x()</script>', absoluteBoundingBox: box(120, 140, 200, 30), style: { fontSize: 24 }, fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }] },
              { type: 'RECTANGLE', absoluteBoundingBox: box(120, 200, 'x' as never, 40), cornerRadius: '1px;background:url(https://t.test)' as never },
              { type: 'VECTOR', absoluteBoundingBox: box(0, 0, 1, 1) },
            ],
          },
        ],
      },
    ],
  },
};
const ANSWERS = { 'https://api.figma.com/v1/files/AbC123?depth=8': { type: 'application/json', body: JSON.stringify(FILE) } };
const URL_OF_FILE = 'https://www.figma.com/design/AbC123/Alta?node-id=1';

describe('import from Figma (WO-1085)', () => {
  test('turns the frames into static, escaped HTML and says it is approximate', async () => {
    const { egress, requests } = fakeEgress(ANSWERS);

    const imported = await importFromFigma(egress, URL_OF_FILE, 'figma-secret');

    const html = imported.files[0]!.content;
    expect(html).toContain('Hola &lt;/div&gt;&lt;script&gt;x()&lt;/script&gt;');
    expect(html).toContain('width:375px');
    expect(html).toContain('left:20px;top:40px');
    expect(html).not.toMatch(/<script|t\.test|figma-secret/);
    expect(imported.notes.join(' ')).toMatch(/aproximad/i);
    expect(requests[0]!.headers['x-figma-token']).toBe('figma-secret');
  });

  test.each([
    ['https://www.figma.com/community', 'invalid_address'],
    ['https://www.figma.com/design/../x', 'invalid_address'],
  ])('refuses %s', async (url, code) => {
    await expect(importFromFigma(fakeEgress(ANSWERS).egress, url, 't')).rejects.toMatchObject({ code });
  });

  test('without the server token or for an organization it was not given to, it is disabled', async () => {
    const { egress, requests } = fakeEgress(ANSWERS);
    const check = async (imports: { figmaToken?: string; credentialOrgs: string[] } | undefined, expected: boolean) => {
      const fixture = await setupDesign(pg, { egress });
      Object.assign(fixture.env, { imports: imports && { allowedHosts: [], ...imports, credentialOrgs: imports.credentialOrgs.map((org) => (org === 'mine' ? fixture.org.slug : org)) } });
      const url = `${fixture.projectBase}/design-import`;
      const headers = await mutationHeaders(fixture.app, { host: fixture.host }, fixture.env.publicUrl, fixture.editor.cookie);
      const listed = await fixture.app.inject({ method: 'GET', url, headers: { host: fixture.host, cookie: fixture.editor.cookie } });
      const figma = listed.json().capabilities.find((entry: { source: string }) => entry.source === 'figma');
      const res = await fixture.app.inject({ method: 'POST', url, headers, payload: { source: 'figma', fileUrl: URL_OF_FILE } });
      expect(figma.available).toBe(expected);
      expect(res.statusCode).toBe(expected ? 201 : 409);
      expect(res.body + listed.body).not.toContain('figma-secret');
    };

    await check(undefined, false);
    await check({ figmaToken: 'figma-secret', credentialOrgs: ['another'] }, false);
    expect(requests).toEqual([]);
    await check({ figmaToken: 'figma-secret', credentialOrgs: ['mine'] }, true);
  });
});
