/** The design read API the canvas uses (SDD-141). */
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { createDesignStore } from '../../src/design/store.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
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

async function setup() {
  const env = buildTestServerEnv();
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false });
  apps.push(app);
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role?: 'viewer' | 'admin') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    if (role) await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return { id: seeded.id, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
  }

  const admin = await user('admin');
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const design = await designs.create({ projectId: project.id, title: 'Alta', kind: 'landing', createdBy: admin.id });
  const store = createDesignStore(pg.appPool, org.id);
  const author = { createdBy: admin.id, origin: 'agent' as const, summary: 'primera' };
  await store.writeFile(design.id, { path: 'a.css', content: 'b{color:red}', expectedVersion: null }, author);
  await store.writeFile(design.id, { path: 'a.css', content: 'b{color:blue}', expectedVersion: 1 }, author);

  const base = `/api/app/organizations/${org.slug}/projects/${project.slug}/designs`;
  const get = (path = '', cookie = admin.cookie) => app.inject({ method: 'GET', url: `${base}${path}`, headers: { host, cookie } });
  const restore = async (number: number | string, body: object, cookie = admin.cookie) =>
    app.inject({ method: 'POST', url: `${base}/${design.id}/revisions/${number}/restore`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload: body });
  return { org, project, design, user, get, restore, admin, store };
}

describe('designs API', () => {
  test('lists the designs and hands one with its files, a file and its revisions', async () => {
    const { design, get } = await setup();

    expect((await get()).json().designs).toMatchObject([{ id: design.id, title: 'Alta', kind: 'landing', documentId: null, docId: null, revision: 2 }]);
    expect((await get(`/${design.id}`)).json()).toMatchObject({ design: { id: design.id }, files: [{ path: 'a.css', version: 2, bytes: 13 }] });
    expect((await get(`/${design.id}/file?path=a.css`)).json()).toEqual({ file: { path: 'a.css', version: 2, content: 'b{color:blue}' } });
    expect((await get(`/${design.id}/revisions`)).json().revisions.map((r: { number: number }) => r.number).sort()).toEqual([1, 2]);
  });

  test('keeps what was asked in a private conversation from everyone but its owner', async () => {
    const { org, project, user, get, admin, store } = await setup();
    const repos = createTenantDb(pg.appPool).forOrg(org.id);
    const conversation = await repos.agent.conversations.create({ projectId: project.id, ownerId: admin.id, origin: 'construir' });
    const own = await repos.designs.create({ projectId: project.id, conversationId: conversation.id, title: 'Privado', kind: 'landing', createdBy: admin.id });
    await store.writeFile(own.id, { path: 'a.css', content: 'b{}', expectedVersion: null }, { createdBy: admin.id, origin: 'agent', summary: 'Despidos de marzo' });
    const viewer = await user('viewer');

    const seen = await get(`/${own.id}/revisions`, viewer.cookie);
    expect(seen.statusCode).toBe(200);
    expect(seen.body).not.toContain('Despidos');
    expect(seen.json().revisions).toMatchObject([{ number: 1, summary: 'Cambio del diseñador' }]);
    expect((await get(`/${own.id}/revisions`)).json().revisions).toMatchObject([{ summary: 'Despidos de marzo' }]);
  });

  test('finds nothing for an outsider, another project, or what is not there', async () => {
    const { org, design, get, user } = await setup();
    const outsider = await user();

    for (const path of ['', `/${design.id}`, `/${design.id}/revisions`]) expect((await get(path, outsider.cookie)).statusCode, path).toBe(404);
    for (const path of ['/not-a-uuid', `/${design.id}/file?path=no.css`]) expect((await get(path)).statusCode, path).toBe(404);

    const other = await createProjectFixture(pg, { orgId: org.id });
    await pg.ownerPool.query('UPDATE design_projects SET project_id = $1 WHERE id = $2', [other.id, design.id]);
    expect((await get(`/${design.id}`)).statusCode).toBe(404);
  });

  test('puts a revision back as a new one, unless the design moved on', async () => {
    const { design, get, restore } = await setup();

    expect((await restore(1, { expectedRevision: 1 })).statusCode).toBe(409);
    const res = await restore(1, { expectedRevision: 2 });

    expect(res.json().revision).toMatchObject({ number: 3, origin: 'restore' });
    expect((await get(`/${design.id}/file?path=a.css`)).json().file.content).toBe('b{color:red}');
    expect((await restore(9, { expectedRevision: 3 })).statusCode).toBe(404);
    expect((await restore('x', { expectedRevision: 3 })).statusCode).toBe(400);
  });

  test('a viewer reads but does not restore', async () => {
    const { get, restore, user } = await setup();
    const viewer = await user('viewer');

    expect((await get('', viewer.cookie)).statusCode).toBe(200);
    expect((await restore(1, { expectedRevision: 2 }, viewer.cookie)).statusCode).toBe(403);
  });
});
