/** A project with its people, for the tests of its design systems (SDD-153). */
import { createMemberFixture, createOrganizationFixture, createProjectFixture, type PgTestDb } from '@prdm/testkit';
import { buildServer } from '../../src/build-server.js';
import type { ServerEnv } from '../../src/env.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from './csrf.js';
import { seedUser } from './seed-auth.js';
import { buildTestServerEnv } from './test-env.js';

const PASSWORD = 'correct-horse-battery-staple';

export async function designSystemSetup(pg: PgTestDb, apps: ReturnType<typeof buildServer>[], overrides: Partial<ServerEnv> = {}) {
  const env = buildTestServerEnv(overrides);
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false });
  apps.push(app);
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role: 'viewer' | 'editor' | 'admin') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return { id: seeded.id, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
  }

  const admin = await user('admin');
  const url = `/api/app/organizations/${org.slug}/projects/${project.slug}/design-systems`;
  const get = (path = '', who = admin) => app.inject({ method: 'GET', url: `${url}${path}`, headers: { host, cookie: who.cookie } });
  const send = async (method: 'POST' | 'PATCH' | 'PUT', path: string, payload: object, who = admin) =>
    app.inject({ method, url: `${url}${path}`, headers: await mutationHeaders(app, { host }, env.publicUrl, who.cookie), payload });
  return { env, app, org, project, host, user, admin, get, send };
}
