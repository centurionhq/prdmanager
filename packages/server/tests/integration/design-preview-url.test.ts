/** WO-925: the app hands out preview URLs, and its CSP lets only the preview origin into a frame. */
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { createDesignStore } from '../../src/design/store.js';
import type { ServerEnv } from '../../src/env.js';
import { FakeMailer } from '../../src/mailer.js';
import { verifyPreviewToken } from '../../src/preview/token.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const PREVIEW = { url: 'https://app.example.test:8443', port: 4602 };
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

async function setup(overrides: Partial<ServerEnv> = { preview: PREVIEW }) {
  const env = buildTestServerEnv(overrides);
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false });
  apps.push(app);
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role?: 'viewer') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    if (role) await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return { id: seeded.id, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
  }

  const viewer = await user('viewer');
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const design = await designs.create({ projectId: project.id, title: 't', kind: 'landing', createdBy: viewer.id });
  const store = createDesignStore(pg.appPool, org.id);
  await store.writeFile(design.id, { path: 'index.html', content: '<p>1</p>', expectedVersion: null }, { createdBy: viewer.id, origin: 'agent', summary: 's' });
  const url = (id = design.id) => `/api/app/organizations/${org.slug}/projects/${project.slug}/designs/${id}/preview`;
  const ask = async (path: string, body: object = {}, cookie = viewer.cookie) =>
    app.inject({ method: 'POST', url: path, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie || undefined), payload: body });
  const health = () => app.inject({ method: 'GET', url: '/api/health', headers: { host } });
  return { env, org, project, design, viewer, user, url, ask, health };
}

describe('design preview URL (WO-925)', () => {
  test('gives a viewer a signed URL of the latest revision on the preview origin', async () => {
    const { env, org, project, design, viewer, url, ask } = await setup();

    const res = await ask(url());

    expect(res.statusCode).toBe(200);
    const body = res.json() as { url: string; revision: number; expiresAt: string };
    expect(body.revision).toBe(1);
    const match = /^https:\/\/app\.example\.test:8443\/d\/([^/]+)\/index\.html$/.exec(body.url);
    expect(verifyPreviewToken(match![1]!, env.betterAuthSecret)).toMatchObject({ org: org.slug, project: project.slug, design: design.id, revision: 1, user: viewer.id });
  });

  test('signs a link to the approved version only for a revision asked for by number', async () => {
    const { env, url, ask } = await setup();

    const res = await ask(url(), { revision: 1, approved: true });

    const token = /\/d\/([^/]+)\//.exec((res.json() as { url: string }).url)![1]!;
    expect(verifyPreviewToken(token, env.betterAuthSecret)).toMatchObject({ revision: 1, pinned: true });
    expect((await ask(url(), { approved: true })).statusCode).toBe(400);
  });

  test('refuses without a session, without access to the project, and for what is not there', async () => {
    const { url, ask, user } = await setup();
    const outsider = await user();

    expect((await ask(url(), {}, '')).statusCode).toBe(401);
    expect((await ask(url(), {}, outsider.cookie)).statusCode).toBe(404);
    expect((await ask(url('not-a-uuid'))).statusCode).toBe(404);
    expect((await ask(url('6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11'))).statusCode).toBe(404);
    for (const body of [{ revision: 9 }, { path: 'no.html' }, { path: '../x.html' }]) {
      expect((await ask(url(), body)).statusCode, JSON.stringify(body)).toBe(404);
    }
    expect((await ask(url(), { revision: 'abc' })).statusCode).toBe(400);
  });

  test('a design of another project is not found under this one', async () => {
    const { org, design, url, ask } = await setup();
    const other = await createProjectFixture(pg, { orgId: org.id });
    await pg.ownerPool.query('UPDATE design_projects SET project_id = $1 WHERE id = $2', [other.id, design.id]);

    expect((await ask(url())).statusCode).toBe(404);
  });

  test('signs the address of several screens of one revision in one request (WO-1127)', async () => {
    const { env, org, project, design, viewer, url, ask } = await setup();
    const store = createDesignStore(pg.appPool, org.id);
    await store.writeFile(design.id, { path: 'detalle.html', content: '<p>2</p>', expectedVersion: null }, { createdBy: viewer.id, origin: 'agent', summary: 's' });

    const res = await ask(url(), { paths: ['index.html', 'detalle.html'] });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { urls: { path: string; url: string }[]; revision: number; expiresAt: string };
    expect(body.revision).toBe(2);
    expect(body.urls.map((entry) => entry.path)).toEqual(['index.html', 'detalle.html']);
    for (const { path, url: address } of body.urls) {
      const match = /^https:\/\/app\.example\.test:8443\/d\/([^/]+)\/(.+)$/.exec(address);
      expect(match![2]).toBe(path);
      expect(verifyPreviewToken(match![1]!, env.betterAuthSecret)).toMatchObject({ org: org.slug, project: project.slug, design: design.id, revision: 2, user: viewer.id });
    }
  });

  test('a batch is refused whole for a screen that is not there, for more than 50 and for whoever cannot see it', async () => {
    const { url, ask, user } = await setup();
    const outsider = await user();

    for (const paths of [['index.html', 'no.html'], ['../x.html'], ['index.html', 'base.css']]) {
      expect((await ask(url(), { paths })).statusCode, JSON.stringify(paths)).toBe(404);
    }
    for (const body of [{ paths: [] }, { paths: Array.from({ length: 51 }, () => 'index.html') }, { paths: ['index.html'], path: 'index.html' }, { paths: 'index.html' }]) {
      expect((await ask(url(), body)).statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect((await ask(url(), { paths: ['index.html'] }, outsider.cookie)).statusCode).toBe(404);
    expect((await ask(url(), { paths: ['index.html'] }, '')).statusCode).toBe(401);
    expect((await ask(url(), { paths: Array.from({ length: 50 }, () => 'index.html') })).statusCode).toBe(200);
  });

  test('says so when previews are not configured', async () => {
    const { url, ask } = await setup({});

    const res = await ask(url());

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('PRDM_PREVIEW_URL');
  });

  test('the app’s CSP frames the preview origin and nothing else, only when there is one', async () => {
    const on = await setup();
    const off = await setup({});

    const csp = (await on.health()).headers['content-security-policy'] as string;

    expect(csp.split('; ').filter((directive) => directive.startsWith('frame-src'))).toEqual([`frame-src ${PREVIEW.url}`]);
    expect((await off.health()).headers['content-security-policy']).not.toContain('frame-src');
  });
});
