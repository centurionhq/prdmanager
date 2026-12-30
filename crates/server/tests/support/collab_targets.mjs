// The two servers of `collab_battery.mjs`. Both offer: url, headers(role), newDocument(), archive(name),
// start(), stop() (start again keeps the data) and close().
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('../../../../', import.meta.url).pathname;
const PASSWORD = 'correct-horse-battery-staple';
const ROLES = ['owner', 'editorA', 'editorB', 'viewer', 'stranger'];

/** The real Node server: `buildServer`, so `/collab` with every one of its extensions, over Postgres. */
export function nodeTarget() {
  let pg, app, org, project, port, modules;
  const cookies = {};

  async function load() {
    const at = (path) => import(join(ROOT, path));
    const testkit = await import('@prdm/testkit');
    const { buildServer } = await at('packages/server/src/build-server.ts');
    const { FakeMailer } = await at('packages/server/src/mailer.ts');
    const fixtures = await at('packages/server/tests/isolation/fixtures.ts');
    const { seedUser } = await at('packages/server/tests/helpers/seed-auth.ts');
    const { mutationHeaders } = await at('packages/server/tests/helpers/csrf.ts');
    const { insertCollabDocumentFixture } = await at('packages/server/tests/collab/document-fixture.ts');
    return { testkit, buildServer, FakeMailer, fixtures, seedUser, mutationHeaders, insertCollabDocumentFixture };
  }

  async function listen() {
    const { buildServer, FakeMailer, fixtures } = modules;
    app = buildServer({ env: fixtures.ISOLATION_TEST_ENV, mailer: new FakeMailer(), logger: false, pool: pg.appPool, collabPersistDebounce: { debounce: 0, maxDebounce: 0 } });
    await app.ready();
    await app.listen({ port: port ?? 0, host: '127.0.0.1' });
    port = app.server.address().port;
  }

  async function seed() {
    const { testkit, fixtures, seedUser } = modules;
    org = await testkit.createOrganizationFixture(pg);
    project = await testkit.createProjectFixture(pg, { orgId: org.id });
    for (const role of ROLES) {
      const user = await seedUser(fixtures.ISOLATION_TEST_ENV, pg.appPool, PASSWORD);
      if (role !== 'stranger') {
        await testkit.createMemberFixture(pg, { organizationId: org.id, userId: user.id, role: role === 'owner' ? 'owner' : 'member' });
        if (role !== 'owner') {
          await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, user.id, org.id, role === 'viewer' ? 'viewer' : 'editor']);
        }
      }
      cookies[role] = await fixtures.signIn(app, user.email);
    }
  }

  return {
    name: 'node',
    get url() {
      return `ws://127.0.0.1:${port}/collab`;
    },
    headers: (role) => ({ origin: modules.fixtures.ISOLATION_ORIGIN, ...(cookies[role] ? { cookie: cookies[role] } : {}) }),
    async start() {
      if (app) return listen();
      modules = await load();
      pg = await modules.testkit.openTestPg();
      await listen();
      await seed();
    },
    async newDocument() {
      return `${project.id}:${await modules.insertCollabDocumentFixture(pg, { orgId: org.id, projectId: project.id, docId: `PRD-${randomUUID()}` })}`;
    },
    async archive(name) {
      const { fixtures, mutationHeaders } = modules;
      const headers = await mutationHeaders(app, fixtures.ISOLATION_AUTH_HOST, fixtures.ISOLATION_ORIGIN, cookies.owner);
      // Only a published document can be archived, and the route takes its `doc_id`.
      const { rows } = await pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published' WHERE id = $1 RETURNING doc_id`, [name.split(':')[1]]);
      const res = await app.inject({ method: 'POST', url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${rows[0].doc_id}/archive`, headers });
      if (res.statusCode >= 300) throw new Error(`archive: ${res.statusCode} ${res.body}`);
    },
    stop: () => app.close(),
    async close() {
      await app.close();
      await pg.close();
    },
  };
}

/** The Rust prototype, `examples/collab_proto.rs`, as its own process. */
export function rustTarget() {
  const state = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'collab-proto-'));
  const binary = join(ROOT, process.env.CARGO_TARGET_DIR ?? 'target', 'debug/examples/collab_proto');
  const origin = 'https://app.example.test';
  let child, port;

  async function stop() {
    // A scenario can take the process down.
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGKILL');
    await once(child, 'exit');
  }

  return {
    name: 'rust',
    get url() {
      return `ws://127.0.0.1:${port}/collab`;
    },
    // Stand-in for the session cookie: the prototype has no database of users.
    headers: (role) => ({ origin, ...(ROLES.includes(role) ? { cookie: `role=${role}` } : {}) }),
    async start() {
      // glibc overwrites what is freed, so a read of freed memory fails every time instead of now and then.
      child = spawn(binary, [String(port ?? 0), state, origin], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, MALLOC_PERTURB_: '165' } });
      const [line] = await once(child.stdout, 'data');
      port = Number(String(line).trim());
    },
    newDocument: async () => `${randomUUID()}:${randomUUID()}`,
    async archive(name) {
      const res = await fetch(`http://127.0.0.1:${port}/archive/${name}`, { method: 'POST' });
      if (!res.ok) throw new Error(`archive: ${res.status}`);
    },
    stop,
    async close() {
      await stop();
      rmSync(state, { recursive: true, force: true });
    },
  };
}
