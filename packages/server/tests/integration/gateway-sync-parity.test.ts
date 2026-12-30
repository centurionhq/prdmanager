/**
 * WO-1311..1316 (SDD-178 phase 3): the Rust gateway answers code reports and drift as this server does, and
 * leaves the same rows behind. Its upstream is a port nobody listens on, so a 502 is a request it forwards to
 * Node and anything else it answered itself.
 */
import { createCiToken, createPersonalToken, type TokenScope } from '@prdm/db';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GITHUB_OIDC_ISSUER } from '../../src/auth/github-oidc.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

const HOUR_MS = 60 * 60 * 1000;
const FORWARDED = 502;

type Project = Awaited<ReturnType<GatewayParity['project']>>;
interface Answer {
  status: number;
  body: any;
  etag: string | null;
}

describe.skipIf(!GATEWAY_BIN)('gateway parity: sync', () => {
  let parity: GatewayParity;
  let org: Awaited<ReturnType<GatewayParity['organization']>>;
  let owner: ParityUser;
  let host: string;

  let signingKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    signingKey = privateKey;
    const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256', use: 'sig' }] };
    parity = await openGatewayParity({
      githubOidcJwks: jwks,
      vars: { PRDM_TRUSTED_ORIGINS: 'https://app.example.test', PRDM_TEST_GITHUB_OIDC_JWKS: JSON.stringify(jwks) },
    });
    host = new URL(parity.env.publicUrl).host;
    org = await parity.organization();
    owner = await parity.user(org.id, 'owner');
  });
  afterAll(() => parity?.close());

  const sql = async (text: string, values: unknown[] = []) => (await parity.pg.ownerPool.query(text, values)).rows;

  async function onNode(method: 'GET' | 'POST', url: string, headers: Record<string, string>, body?: string): Promise<Answer> {
    const res = await parity.app.inject({ method, url, headers: { host, ...headers }, ...(body === undefined ? {} : { payload: body }) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, etag: (res.headers.etag as string | undefined) ?? null };
  }

  async function onRust(method: 'GET' | 'POST', url: string, headers: Record<string, string>, body?: string): Promise<Answer> {
    const res = await fetch(parity.base + url, { method, headers, body });
    const text = await res.text();
    return { status: res.status, body: res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : text || null, etag: res.headers.get('etag') };
  }

  const json = (headers: Record<string, string>) => ({ 'content-type': 'application/json', ...headers });

  /** The gateway refuses `body` with the status and the body Node does, without forwarding it. */
  async function refused(url: string, headers: Record<string, string>, body: string, status: number, node = { url, headers }) {
    const { host: _, ...own } = node.headers;
    const expected = await onNode('POST', node.url, own, body);
    const actual = await onRust('POST', url, headers, body);
    expect([body, actual.status, actual.body]).toEqual([body, expected.status, expected.body]);
    expect([body, actual.status]).toEqual([body, status]);
  }

  async function ciToken(project: Project, scopes: TokenScope[]) {
    const created = await createCiToken(parity.pg.appPool, { orgId: org.id, projectIds: [project.id], name: 'ci', scopes, createdBy: owner.id, expiresAt: new Date(Date.now() + HOUR_MS) });
    return { id: created.record.id, headers: { authorization: `Bearer ${created.token}` } };
  }

  async function personalToken(userId: string, scopes: TokenScope[], projectIds?: string[]) {
    const created = await createPersonalToken(parity.pg.appPool, { orgId: org.id, userId, name: 't', scopes, projectIds, expiresAt: new Date(Date.now() + HOUR_MS) });
    return { id: created.record.id, headers: { authorization: `Bearer ${created.token}` } };
  }

  const markdown = (id: string, type: string, fields: string, body = 'x') => `---\nid: ${id}\ntype: ${type}\ntitle: "T ${id}"\n${fields}\n---\n\n${body}\n`;

  /** A published document with one version. */
  async function publish(project: Project, id: string, kind: string, content: string, { origin = 'generated', at = '2026-01-01T00:00:00Z' } = {}) {
    const [doc] = await sql(
      `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
       VALUES ($1, $2, $3, $4, $3, $5, $6, 'published', $7, 'h') RETURNING id`,
      [org.id, project.id, id, kind, `docs/${id}.md`, origin, content],
    );
    await sql(
      `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, frontmatter, content_hash, contributors, created_at)
       VALUES ($1, $2, 1, 'engine_write', $3, '{}', 'h', '{}', $4)`,
      [org.id, doc.id, content, at],
    );
    return doc.id as string;
  }

  test('governance: the same answer, its ETag and who is refused', async () => {
    const project = await parity.project(org.id);
    await publish(project, 'SDD-001', 'SDD', markdown('SDD-001', 'SDD', 'status: active\nimpacts_paths: ["src/**"]'));
    const url = `/api/v1/projects/${project.graphProjectId}/governance`;
    const token = await ciToken(project, ['governance:read']);
    const [node, rust] = [await onNode('GET', url, token.headers), await onRust('GET', url, token.headers)];
    expect(rust).toEqual(node);
    expect(rust.status).toBe(200);
    expect(rust.body.documents).toHaveLength(1);
    const cached = { ...token.headers, 'if-none-match': rust.etag! };
    expect((await onRust('GET', url, cached)).status).toBe(304);

    const member = await parity.user(org.id);
    const other = await parity.project(org.id);
    for (const [headers, status] of [
      [{}, 401],
      [(await ciToken(project, ['reports:write'])).headers, 403],
      [{ ...token.headers, origin: 'https://evil.example.test' }, 403],
      [(await ciToken(other, ['governance:read'])).headers, 404],
      [(await personalToken(member.id, ['governance:read'])).headers, 404],
    ] as [Record<string, string>, number][]) {
      const [refusedNode, refusedRust] = [await onNode('GET', url, headers), await onRust('GET', url, headers)];
      expect([refusedNode.status, refusedRust.status]).toEqual([status, status]);
      expect(refusedRust.body).toEqual(refusedNode.body);
    }
  });

  test('policy documents: as of the first time each commit was seen', async () => {
    const project = await parity.project(org.id);
    await publish(project, 'SDD-001', 'SDD', markdown('SDD-001', 'SDD', 'status: active'), { at: '2026-01-01T00:00:00Z' });
    await publish(project, 'SDD-002', 'SDD', markdown('SDD-002', 'SDD', 'status: active'), { at: '2026-03-01T00:00:00Z' });
    await sql(`INSERT INTO commits (project_id, sha, org_id, trust, author, date, subject, first_seen_at) VALUES ($1, 'abcdef1', $2, 'preview', 'a', '2027-01-01', 's', '2026-02-01T00:00:00.123456Z')`, [project.id, org.id]);
    const url = `/api/v1/projects/${project.graphProjectId}/policy-docs`;
    const headers = json((await ciToken(project, ['governance:read'])).headers);
    const body = JSON.stringify({ shas: ['abcdef1', 'fffffff', 'abcdef1'] });
    const comparable = ({ status, body: answer }: Answer) => ({
      status,
      results: answer.results.map((r: any, i: number) => ({ sha: r.sha, at: i === 1 ? 'now' : r.evaluatedAt, documents: r.documents.map((d: any) => d.id).sort(), contents: r.documents.map((d: any) => d.content).sort() })),
    });
    expect(comparable(await onRust('POST', url, headers, body))).toEqual(comparable(await onNode('POST', url, headers, body)));
    for (const bad of ['{}', '{"shas":[]}', '{"shas":["xyz"]}', '{"shas":["abcdef1"],"x":1}', '[["abcdef1"]]']) {
      await refused(url, headers, bad, 400);
    }
    await refused(url, headers, '{', 500);
    await refused(url, { ...headers, 'content-type': 'text/plain' }, body, 400);
  });

  const HEAD = 'a'.repeat(40);

  /** A blueprint with a task, a baseline that covered its code and nothing reported yet. */
  async function governed(settings: Record<string, unknown> = {}) {
    const project = await parity.project(org.id);
    await sql('UPDATE projects SET settings = $2 WHERE id = $1', [project.id, JSON.stringify(settings)]);
    await publish(project, 'FR-001', 'FR', markdown('FR-001', 'FR', 'status: approved', '## Alcance\n\nx'));
    await publish(project, 'SDD-001', 'SDD', markdown('SDD-001', 'SDD', 'status: active\narchitects: [FR-001]\nimpacts_paths: ["src/**"]', '## Tareas\n\n- [ ] una'));
    await publish(project, 'WO-001', 'WO', markdown('WO-001', 'WO', 'status: pending\nimplements: [SDD-001]\nsource_task: s1'));
    await sql(`INSERT INTO project_baselines (project_id, org_id, baseline) VALUES ($1, $2, '{"version":1,"docs":{},"governs":{"SDD-001":{"src/a.ts":"${'0'.repeat(64)}"}}}')`, [project.id, org.id]);
    return project;
  }

  const report = (head = HEAD, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      schema_version: 1,
      client: { prdm_version: '0.2.0', hash_algo_version: 1 },
      branch: 'main',
      head_sha: head,
      docs_graph_version: '0',
      impacts_hashes: { 'SDD-001': 'b'.repeat(64) },
      governed: [{ blueprintId: 'SDD-001', refs: [{ key: 'src/a.ts', path: 'src/a.ts', symbol: null, hash: '1'.repeat(64) }] }],
      governed_warnings: [{ blueprintId: 'SDD-001', message: 'aviso "uno"' }],
      commits: [{ sha: head, parents: [], author: 'Ana', date: '2026-02-01T00:00:00.123456Z', subject: 'uno', refs: ['WO-001'], files: ['src/a.ts'] }],
      dirty: [],
      ...extra,
    });

  const reportUrl = (project: Project) => `/api/v1/projects/${project.graphProjectId}/code-reports`;
  const keyed = (headers: Record<string, string>, key: string) => json({ ...headers, 'idempotency-key': key });

  /** Everything a report may write, without ids or instants of the run. */
  async function written(project: Project) {
    const rows = async (text: string) => (await sql(text, [project.id])).map((row) => row.row);
    return {
      project: await rows('SELECT jsonb_build_array(graph_version, graph_dirty) AS row FROM projects WHERE id = $1'),
      documents: await rows('SELECT jsonb_build_array(doc_id, published_raw, pending_editable_patch) AS row FROM documents WHERE project_id = $1 ORDER BY doc_id'),
      commits: await rows(`SELECT to_jsonb(c) - 'project_id' - 'reporter_token_id' - 'first_seen_at' AS row FROM commits c WHERE project_id = $1 ORDER BY sha`),
      state: await rows(`SELECT to_jsonb(s) - 'project_id' - 'latest_baseline_reported_at' AS row FROM project_code_state s WHERE project_id = $1`),
      refs: await rows('SELECT jsonb_build_array(blueprint_id, ref_key, path, symbol, hash, hash_algo_version, head_sha) AS row FROM project_code_refs WHERE project_id = $1 ORDER BY blueprint_id, ref_key'),
      baseline: await rows('SELECT baseline AS row FROM project_baselines WHERE project_id = $1'),
      reports: await rows(`SELECT jsonb_build_array(idempotency_key, body_sha256, mode, head_sha, branch, result - 'reportId') AS row FROM code_reports WHERE project_id = $1 ORDER BY created_at`),
    };
  }

  const withoutId = ({ status, body }: Answer) => {
    const { reportId: _, ...rest } = body ?? {};
    return { status, body: rest };
  };

  test('a preview report: the same answer and rows, once per idempotency key', async () => {
    const [ofNode, ofRust] = [await governed(), await governed()];
    const [a, b] = [await ciToken(ofNode, ['reports:write']), await ciToken(ofRust, ['reports:write'])];
    const node = await onNode('POST', reportUrl(ofNode), keyed(a.headers, 'k1'), report());
    const rust = await onRust('POST', reportUrl(ofRust), keyed(b.headers, 'k1'), report());
    expect(withoutId(rust)).toEqual(withoutId(node));
    expect(rust.body.mode).toBe('preview');
    expect(rust.body.issues.length).toBeGreaterThan(0);
    expect(await written(ofRust)).toEqual(await written(ofNode));

    // The same key: the stored answer, by either server; another body is refused.
    expect((await onRust('POST', reportUrl(ofRust), keyed(b.headers, 'k1'), report())).body).toEqual(rust.body);
    expect((await onNode('POST', reportUrl(ofRust), keyed(b.headers, 'k1'), report())).body).toEqual(rust.body);
    const other = await onRust('POST', reportUrl(ofRust), keyed(b.headers, 'k1'), report('c'.repeat(40)));
    expect([other.status, other.body]).toEqual([422, { error: 'idempotency_mismatch' }]);

    const stale = report(HEAD, { docs_graph_version: '7' });
    expect(await onRust('POST', reportUrl(ofRust), keyed(b.headers, 'k2'), stale)).toEqual(await onNode('POST', reportUrl(ofNode), keyed(a.headers, 'k2'), stale));
    expect(await onRust('POST', reportUrl(ofRust), json(b.headers), report())).toEqual(await onNode('POST', reportUrl(ofNode), json(a.headers), report()));
    for (const bad of [report(HEAD, { extra: 1 }), report('XYZ'), report(HEAD, { dirty: [''] }), '{', report().replace('"symbol":null,', '')]) {
      await refused(reportUrl(ofRust), keyed(b.headers, 'k3'), bad, bad === '{' ? 500 : 400, { url: reportUrl(ofNode), headers: keyed(a.headers, 'k3') });
    }
    expect(await written(ofRust)).toEqual(await written(ofNode));
  });

  test('a preview never replaces what a baseline said of a commit, and 30 reports a minute per token', async () => {
    const project = await governed();
    await sql(`INSERT INTO commits (project_id, sha, org_id, trust, author, date, subject, branches) VALUES ($1, $2, $3, 'baseline', 'CI', '2026-01-01', 'verified', '{main}')`, [project.id, HEAD, org.id]);
    const token = await ciToken(project, ['reports:write']);
    expect((await onRust('POST', reportUrl(project), keyed(token.headers, 'k'), report())).status).toBe(200);
    expect((await sql('SELECT subject FROM commits WHERE project_id = $1', [project.id]))[0]!.subject).toBe('verified');
    for (let i = 1; i < 30; i += 1) expect((await onRust('POST', reportUrl(project), keyed(token.headers, 'k'), report())).status).toBe(200);
    const res = await fetch(parity.base + reportUrl(project), { method: 'POST', headers: keyed(token.headers, 'k'), body: report() });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  const settings = { default_branch: 'main', github_repository: 'acme/widgets', github_repository_id: 555, github_owner_id: 777, hash_algo_version: 1 };

  async function oidc(head: string, claims: Record<string, unknown> = {}, { key = signingKey, audience = parity.env.publicUrl, issuer = GITHUB_OIDC_ISSUER, issuedAt = 0, expires = 300 } = {}) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ repository_id: '555', repository_owner_id: '777', ref: 'refs/heads/main', event_name: 'push', sha: head, jti: crypto.randomUUID(), ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt(now + issuedAt)
      .setExpirationTime(now + expires)
      .sign(key);
  }

  const ci = (project: Project) => ciToken(project, ['reports:write', 'reports:baseline']);
  const attested = (headers: Record<string, string>, key: string, token: string) => ({ ...keyed(headers, key), 'x-prdm-github-oidc-token': token });

  test('a verified CI report on the default branch: baseline, and the same rows and graph flags', async () => {
    const [ofNode, ofRust] = [await governed(settings), await governed(settings)];
    const [a, b] = [await ci(ofNode), await ci(ofRust)];
    const node = await onNode('POST', reportUrl(ofNode), attested(a.headers, 'k1', await oidc(HEAD)), report());
    const jwt = await oidc(HEAD);
    const rust = await onRust('POST', reportUrl(ofRust), attested(b.headers, 'k1', jwt), report());
    expect(withoutId(rust)).toEqual(withoutId(node));
    expect(rust.body.mode).toBe('baseline');
    expect(await written(ofRust)).toEqual(await written(ofNode));

    // The same token again is a replay: preview.
    expect((await onRust('POST', reportUrl(ofRust), attested(b.headers, 'k2', jwt), report())).body.mode).toBe('preview');

    // A head that does not descend from the registered one needs an admin, once.
    const next = 'd'.repeat(40);
    const refused = await onRust('POST', reportUrl(ofRust), attested(b.headers, 'k3', await oidc(next)), report(next));
    expect([refused.status, refused.body]).toEqual([409, { error: 'force_push_requires_admin_override' }]);
    expect(refused.body).toEqual((await onNode('POST', reportUrl(ofNode), attested(a.headers, 'k3', await oidc(next)), report(next))).body);

    const overrides = `/api/app/organizations/${org.slug}/projects/${ofRust.slug}/code-reports/force-push-overrides`;
    const session = await mutationHeaders(parity.app, { host }, parity.env.publicUrl, owner.cookie);
    const { host: _, ...browser } = session;
    const granted = await onRust('POST', overrides, json({ ...browser, 'sec-fetch-site': 'same-origin' }), JSON.stringify({ headSha: next }));
    expect([granted.status, granted.body]).toEqual([200, { headSha: next }]);
    expect((await onRust('POST', reportUrl(ofRust), attested(b.headers, 'k4', await oidc(next)), report(next))).body.mode).toBe('baseline');
    expect(await sql('SELECT 1 FROM force_push_overrides WHERE project_id = $1', [ofRust.id])).toEqual([]);

    const nodeOverrides = overrides.replace(ofRust.slug, ofNode.slug);
    await onNode('POST', nodeOverrides, json(browser), JSON.stringify({ headSha: next }));
    const audit = (project: Project) =>
      sql(`SELECT actor_type, actor_id, action, target, metadata, ip FROM audit_log WHERE project_id = $1 AND action LIKE 'code_report.%'`, [project.id]);
    expect(await audit(ofRust)).toEqual(await audit(ofNode));
  });

  test('anything short of a proven push of this repository is only a preview, as in Node', async () => {
    const [ofNode, ofRust] = [await governed(settings), await governed(settings)];
    const [a, b] = [await ci(ofNode), await ci(ofRust)];
    const stranger = (await generateKeyPair('RS256')).privateKey;
    const cases: [string, () => Promise<string>][] = [
      ['signature', () => oidc(HEAD, {}, { key: stranger })],
      ['audience', () => oidc(HEAD, {}, { audience: 'https://other.example.test' })],
      ['issuer', () => oidc(HEAD, {}, { issuer: 'https://evil.example.test' })],
      ['expired', () => oidc(HEAD, {}, { issuedAt: -600, expires: -300 })],
      ['issued in the future', () => oidc(HEAD, {}, { issuedAt: 600, expires: 900 })],
      ['repository', () => oidc(HEAD, { repository_id: '556' })],
      ['owner', () => oidc(HEAD, { repository_owner_id: '778' })],
      ['ref', () => oidc(HEAD, { ref: 'refs/heads/feature' })],
      ['event', () => oidc(HEAD, { event_name: 'pull_request' })],
      ['sha', () => oidc('e'.repeat(40))],
      ['jti', () => oidc(HEAD, { jti: '' })],
      ['not a token', async () => 'x.y.z'],
    ];
    for (const [name, token] of cases) {
      const node = await onNode('POST', reportUrl(ofNode), attested(a.headers, name, await token()), report());
      const rust = await onRust('POST', reportUrl(ofRust), attested(b.headers, name, await token()), report());
      expect([name, rust.body.mode, node.body.mode]).toEqual([name, 'preview', 'preview']);
    }
    expect((await written(ofRust)).state).toEqual([]);
  });

  test('a project with a work order open in an editor is left to Node', async () => {
    const project = await governed(settings);
    await sql(`UPDATE documents SET origin = 'collab' WHERE project_id = $1 AND doc_id = 'WO-001'`, [project.id]);
    const token = await ci(project);
    const jwt = await oidc(HEAD);
    expect((await onRust('POST', reportUrl(project), attested(token.headers, 'k', jwt), report())).status).toBe(FORWARDED);
    // Nothing was spent: Node accepts that same token.
    expect((await onNode('POST', reportUrl(project), attested(token.headers, 'k', jwt), report())).body.mode).toBe('baseline');
  });

  test('acknowledging drift, with a session or a CI token: the same report, documents, baseline and audit', async () => {
    const [ofNode, ofRust] = [await governed(), await governed()];
    for (const project of [ofNode, ofRust]) {
      await publish(project, 'WO-002', 'WO', markdown('WO-002', 'WO', `status: done\nimplements: [SDD-001]\nsource_task: s2\nblueprint_hashes: {SDD-001: "${'0'.repeat(64)}"}`));
    }
    const url = (project: Project) => `/api/v1/projects/${project.graphProjectId}/drift/acknowledge`;
    const [a, b] = [await ci(ofNode), await ci(ofRust)];
    const byToken = JSON.stringify({ target: 'WO-002', reason: 'revisado' });
    // A reason the audit refuses is refused before the commit: nothing is written.
    const untouched = await written(ofRust);
    expect((await onRust('POST', url(ofRust), json(b.headers), JSON.stringify({ target: 'WO-002', reason: 'Bearer abc' }))).status).toBe(500);
    expect(await written(ofRust)).toEqual(untouched);
    const node = await onNode('POST', url(ofNode), json(a.headers), byToken);
    const rust = await onRust('POST', url(ofRust), json(b.headers), byToken);
    expect(rust).toEqual(node);
    expect(rust.status).toBe(200);
    expect(await written(ofRust)).toEqual(await written(ofNode));

    const session = (project: Project) => `/api/app/organizations/${org.slug}/projects/${project.slug}/drift/acknowledge`;
    const { host: _, ...browser } = await mutationHeaders(parity.app, { host }, parity.env.publicUrl, owner.cookie);
    const all = JSON.stringify({ target: 'all' });
    const nodeAll = await onNode('POST', session(ofNode), json(browser), all);
    const rustAll = await onRust('POST', session(ofRust), json({ ...browser, 'sec-fetch-site': 'same-origin' }), all);
    expect(rustAll).toEqual(nodeAll);
    expect(await written(ofRust)).toEqual(await written(ofNode));

    const audit = (project: Project) => sql(`SELECT actor_type, action, target, metadata, ip FROM audit_log WHERE project_id = $1 ORDER BY created_at`, [project.id]);
    expect(await audit(ofRust)).toEqual(await audit(ofNode));
    expect(await audit(ofRust)).toHaveLength(2);

    const viewer = await parity.user(org.id);
    await parity.projectRole(ofRust, viewer.id, 'viewer');
    const { host: __, ...asViewer } = await mutationHeaders(parity.app, { host }, parity.env.publicUrl, viewer.cookie);
    expect((await onRust('POST', session(ofRust), json({ ...asViewer, 'sec-fetch-site': 'same-origin' }), all)).status).toBe(403);
    expect((await onRust('POST', url(ofRust), json((await ciToken(ofRust, ['reports:write'])).headers), byToken)).status).toBe(403);
    // What does not fit is refused; nothing is written.
    for (const bad of [{ target: 'all' }, { target: 'x', reason: 'r' }, { target: 'all', reason: '' }, [], null]) {
      await refused(url(ofRust), json(b.headers), JSON.stringify(bad), 400, { url: url(ofNode), headers: json(a.headers) });
    }
    // Keys the schema does not know are dropped, as `z.object` does.
    const extra = JSON.stringify({ target: 'WO-002', reason: 'otra vez', extra: 1 });
    expect(await onRust('POST', url(ofRust), json(b.headers), extra)).toEqual(await onNode('POST', url(ofNode), json(a.headers), extra));
    await sql(`UPDATE documents SET origin = 'collab' WHERE project_id = $1 AND doc_id = 'WO-002'`, [ofRust.id]);
    expect((await onRust('POST', url(ofRust), json(b.headers), byToken)).status).toBe(FORWARDED);
  });

  /** SDD-001 declares a path only others touch, and its own work touched a file it does not declare. */
  async function drifted() {
    const project = await parity.project(org.id);
    const blueprint = (id: string, paths: string[]) => publish(project, id, 'SDD', markdown(id, 'SDD', `status: active\narchitects: [FR-001]\nimpacts_paths: ${JSON.stringify(paths)}`, '## Tareas\n\n- [ ] una'));
    const order = (id: string, of: string) => publish(project, id, 'WO', markdown(id, 'WO', `status: pending\nimplements: [${of}]\nsource_task: s`));
    await blueprint('SDD-001', ['src/**', 'shared/x.ts', 'unused.ts']);
    await blueprint('SDD-002', ['shared/x.ts', 'lib/owned.ts']);
    await order('WO-001', 'SDD-001');
    await order('WO-002', 'SDD-002');
    const commits: [string, string, string[]][] = [['1', 'WO-001', ['src/a.ts', 'docs/new.md', 'lib/owned.ts']], ['2', 'WO-002', ['shared/x.ts']], ['3', 'WO-002', ['shared/x.ts']], ['4', 'WO-002', ['shared/x.ts']]];
    for (const [digit, wo, files] of commits) {
      await sql(`INSERT INTO commits (project_id, sha, org_id, trust, author, date, subject, refs, files) VALUES ($1, $2, $3, 'preview', 'a', '2026-02-01', 's', $4, $5)`, [project.id, digit.repeat(40), org.id, [wo], files]);
    }
    const token = await ci(project);
    const issues = [{ kind: 'code_out_of_sync', severity: 'error', nodeId: 'SDD-001', target: 'shared/x.ts', message: 'm' }];
    await sql(`INSERT INTO code_reports (project_id, org_id, token_id, idempotency_key, body_sha256, mode, head_sha, result) VALUES ($1, $2, $3, 'k', 'h', 'baseline', 'abcdef1', $4)`, [project.id, org.id, token.id, JSON.stringify({ mode: 'baseline', reportId: crypto.randomUUID(), headSha: 'abcdef1', issues, hasBlockingIssues: true })]);
    return project;
  }

  test('impacts_paths: the same suggestion, and applying it leaves the same document and audit', async () => {
    const [ofNode, ofRust] = [await drifted(), await drifted()];
    const base = (project: Project, id: string) => `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${id}/impacts-paths`;
    const node = await onNode('GET', `${base(ofNode, 'SDD-001')}/drift`, { cookie: owner.cookie });
    const rust = await onRust('GET', `${base(ofRust, 'SDD-001')}/drift`, { cookie: owner.cookie });
    expect(rust.body).toEqual(node.body);
    expect(rust.body.drift.suggestedAdditions).toEqual(['docs/new.md']);
    expect(rust.body.narrowing.suggestedRemovals).toHaveLength(1);
    for (const id of ['SDD-009', 'WO-001']) {
      expect((await onRust('GET', `${base(ofRust, id)}/drift`, { cookie: owner.cookie })).body).toEqual((await onNode('GET', `${base(ofNode, id)}/drift`, { cookie: owner.cookie })).body);
    }

    const { host: _, ...browser } = await mutationHeaders(parity.app, { host }, parity.env.publicUrl, owner.cookie);
    const headers = json({ ...browser, 'sec-fetch-site': 'same-origin' });
    const input = { expectedSuggestion: ['docs/new.md'], expectedRemovals: ['shared/x.ts'], reason: ' del CI ' };
    for (const stale of [{ ...input, expectedSuggestion: [] }, { ...input, expectedRemovals: [] }]) {
      const refused = await onRust('POST', `${base(ofRust, 'SDD-001')}/sync`, headers, JSON.stringify(stale));
      expect(refused).toEqual(await onNode('POST', `${base(ofNode, 'SDD-001')}/sync`, json(browser), JSON.stringify(stale)));
      expect(refused.status).toBe(409);
    }
    const applied = await onRust('POST', `${base(ofRust, 'SDD-001')}/sync`, headers, JSON.stringify(input));
    expect(applied).toEqual(await onNode('POST', `${base(ofNode, 'SDD-001')}/sync`, json(browser), JSON.stringify(input)));
    expect(applied.status).toBe(200);
    expect(await written(ofRust)).toEqual(await written(ofNode));
    const audit = (project: Project) => sql(`SELECT actor_type, actor_id, action, target, metadata, ip FROM audit_log WHERE project_id = $1`, [project.id]);
    expect(await audit(ofRust)).toEqual(await audit(ofNode));
    expect(await audit(ofRust)).toHaveLength(1);

    for (const bad of [{ expectedSuggestion: 'x', reason: 'r' }, { expectedSuggestion: [''], reason: 'r' }, { expectedSuggestion: [], reason: '  ' }, { expectedSuggestion: [], expectedRemovals: null, reason: 'r' }]) {
      await refused(`${base(ofRust, 'SDD-001')}/sync`, headers, JSON.stringify(bad), 400, { url: `${base(ofNode, 'SDD-001')}/sync`, headers: json(browser) });
    }
    // Without removals and with a key of more, both are taken as they are.
    await refused(`${base(ofRust, 'SDD-001')}/sync`, headers, JSON.stringify({ expectedSuggestion: [], reason: 'r', extra: 1 }), 409, { url: `${base(ofNode, 'SDD-001')}/sync`, headers: json(browser) });

    await sql(`UPDATE documents SET origin = 'collab' WHERE project_id = $1 AND doc_id = 'SDD-002'`, [ofRust.id]);
    expect((await onRust('POST', `${base(ofRust, 'SDD-002')}/sync`, headers, JSON.stringify(input))).status).toBe(FORWARDED);
  });

  const PRDM_YAML = (id: string, extra = '') => `version: 1\nproject:\n  id: ${id}\n  name: Imported\n${extra}`;

  const imported = () => {
    const doc = (kind: string, folder: string, fields: string) => ({ sourcePath: `docs/${folder}/${kind}-007-x.md`, content: markdown(`${kind}-007`, kind, fields) });
    return [
      doc('FR', 'fr', 'status: approved'),
      doc('SDD', 'sdd', 'status: active\narchitects: [FR-007]\nimpacts_paths: ["src/**"]\ncreated_at: 2026-01-02'),
      doc('WO', 'work-orders', `status: done\nimplements: [SDD-007]\nsource_task: s\nresolved_by: [abcdef1, abcdef2]\nblueprint_hashes: {SDD-007: "${'0'.repeat(64)}"}`),
    ];
  };

  async function importedRows(project: Project) {
    const rows = async (text: string) => (await sql(text, [project.id])).map((row) => row.row);
    return {
      documents: await rows(`SELECT jsonb_build_array(d.doc_id, d.kind, d.title, d.source_path, d.origin, d.workflow_state, d.published_raw, d.published_content_hash, d.created_by, v.id = d.published_version_id, v.version_no, v.reason, v.rendered_markdown, v.frontmatter, v.content_hash, v.contributors, v.created_by) AS row FROM documents d JOIN document_versions v ON v.document_id = d.id WHERE d.project_id = $1 ORDER BY d.doc_id`),
      counters: await rows('SELECT jsonb_build_array(kind, last_seq) AS row FROM id_counters WHERE project_id = $1 ORDER BY kind'),
      commits: await rows(`SELECT to_jsonb(c) - 'project_id' - 'date' - 'first_seen_at' AS row FROM commits c WHERE project_id = $1 ORDER BY sha`),
      project: await rows('SELECT jsonb_build_array(settings, graph_version, graph_dirty) AS row FROM projects WHERE id = $1'),
      baseline: await rows('SELECT baseline AS row FROM project_baselines WHERE project_id = $1'),
      audit: await rows(`SELECT jsonb_build_array(actor_type, actor_id, action, metadata, ip) AS row FROM audit_log WHERE project_id = $1`),
    };
  }

  test('import: the same documents, counters, commits, settings, baseline and audit', async () => {
    const [ofNode, ofRust] = [await parity.project(org.id), await parity.project(org.id)];
    for (const project of [ofNode, ofRust]) await sql(`UPDATE projects SET settings = '{"default_branch":"trunk"}' WHERE id = $1`, [project.id]);
    const token = await personalToken(owner.id, ['import:write']);
    const url = (project: Project) => `/api/v1/projects/${project.graphProjectId}/import`;
    const request = (project: Project, extra: Record<string, unknown> = {}) =>
      JSON.stringify({
        schema_version: 1,
        prdmYaml: PRDM_YAML(project.graphProjectId, `lifecycle:\n  grandfathered:\n    - { id: FR-007, hash: "${'a'.repeat(64)}" }\n`),
        documents: imported(),
        baselineJson: '{"version":1,"docs":{"a":"b"},"governs":{"SDD-007":{"src/a.ts":null}},"other":1}',
        ...extra,
      });

    const member = await parity.user(org.id);
    for (const [headers, status] of [
      [(await personalToken(member.id, ['import:write'])).headers, 404],
      [(await personalToken(owner.id, ['mcp:read'])).headers, 403],
    ] as [Record<string, string>, number][]) {
      const refused = await onRust('POST', url(ofRust), json(headers), request(ofRust));
      expect(refused).toEqual(await onNode('POST', url(ofRust), json(headers), request(ofRust)));
      expect(refused.status).toBe(status);
    }
    const [first] = imported();
    for (const bad of [
      { prdmYaml: 'version: 2' },
      { prdmYaml: '[1]' },
      { prdmYaml: 'version: 1\nproject: { id: x, name: "" }\ngit: { max_commits: 0.5, enforce_refs: 1 }\nextra: 1\n' },
      { prdmYaml: PRDM_YAML(ofRust.graphProjectId, 'ignore: &a [x]\n') },
      { baselineJson: 'nope' },
      { schema_version: 2 },
      { prdmYaml: PRDM_YAML(ofRust.graphProjectId, 'password: x\n') },
      { prdmYaml: PRDM_YAML(ofRust.graphProjectId, 'folders:\n  FR: ../fr\n') },
      { documents: [{ ...first!, sourcePath: 'docs/sdd/FR-007.md' }] },
      { documents: [{ ...first!, sourcePath: 'docs/fr/../FR-007.md' }] },
      { documents: [first, first] },
      { documents: [{ sourcePath: 'docs/fr/x.md', content: 'no frontmatter' }] },
      { baselineJson: '[1,{},{}]' },
    ]) {
      // A token of its own each: ten imports a minute.
      const headers = json((await personalToken(owner.id, ['import:write'])).headers);
      await refused(url(ofRust), headers, request(ofRust, bad), 400, { url: url(ofNode), headers });
    }
    expect((await importedRows(ofRust)).documents).toEqual([]);

    const node = await onNode('POST', url(ofNode), json(token.headers), request(ofNode));
    const rust = await onRust('POST', url(ofRust), json(token.headers), request(ofRust));
    expect(rust).toEqual(node);
    expect(rust.status).toBe(200);
    expect(await importedRows(ofRust)).toEqual(await importedRows(ofNode));
    // Published to the graph, not only stored.
    expect((await importedRows(ofRust)).project[0].slice(1)).toEqual([1, false]);
    await refused(url(ofRust), json(token.headers), request(ofRust), 409);
  });
});
