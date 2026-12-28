/** A project with a design of one screen, and people with each role, for the design API tests. */
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, type PgTestDb } from '@prdm/testkit';
import { buildServer, type BuildServerDeps } from '../../src/build-server.js';
import { createDesignStore } from '../../src/design/store.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from './csrf.js';
import { seedUser } from './seed-auth.js';
import { buildTestServerEnv } from './test-env.js';

const PASSWORD = 'correct-horse-battery-staple';

export const SCREEN =
  '<!doctype html>\n<html>\n<head><title>Alta</title></head>\n<body>\n  <h1 data-cn-id="title">Alta</h1>\n  <p data-cn-id="lead">Datos del cliente</p>\n  <a data-cn-id="go" href="#fin">Seguir</a>\n</body>\n</html>\n';

export async function setupDesign(pg: PgTestDb, deps: Partial<BuildServerDeps> = {}) {
  const env = buildTestServerEnv();
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, ...deps });
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role?: 'viewer' | 'commenter' | 'editor' | 'admin') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    if (role) await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return { id: seeded.id, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
  }

  const editor = await user('editor');
  const tenant = createTenantDb(pg.appPool).forOrg(org.id);
  const design = await tenant.designs.create({ projectId: project.id, title: 'Alta', kind: 'landing', createdBy: editor.id });
  const store = createDesignStore(pg.appPool, org.id);
  await store.writeFile(design.id, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 'primera' });

  const projectBase = `/api/app/organizations/${org.slug}/projects/${project.slug}`;
  const base = `${projectBase}/designs/${design.id}`;
  const get = (path: string, cookie = editor.cookie) => app.inject({ method: 'GET', url: `${base}${path}`, headers: { host, cookie } });
  const send = async (method: 'POST' | 'PATCH', path: string, payload: object, cookie = editor.cookie) =>
    app.inject({ method, url: `${base}${path}`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload });
  const read = async (path = 'index.html') => (await tenant.designs.readFile(design.id, path))!;

  return { env, app, org, project, design, editor, user, store, tenant, projectBase, get, send, read, host };
}
