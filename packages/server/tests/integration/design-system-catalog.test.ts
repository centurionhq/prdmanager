/** WO-1006: the catalog of design systems, shipped and the project's own, with its sample on the preview origin. */
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { buildServer } from '../../src/build-server.js';
import { createPreviewServer } from '../../src/preview/listener.js';
import { designSystemSetup } from '../helpers/design-system-setup.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const apps: ReturnType<typeof buildServer>[] = [];
const listeners: ReturnType<typeof createPreviewServer>[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const server of listeners.splice(0)) server.close();
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const PREVIEW = { url: 'https://preview.example.test', port: 0 };

async function setup() {
  const ctx = await designSystemSetup(pg, apps, { preview: PREVIEW });
  const own = (await ctx.send('POST', '', { name: 'Zeta propio', from: 'clean' })).json();
  return { ...ctx, ownId: own.id as string };
}

async function fetchPreview(url: string) {
  const server = createPreviewServer({ pool: pg.appPool, secret: buildTestServerEnv().betterAuthSecret, appOrigin: 'https://app.example.test' });
  listeners.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${new URL(url).pathname}`);
  return { status: res.status, csp: res.headers.get('content-security-policy'), body: await res.text() };
}

describe('design system catalog (WO-1006)', () => {
  test('lists shipped and own systems with categories, searched and paged', async () => {
    const { get, ownId } = await setup();

    const all = (await get()).json();
    expect(all.total).toBe(13);
    expect(all.systems.find((s: { id: string }) => s.id === ownId)).toMatchObject({ source: 'project', status: 'draft', version: 1, category: 'Modern & Minimal', swatches: expect.arrayContaining(['#111111']) });
    expect(all.categories).toContain('Modern & Minimal');
    expect((await get('?q=zeta')).json().systems.map((s: { name: string }) => s.name)).toEqual(['Zeta propio']);
    const minimal = (await get('?category=Modern%20%26%20Minimal')).json();
    expect(minimal.systems.every((s: { category: string }) => s.category === 'Modern & Minimal')).toBe(true);
    const page = (await get('?limit=5&offset=10')).json();
    expect(page).toMatchObject({ total: 13 });
    expect(page.systems).toHaveLength(3);
    expect((await get('?limit=0')).statusCode).toBe(400);
    expect((await get('?limit=500')).statusCode).toBe(400);
  });

  test('gives the detail of either kind, and nothing of another organization', async () => {
    const { get, env, app, host, ownId, user } = await setup();

    expect((await get('/clean')).json()).toMatchObject({ id: 'clean', source: 'shipped', document: { name: 'Clean' } });
    expect((await get(`/${ownId}`, await user('viewer'))).json()).toMatchObject({ id: ownId, source: 'project', version: 1 });
    expect((await get('/nope')).statusCode).toBe(404);

    const other = await createOrganizationFixture(pg);
    const theirs = await createProjectFixture(pg, { orgId: other.id });
    const outsider = await user('admin');
    await createMemberFixture(pg, { organizationId: other.id, userId: outsider.id, role: 'owner' });
    const res = await app.inject({ method: 'GET', url: `/api/app/organizations/${other.slug}/projects/${theirs.slug}/design-systems/${ownId}`, headers: { host: new URL(env.publicUrl).host || host, cookie: outsider.cookie } });
    expect(res.statusCode).toBe(404);
  });

  test('serves a sample on the preview origin, cleaned and sandboxed', async () => {
    const { send, ownId, user } = await setup();
    const viewer = await user('viewer');

    for (const [id, token] of [['clean', '--accent: #111111'], [ownId, '--accent: #111111']] as const) {
      const link = (await send('POST', `/${id}/preview`, {}, viewer)).json();
      expect(link.url.startsWith(`${PREVIEW.url}/s/`)).toBe(true);
      const page = await fetchPreview(link.url);
      expect(page.status).toBe(200);
      expect(page.csp).toContain("default-src 'none'");
      expect(page.body).toContain(token);
      expect(page.body).toContain('class="button primary"');
    }
    expect((await send('POST', '/nope/preview', {})).statusCode).toBe(404);
    expect((await fetchPreview(`${PREVIEW.url}/s/forged.token`)).status).toBe(404);
  });
});
