/**
 * WO-1259 (SDD-175 phase 1): the Rust gateway answers `GET .../graph/full` as this server does. The gateway under
 * test gets an upstream nobody listens on, so whatever it answers comes from Rust.
 *
 * Needs the binary: `cargo build` and `PRDM_GATEWAY_BIN=$PWD/target/debug/prdm-server`; skipped without it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { FalkorGraphDatabase, parseDocument, type ParsedDoc } from '@prdm/core';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, testPgConfig, truncateAll } from '@prdm/testkit';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { FakeMailer } from '../../src/mailer.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const BINARY = process.env.PRDM_GATEWAY_BIN;
const PASSWORD = 'correct-horse-battery-staple';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

function doc(frontmatter: string, path: string): ParsedDoc {
  const parsed = parseDocument(`---\n${frontmatter}\n---\n\n## Resumen\n`, path);
  if (!parsed?.ok) throw new Error(`bad fixture ${path}`);
  return parsed.doc;
}

test.skipIf(!BINARY)('the gateway serves the full graph with the answers of this server', async () => {
  const pg = await openTestPg();
  const tmpRoot = makeTmpDir();
  const { falkor } = testConfig(tmpRoot);
  const graphDb = FalkorGraphDatabase.connect(falkor);
  const env = buildTestServerEnv({ falkor });
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, graphDb });
  let gateway: ChildProcess | undefined;
  try {
    const host = new URL(env.publicUrl).host;
    async function user(orgId: string, role: 'owner' | 'member'): Promise<{ id: string; cookie: string }> {
      const seeded = await seedUser(env, pg.appPool, PASSWORD);
      await createMemberFixture(pg, { organizationId: orgId, userId: seeded.id, role });
      const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
      return { id: seeded.id, cookie: [res.headers['set-cookie']].flat()[0]!.split(';')[0]! };
    }

    const org = await createOrganizationFixture(pg);
    const otherOrg = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const empty = await createProjectFixture(pg, { orgId: org.id });
    const viewer = await user(org.id, 'member');
    const owner = await user(org.id, 'owner');
    const outsider = await user(otherOrg.id, 'owner');
    await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'viewer')`, [project.id, viewer.id, org.id]);
    await graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` }).writeSnapshot({
      docs: [
        doc('id: PRD-001\ntype: PRD\ntitle: "Ñandú \\"quoted\\""\nstatus: approved', 'docs/prd/PRD-001.md'),
        doc('id: SDD-001\ntype: SDD\ntitle: Design\nstatus: active\narchitects: [PRD-001]', 'docs/sdd/SDD-001.md'),
      ],
      governed: [{ blueprintId: 'SDD-001', key: 'src/a.ts', path: 'src/a.ts', symbol: null, status: 'synced', reason: 'unchanged', hash: 'x' }],
      reviewNeeded: [{ blueprintId: 'SDD-001', featureId: 'PRD-001' }],
      commits: [],
    });

    const port = await freePort();
    gateway = spawn(BINARY!, [], {
      stdio: 'inherit',
      env: {
        PRDM_GATEWAY_LISTEN: `127.0.0.1:${port}`,
        PRDM_GATEWAY_UPSTREAM: 'http://127.0.0.1:1',
        PRDM_GATEWAY_LOG: 'warn',
        PRDM_PUBLIC_URL: env.publicUrl,
        BETTER_AUTH_SECRET: env.betterAuthSecret,
        DATABASE_URL: testPgConfig().appUrl,
        FALKORDB_HOST: falkor.host,
        PRDM_FALKORDB_PORT: String(falkor.port),
        FALKORDB_PASSWORD: falkor.password,
        FALKORDB_GRAPH_NAMESPACE: falkor.namespace ?? '',
      },
    });
    const base = `http://127.0.0.1:${port}`;
    await expect.poll(() => fetch(`${base}/_gateway/health`).then((r) => r.status, () => 0)).toBe(200);

    const path = (orgSlug: string, projectSlug: string) => `/api/app/organizations/${orgSlug}/projects/${projectSlug}/graph/full`;
    const cases: [string, string | undefined, number][] = [
      [path(org.slug, project.slug), viewer.cookie, 200],
      [path(org.slug, empty.slug), owner.cookie, 200],
      [path(org.slug, empty.slug), viewer.cookie, 404],
      [path(org.slug, 'nope'), owner.cookie, 404],
      [path(org.slug, project.slug), outsider.cookie, 404],
      [path(org.slug, project.slug), undefined, 401],
      [path(org.slug, project.slug), `${viewer.cookie}x`, 401],
    ];
    for (const [url, cookie, status] of cases) {
      const headers: Record<string, string> = cookie ? { cookie } : {};
      const node = await app.inject({ method: 'GET', url, headers: { host, ...headers } });
      const rust = await fetch(base + url, { headers });
      expect([url, node.statusCode, rust.status]).toEqual([url, status, status]);
      expect(await rust.json()).toEqual(node.json());
    }

    const full = (await (await fetch(base + path(org.slug, project.slug), { headers: { cookie: owner.cookie } })).json()) as { nodes: unknown[]; edges: unknown[] };
    expect([full.nodes.length, full.edges.length]).toEqual([3, 2]);
    // Anything else on the same path still goes to this server (here: nobody).
    expect((await fetch(base + path(org.slug, project.slug), { method: 'POST' })).status).toBe(502);
  } finally {
    gateway?.kill();
    await app.close();
    await graphDb.close();
    await truncateAll(pg.ownerPool);
    await pg.close();
    removeDir(tmpRoot);
  }
}, 60_000);
