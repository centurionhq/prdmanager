/** WO-924 (ADR-013): the preview listener over real HTTP, with access checked on every request. */
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore } from '../../src/design/store.js';
import { createPreviewServer } from '../../src/preview/listener.js';
import { signPreviewToken } from '../../src/preview/token.js';

const SECRET = 's'.repeat(32);
const APP = 'https://app.example.test';
const servers: ReturnType<typeof createPreviewServer>[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const SCREEN = '<!doctype html><html><head><link rel="stylesheet" href="a.css"></head><body><script>steal()</script><a href="two.html">dos</a></body></html>';

async function setup() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  await createMemberFixture(pg, { organizationId: org.id, userId: user.id, role: 'member' });
  await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'viewer')`, [project.id, user.id, org.id]);
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const design = await designs.create({ projectId: project.id, title: 't', kind: 'landing', createdBy: user.id });
  const store = createDesignStore(pg.appPool, org.id);
  const author = { createdBy: user.id, origin: 'agent' as const, summary: 's' };
  for (const [path, content] of [['index.html', SCREEN], ['a.css', 'b{color:red}'], ['two.html', '<p>dos</p>']] as const) {
    await store.writeFile(design.id, { path, content, expectedVersion: null }, author);
  }
  const logged: unknown[] = [];
  const server = createPreviewServer({ pool: pg.appPool, secret: SECRET, appOrigin: APP, logger: { error: (data, message) => logged.push([data, message]) } });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const claims = { org: org.slug, project: project.slug, design: design.id, revision: 3, user: user.id };
  const url = (path = 'index.html', overrides: Partial<typeof claims> = {}) => `/d/${signPreviewToken({ ...claims, ...overrides }, SECRET).token}/${path}`;

  const fetchRaw = (path: string, method = 'GET') =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, method, headers: { cookie: 'session=abc' } }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      })
        .on('error', reject)
        .end();
    });
  return { org, project, user, design, store, author, url, fetch: fetchRaw, logged, claims };
}

describe('preview listener (WO-924)', () => {
  test('serves the sanitized screen with its styles embedded, sandboxed and without cookies', async () => {
    const { url, fetch } = await setup();

    const res = await fetch(url());

    expect(res.status).toBe(200);
    expect(res.body).toContain('<style>b{color:red}</style>');
    expect(res.body).toContain('data-cn-href="two.html"');
    // The only script is the bridge, under the nonce of this answer.
    const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers['content-security-policy'] as string)![1]!;
    expect(res.body.match(/<script[^>]*>/g)).toEqual([`<script nonce="${nonce}">`]);
    expect(res.body).not.toContain('steal');
    expect(res.headers['permissions-policy']).toContain('camera=()');
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['content-security-policy']).toMatch(
      /^sandbox allow-scripts; default-src 'none'; script-src 'nonce-[A-Za-z0-9+/=]+'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https:\/\/app\.example\.test$/,
    );
    expect(res.headers).toMatchObject({ 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('shows the revision the link names, not the latest', async () => {
    const { design, store, author, url, fetch } = await setup();
    await store.writeFile(design.id, { path: 'a.css', content: 'b{color:blue}', expectedVersion: 1 }, author);

    expect((await fetch(url())).body).toContain('color:red');
    expect((await fetch(url('index.html', { revision: 4 }))).body).toContain('color:blue');
  });

  test.each(['POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'])('refuses %s', async (method) => {
    const { url, fetch } = await setup();
    expect((await fetch(url(), method)).status).toBe(405);
  });

  test('answers the same 404 to anything the link does not grant', async () => {
    const mine = await setup();
    const theirs = await setup();

    for (const path of [
      '/',
      '/d/',
      '/d/garbage/index.html',
      mine.url('a.css'),
      mine.url('no.html'),
      mine.url('../index.html'),
      mine.url('index.html', { revision: 99 }),
      mine.url('index.html', { design: theirs.design.id }),
      mine.url('index.html', { project: theirs.project.slug }),
      mine.url('index.html', { org: theirs.org.slug }),
      mine.url('index.html', { user: theirs.user.id }),
    ]) {
      const res = await mine.fetch(path);
      expect([res.status, res.body], path).toEqual([404, 'not found']);
      expect(res.headers['content-security-policy']).toContain('sandbox');
    }
  });

  test('a link stops working as soon as its owner loses access', async () => {
    const { org, user, url, fetch } = await setup();
    const link = url();
    expect((await fetch(link)).status).toBe(200);

    await pg.ownerPool.query(`DELETE FROM "project_members" WHERE user_id = $1 AND org_id = $2`, [user.id, org.id]);

    expect((await fetch(link)).status).toBe(404);
  });

  test('an internal failure logs nothing of the link', async () => {
    const { url, fetch, logged, claims } = await setup();
    const link = url('index.html', { design: claims.design });
    await pg.ownerPool.query('ALTER TABLE design_revisions RENAME TO design_revisions_gone');
    try {
      expect((await fetch(link)).status).toBe(500);
    } finally {
      await pg.ownerPool.query('ALTER TABLE design_revisions_gone RENAME TO design_revisions');
    }

    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain(link.split('/')[2]!);
  });
});
