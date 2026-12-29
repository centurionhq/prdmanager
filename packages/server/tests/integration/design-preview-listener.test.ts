/** WO-924 (ADR-013): the preview listener over real HTTP, with access checked on every request. */
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore } from '../../src/design/store.js';
import { createPreviewServer, type PreviewServerOptions } from '../../src/preview/listener.js';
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

async function setup(options: Partial<PreviewServerOptions> = {}) {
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
  const server = createPreviewServer({ pool: pg.appPool, secret: SECRET, appOrigin: APP, logger: { error: (data, message) => logged.push([data, message]) }, ...options });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const claims = { org: org.slug, project: project.slug, design: design.id, revision: 3, user: user.id };
  const url = (path = 'index.html', overrides: Partial<typeof claims> & { pinned?: true } = {}) => `/d/${signPreviewToken({ ...claims, ...overrides }, SECRET).token}/${path}`;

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
  return { org, project, user, design, store, author, url, fetch: fetchRaw, logged, claims, server };
}

describe('live data in a preview (WO-1099)', () => {
  const LIVE = '<p data-cn-bind="proyecto:total">99</p>';

  test('asks for the named sources as the viewer, writes them in escaped, and says when there is none', async () => {
    const asked: unknown[] = [];
    const { org, project, user, design, store, author, url, fetch } = await setup({
      data: async (request) => {
        asked.push(request);
        return new Map([['proyecto', { total: '<img src=x>' }]]);
      },
    });
    await store.writeFile(design.id, { path: 'live.html', content: `${LIVE}<p data-cn-bind="caida:x">7</p>`, expectedVersion: null }, author);

    const res = await fetch(url('live.html', { revision: 4 }));

    expect(res.body).toContain('>&lt;img src=x&gt;</p>');
    expect(res.body).toContain('>Sin dato</p>');
    expect(asked).toEqual([{ orgSlug: org.slug, projectSlug: project.slug, userId: user.id, sources: ['proyecto', 'caida'] }]);
  });

  test('without a source of data, or when it fails, the sample never passes for a number', async () => {
    for (const data of [undefined, () => Promise.reject(new Error('down'))]) {
      const { design, store, author, url, fetch } = await setup({ data });
      await store.writeFile(design.id, { path: 'live.html', content: LIVE, expectedVersion: null }, author);

      const res = await fetch(url('live.html', { revision: 4 }));

      expect(res.status).toBe(200);
      expect(res.body).toContain('>Sin dato</p>');
      await truncateAll(pg.ownerPool);
    }
  });
});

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

  test('a link to the approved version wears the tokens it was approved with, not today’s', async () => {
    const { org, project, user, design, url, fetch } = await setup();
    const repos = createTenantDb(pg.appPool).forOrg(org.id);
    const { document } = await repos.forProject(project.id).documents.createDraft({ kind: 'PRD', title: 'Alta', createdBy: user.id, buildContent: (docId) => ({ sourcePath: `docs/${docId}.md`, renderedMarkdown: '# Alta', contentHash: 'h' }) });
    await pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`, [document.id]);
    await repos.designs.setDocument(design.id, document.id, null);
    await repos.designs.approveDocumentDesigns({ projectId: project.id, documentId: document.id, designSystem: { id: 'x', version: null, tokensCss: ':root{--approved:#123456}' }, pinnedBy: user.id });

    expect((await fetch(url('index.html', { pinned: true }))).body).toContain('<style data-cn-tokens="">:root{--approved:#123456}</style>');
    expect((await fetch(url())).body).not.toContain('--approved');
    // A revision nobody approved has no version to show as approved.
    expect((await fetch(url('index.html', { revision: 2, pinned: true }))).status).toBe(404);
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

/** A pool that records the parameters of every query made through it. */
function recording() {
  const values: unknown[] = [];
  const pool = new Proxy(pg.appPool, {
    get(target, property) {
      const member = Reflect.get(target, property, target) as unknown;
      if (property !== 'connect') return typeof member === 'function' ? member.bind(target) : member;
      return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(inner, name) {
            if (name !== 'query') {
              const member = Reflect.get(inner, name, inner) as unknown;
              return typeof member === 'function' ? member.bind(inner) : member;
            }
            return (...args: unknown[]) => {
              values.push(...args.flatMap((arg) => (Array.isArray(arg) ? arg : [])));
              return (inner.query as (...all: unknown[]) => unknown).apply(inner, args);
            };
          },
        });
      };
    },
  });
  return { pool, values };
}

describe('preview listener under load (SDD-159 H2)', () => {
  test('limits how often one person is answered, until the minute passes', async () => {
    let time = Date.now();
    const { url, fetch } = await setup({ now: () => time, limits: { requestsPerMinutePerUser: 3 } });
    const link = url();
    for (let i = 0; i < 3; i += 1) expect((await fetch(link)).status).toBe(200);

    const refused = await fetch(link);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.headers['content-security-policy']).toContain('sandbox');
    // The frame cannot read the status, so the page says it on the channel it is handed (WO-1128).
    const nonce = /<script nonce="([^"]+)">/.exec(refused.body)![1];
    expect(refused.headers['content-security-policy']).toContain(`'nonce-${nonce}'`);
    expect(refused.body).toContain("type:'busy'");
    expect(refused.body).toContain(`retryAfter:${refused.headers['retry-after']}`);
    expect(refused.body).toContain(JSON.stringify(APP));

    time += 61_000;
    expect((await fetch(link)).status).toBe(200);
  });

  test('renders a revision once, and still checks access on every request', async () => {
    const { org, user, url, fetch } = await setup();
    expect((await fetch(url())).body).toContain('color:red');
    // Behind the listener's back, so only a second render would show it.
    await pg.ownerPool.query(`UPDATE design_file_versions SET content = 'b{color:green}' WHERE path = 'a.css'`);

    const again = await fetch(url());
    expect(again.body).toContain('color:red');

    await pg.ownerPool.query(`DELETE FROM "project_members" WHERE user_id = $1 AND org_id = $2`, [user.id, org.id]);
    expect((await fetch(url())).status).toBe(404);
  });

  test('gives each cached answer a nonce of its own', async () => {
    const { url, fetch } = await setup();
    const nonceOf = async () => /<script nonce="([^"]+)">/.exec((await fetch(url())).body)![1];

    expect(await nonceOf()).not.toBe(await nonceOf());
  });

  test('reads only the files the screen refers to', async () => {
    const { pool, values } = recording();
    const { design, store, author, url, fetch } = await setup({ pool });
    await store.writeFile(design.id, { path: 'unused.css', content: 'i{}', expectedVersion: null }, author);

    expect((await fetch(url('index.html', { revision: 4 }))).status).toBe(200);

    expect(values).toContain('a.css');
    expect(values).not.toContain('unused.css');
  });

  test('refuses to start more renders than it can hold at once', async () => {
    const { url, fetch } = await setup({ limits: { concurrentRenders: 1 } });
    const lock = await pg.ownerPool.connect();
    await lock.query('BEGIN');
    // The first render stops at reading the content; checking access does not touch this table.
    await lock.query('LOCK TABLE design_file_versions IN ACCESS EXCLUSIVE MODE');
    const first = fetch(url());
    const same = fetch(url());
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      // Were it started too, it would wait on the lock: that must fail the test, not hang it.
      const other = await Promise.race([fetch(url('two.html')), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the render was started')), 2_000))]);
      expect(other.status).toBe(429);
      expect(other.headers['retry-after']).toBe('1');
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }

    // The same screen asked twice is one render.
    expect([(await first).status, (await same).status]).toEqual([200, 200]);
    expect((await fetch(url('two.html'))).status).toBe(200);
  });

  test('holds a bounded number of connections', async () => {
    const { server } = await setup();

    expect(server.maxConnections).toBe(200);
  });
});
