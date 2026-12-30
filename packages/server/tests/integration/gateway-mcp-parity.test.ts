/**
 * WO-1319, WO-1320 (SDD-178 phase 3): the Rust gateway answers the MCP tools it owns (`list_projects` and the
 * reads of a project) as this server does, refusals, rate limit and audit included, and forwards everything else
 * unchanged.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createCiToken, createPersonalToken, createTenantDb, type TokenScope } from '@prdm/db';
import { PRDM_INSTRUCTIONS } from '@prdm/mcp/lib';
import { createDesignStore } from '../../src/design/store.js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolvePgProjectEngine } from '../../src/engine/resolve-pg-project-engine.js';
import { publishGraph, seedDerived } from '../helpers/derived-fixture.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

const HOUR_MS = 60 * 60 * 1000;
const COMPARED = ['content-type', 'content-security-policy', 'x-content-type-options', 'referrer-policy'];
const MCP_HEADERS = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };

const call = (name = 'list_projects', extra: Record<string, unknown> = { arguments: {} }) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, ...extra } });

/** The JSON-RPC message of an SSE answer, or the body as it is. */
function message(body: string, type: string | null): unknown {
  if (type?.startsWith('text/event-stream')) return JSON.parse(body.split('\n').find((line) => line.startsWith('data: {'))!.slice(6));
  return type?.startsWith('application/json') ? JSON.parse(body) : body;
}

async function post(url: string, body: unknown, headers: Record<string, string>) {
  const res = await fetch(url, { method: 'POST', headers: { ...MCP_HEADERS, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const type = res.headers.get('content-type');
  return { status: res.status, headers: res.headers, body: message(await res.text(), type) };
}

async function personalToken(parity: GatewayParity, orgId: string, userId: string, scopes: TokenScope[] = ['mcp:read'], projectIds?: string[]) {
  const created = await createPersonalToken(parity.pg.appPool, { orgId, userId, name: 't', scopes, projectIds, expiresAt: new Date(Date.now() + HOUR_MS) });
  return { id: created.record.id, headers: { authorization: `Bearer ${created.token}` } };
}

describe.skipIf(!GATEWAY_BIN)('gateway parity: MCP, what the gateway owns', () => {
  let parity: GatewayParity;
  let node: string;
  let org: Awaited<ReturnType<GatewayParity['organization']>>;
  let first: Awaited<ReturnType<GatewayParity['project']>>;
  let owner: string;
  let member: string;
  beforeAll(async () => {
    parity = await openGatewayParity({ vars: { PRDM_GATEWAY_DESIGN: '1' } });
    node = await parity.app.listen({ port: 0, host: '127.0.0.1' });
    org = await parity.organization();
    first = await parity.project(org.id);
    await parity.project(org.id);
    await parity.project((await parity.organization()).id);
    owner = (await parity.user(org.id, 'owner')).id;
    member = (await parity.user(org.id)).id;
    await parity.projectRole(first, member, 'viewer');
  });
  afterAll(() => parity?.close());

  /** The same request on both; `status` is what both must answer. */
  async function same(body: unknown, headers: Record<string, string>, status: number): Promise<unknown> {
    const expected = await post(`${node}/mcp`, body, headers);
    const actual = await post(`${parity.base}/mcp`, body, headers);
    expect([expected.status, actual.status]).toEqual([status, status]);
    expect(actual.body).toEqual(expected.body);
    // Node writes a tool's answer past Fastify, without its headers; only refusals are compared header by header.
    if (status !== 200) {
      const pick = (h: Headers) => COMPARED.map((name) => h.get(name)?.replace(/'nonce-[^']+'/, "'nonce-*'"));
      expect(pick(actual.headers)).toEqual(pick(expected.headers));
    }
    return actual.body;
  }

  test('list_projects: what each token and role sees', async () => {
    for (const userId of [owner, member]) {
      await same(call(), (await personalToken(parity, org.id, userId)).headers, 200);
      await same(call(), (await personalToken(parity, org.id, userId, ['mcp:read'], [first.id])).headers, 200);
    }
    const { headers } = await personalToken(parity, org.id, owner);
    const listed = (await same(call('list_projects', {}), headers, 200)) as { result: { structuredContent: { projects: unknown[] } } };
    expect(listed.result.structuredContent.projects).toHaveLength(2);
    await same(call('list_projects', { arguments: { extra: 1 }, _meta: { progressToken: 7 } }), { ...headers, 'mcp-protocol-version': '2025-06-18' }, 200);
  });

  test('refusals: token, origin, CI token, membership, scope and size', async () => {
    const { headers } = await personalToken(parity, org.id, member);
    await same(call(), {}, 401);
    await same(call(), { authorization: 'Bearer prdm_pat_nope' }, 401);
    await same(call(), { ...headers, cookie: 'a=1' }, 401);
    await same(call(), { ...headers, origin: 'https://evil.example.test' }, 403);
    const ci = await createCiToken(parity.pg.appPool, { orgId: org.id, projectIds: [first.id], name: 'ci', scopes: ['governance:read'], createdBy: owner, expiresAt: new Date(Date.now() + HOUR_MS) });
    await same(call(), { authorization: `Bearer ${ci.token}` }, 403);
    const gone = (await parity.user(org.id)).id;
    const orphan = await personalToken(parity, org.id, gone);
    await parity.pg.ownerPool.query('DELETE FROM "member" WHERE "userId" = $1', [gone]);
    await same(call(), orphan.headers, 404);
    await same(call(), (await personalToken(parity, org.id, member, ['mcp:write'])).headers, 200);
    await same(JSON.stringify({ ...call(), pad: 'x'.repeat(1024 * 1024) }), headers, 413);
  });

  test('each call is audited as Node audits it', async () => {
    const token = await personalToken(parity, org.id, owner);
    await post(`${node}/mcp`, call(), token.headers);
    await post(`${parity.base}/mcp`, call(), token.headers);
    const { rows } = await parity.pg.ownerPool.query('SELECT org_id, project_id, actor_type, actor_id, action, target, metadata, ip, user_agent FROM audit_log WHERE actor_id = $1', [token.id]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(rows[0]);
  });

  test('120 calls a minute per token', async () => {
    const { headers } = await personalToken(parity, org.id, member);
    for (const url of [`${node}/mcp`, `${parity.base}/mcp`]) {
      for (let i = 0; i < 120; i += 1) expect((await post(url, call(), headers)).body).not.toHaveProperty('result.isError');
    }
    expect(await same(call(), headers, 200)).toHaveProperty('result.structuredContent.error', 'rate_limited');
  });

  test('everything else is forwarded, without the gateway looking at the token', async () => {
    const forwarded: [string, unknown, Record<string, string>?][] = [
      ['/mcp', call('get_project')],
      ['/mcp', [call()]],
      ['/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
      ['/mcp', { jsonrpc: '2.0', id: 1, method: 'resources/list' }],
      ['/mcp', { jsonrpc: '2.0', id: 1, method: 'prompts/list' }],
      ['/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }],
      ['/mcp', 'not json'],
      ['/mcp', call(), { accept: 'application/json' }],
      ['/mcp', call(), { 'mcp-protocol-version': '1999-01-01' }],
      [`/mcp/${first.graphProjectId}`, call()],
    ];
    // Nobody listens on the upstream: 502 means the gateway did not take it.
    for (const [path, body, headers] of forwarded) expect([path, body, (await post(parity.base + path, body, headers ?? {})).status]).toEqual([path, body, 502]);
    for (const method of ['GET', 'DELETE']) expect((await fetch(`${parity.base}/mcp`, { method })).status).toBe(502);
  });
});

describe.skipIf(!GATEWAY_BIN)('gateway parity: MCP through the gateway', () => {
  let parity: GatewayParity;
  beforeAll(async () => {
    parity = await openGatewayParity({ upstream: true });
  });
  afterAll(() => parity?.close());

  test('the SDK client works on both routes, whoever answers', async () => {
    const org = await parity.organization();
    const project = await parity.project(org.id);
    const { headers } = await personalToken(parity, org.id, (await parity.user(org.id, 'owner')).id);
    for (const path of ['/mcp', `/mcp/${project.graphProjectId}`]) {
      const client = new Client({ name: 'test', version: '0.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(parity.base + path), { requestInit: { headers } }));
      expect(client.getInstructions()).toBe(PRDM_INSTRUCTIONS);
      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
      if (path === '/mcp') expect((await client.callTool({ name: 'list_projects', arguments: {} })).structuredContent).toMatchObject({ projects: [{ id: project.graphProjectId }] });
      else expect((await client.callTool({ name: 'list_work_orders', arguments: {} })).isError).toBeFalsy();
      await client.close();
    }
  });
});

describe.skipIf(!GATEWAY_BIN)('gateway parity: MCP, the reads of a project', () => {
  let parity: GatewayParity;
  let node: string;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let empty: Awaited<ReturnType<GatewayParity['project']>>;
  let headers: Record<string, string>;
  let tokenId: string;
  let member: Record<string, string>;
  beforeAll(async () => {
    parity = await openGatewayParity({ vars: { PRDM_GATEWAY_DESIGN: '1' } });
    node = await parity.app.listen({ port: 0, host: '127.0.0.1' });
    const org = await parity.organization();
    project = await parity.project(org.id);
    empty = await parity.project(org.id);
    const owner = (await parity.user(org.id, 'owner')).id;
    ({ headers, id: tokenId } = await personalToken(parity, org.id, owner));
    member = (await personalToken(parity, org.id, (await parity.user(org.id)).id)).headers;
    await seedDerived(parity, org, project, owner);
    await parity.pg.ownerPool.query(
      `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, content_hash)
       SELECT org_id, id, 1, 'import', 'cuerpo del borrador', 'h' FROM documents WHERE project_id = $1 AND doc_id = 'PRD-003'`,
      [project.id],
    );
  });
  afterAll(() => parity?.close());

  type Answer = { result: { content: { text: string }[]; structuredContent?: unknown; isError?: boolean } };

  /** Both answer the same; the text is compared as data when it is JSON. */
  async function sameRead(name: string, args: Record<string, unknown>, of = project, as = headers): Promise<Answer['result']> {
    const body = call(name, { arguments: args });
    const [expected, actual] = [await post(`${node}/mcp/${of.graphProjectId}`, body, as), await post(`${parity.base}/mcp/${of.graphProjectId}`, body, as)];
    expect([name, args, actual.status]).toEqual([name, args, expected.status]);
    const data = (answer: unknown) => {
      const { result } = answer as Partial<Answer>;
      if (!result) return answer;
      // The tag of a fence is random on each server.
      const content = result.content.map(({ text }) => (text.startsWith('{') ? (JSON.parse(text) as unknown) : text.replace(/design_data_[0-9a-f]{8}/g, 'design_data')));
      return { ...result, content };
    };
    expect([name, args, data(actual.body)]).toEqual([name, args, data(expected.body)]);
    return (actual.body as Answer).result;
  }

  test('nodes, search, trees and work orders', async () => {
    for (const id of ['BC-001', 'PRD-001', 'PRD-002', 'PRD-003', 'FR-001', 'SDD-001', 'WO-001', 'FB-001', 'PRD-999']) {
      await sameRead('get_node', { id });
    }
    await sameRead('search_nodes', { query: 'búsqueda' });
    await sameRead('search_nodes', { query: 'búsqueda', label: 'Feature', limit: 1 });
    await sameRead('search_nodes', { query: 'de' });
    for (const format of ['text', 'json', 'mermaid']) {
      await sameRead('get_feature_tree', { format });
      await sameRead('get_feature_branch', { id: 'PRD-001', format });
    }
    await sameRead('get_feature_branch', { id: 'PRD-999' });
    for (const args of [{}, { status: 'done' }, { blueprint_id: 'SDD-001', status: 'pending' }, { blueprint_id: 'SDD-999' }]) await sameRead('list_work_orders', args);
    await sameRead('list_work_orders', {}, empty);
  });

  test('metrics and closure readiness', async () => {
    await sameRead('get_metrics', {});
    await sameRead('get_metrics', {}, empty);
    await sameRead('get_closure_readiness', { feature_id: 'PRD-001' });
  });

  test('the design system of the project, without a design', async () => {
    await sameRead('read_design_system', {});
    await sameRead('read_design_system', { component: 'button' });
  });

  test('a read publishes the graph a write left behind', async () => {
    await parity.pg.ownerPool.query(`UPDATE documents SET published_raw = replace(published_raw, 'title: Suelta búsqueda', 'title: Renombrada') WHERE project_id = $1`, [project.id]);
    await parity.pg.ownerPool.query('UPDATE projects SET graph_dirty = true, graph_version = graph_version + 1 WHERE id = $1', [project.id]);
    const answer = await post(`${parity.base}/mcp/${project.graphProjectId}`, call('get_node', { arguments: { id: 'PRD-002' } }), headers);
    expect(answer.body).toMatchObject({ result: { structuredContent: { node: { title: 'Renombrada' } } } });
    await publishGraph(parity, project);
  });

  test('the stored drift report, cut to fit', async () => {
    expect((await sameRead('get_drift_report', {}, empty)).structuredContent).toEqual({ hasReport: false });
    const record = (await createTenantDb(parity.pg.appPool).forOrg(project.orgId).forProject(project.id).get())!;
    await resolvePgProjectEngine(parity.pg.appPool, parity.graphDb, project.orgId, record).refresh();
    for (const args of [{}, { severity: 'error', limit: 2, offset: 1 }, { kind: 'broken_link' }]) await sameRead('get_drift_report', args);
    const issues = Array.from({ length: 60 }, (_, at) => ({ kind: 'broken_link', severity: 'error', nodeId: `PRD-${String(at).padStart(3, '0')}`, message: 'x'.repeat(2000) }));
    await parity.pg.ownerPool.query('UPDATE project_code_state SET last_report = $2 WHERE project_id = $1', [
      project.id,
      JSON.stringify({ documents: 60, errors: [], issues, governed: [], workOrderUpdates: [], baselineWritten: true, hasBlockingIssues: true }),
    ]);
    const cut = (await sameRead('get_drift_report', { limit: 50 })).structuredContent as { issues: { items: unknown[]; truncated: boolean } };
    expect(cut.issues.truncated).toBe(true);
    expect(cut.issues.items.length).toBeLessThan(50);
  });

  test('a project the user cannot see, audit, and what stays with Node', async () => {
    await sameRead('get_metrics', {}, project, member);
    await sameRead('get_metrics', {}, { ...project, graphProjectId: 'prj_0000000000000000' });
    await parity.pg.ownerPool.query('DELETE FROM audit_log WHERE actor_id = $1', [tokenId]);
    await sameRead('list_work_orders', {});
    const { rows } = await parity.pg.ownerPool.query('SELECT org_id, project_id, actor_type, action, target, metadata FROM audit_log WHERE actor_id = $1', [tokenId]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(rows[0]);
    for (const body of [call('get_node', { arguments: { id: 'nope' } }), call('get_work_order_context', { arguments: { id: 'WO-001' } }), call('claim_work_order', { arguments: { id: 'WO-003' } })]) {
      expect((await post(`${parity.base}/mcp/${project.graphProjectId}`, body, headers)).status).toBe(502);
    }
  });
});

describe.skipIf(!GATEWAY_BIN)('gateway parity: MCP, what the design tools refuse', () => {
  let parity: GatewayParity;
  let node: string;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let owner: Record<string, string>;
  let viewer: Record<string, string>;
  let designId: string;
  let busyId: string;
  beforeAll(async () => {
    // Without `PRDM_GATEWAY_DESIGN`: the gateway that serves every route serves these tools too.
    parity = await openGatewayParity({ vars: { PRDM_GATEWAY_ROUTES: '1' } });
    node = await parity.app.listen({ port: 0, host: '127.0.0.1' });
    const org = await parity.organization();
    project = await parity.project(org.id);
    const author = (await parity.user(org.id, 'owner')).id;
    const member = (await parity.user(org.id)).id;
    await parity.projectRole(project, member, 'viewer');
    owner = (await personalToken(parity, org.id, author, ['mcp:read', 'mcp:write'])).headers;
    viewer = (await personalToken(parity, org.id, member, ['mcp:read', 'mcp:write'])).headers;
    const repos = createTenantDb(parity.pg.appPool).forOrg(org.id);
    const make = async (title: string) => (await repos.designs.create({ projectId: project.id, title, kind: 'web_prototype', createdBy: author })).id;
    designId = await make('Pantalla');
    busyId = await make('Ocupada');
    await createDesignStore(parity.pg.appPool, org.id).writeFile(designId, { path: 'index.html', content: '<p>uno uno</p>', expectedVersion: null }, { createdBy: author, origin: 'agent', summary: 's' });
    await repos.jobs.createWithinLimit({ designId: busyId, request: {}, requestedBy: author }, { since: new Date(0), max: 100 });
  });
  afterAll(() => parity?.close());

  /** Refused alike: the same status and result. */
  async function refused(name: string, args: Record<string, unknown>, headers = owner): Promise<void> {
    const body = call(name, { arguments: args });
    const url = `/mcp/${project.graphProjectId}`;
    const [expected, actual] = [await post(node + url, body, headers), await post(parity.base + url, body, headers)];
    expect([name, args, actual.status, actual.body]).toEqual([name, args, expected.status, expected.body]);
    expect(actual.body).toMatchObject({ result: { isError: true } });
  }

  test('what is not there, who may not, and what the store refuses', async () => {
    const missing = '00000000-0000-4000-8000-000000000009';
    const file = { design_id: designId, path: 'index.html' };
    await refused('list_designs', { document_id: 'PRD-999' });
    await refused('get_design', { design_id: missing });
    await refused('get_design', { design_id: designId, revision: 99 });
    await refused('read_design_file', { design_id: missing, path: 'index.html' });
    await refused('read_design_file', { design_id: designId, path: 'nope.html' });
    await refused('read_design_file', { ...file, revision: 99 });
    await refused('read_design_file', { design_id: designId, path: '../x.html' });
    await refused('read_design_system', { design_id: designId });
    await refused('read_design_system', { revision: 1 });
    await refused('read_design_system', { component: 'no-existe' });
    await refused('diff_design', { design_id: designId, from_revision: 99 });
    await refused('diff_design', { design_id: missing, from_revision: 1 });
    await refused('list_design_comments', { design_id: missing });
    await refused('validate_design', { design_id: missing });
    await refused('load_design_skill', { skill: 'nope' });
    await refused('load_design_skill', { skill: 'image-generation' });
    await refused('read_design_skill_file', { skill: 'nope', path: 'seed.html' });
    await refused('read_design_skill_file', { skill: 'deck', path: 'nope.md' });
    await refused('read_design_skill_file', { skill: 'deck', path: 'seed.html', page: 99 });
    await refused('create_design', { title: '   ', kind: 'landing' });
    await refused('create_design', { title: 'x', kind: 'landing', document_id: 'PRD-999' });
    await refused('create_design', { title: 'x', kind: 'landing' }, viewer);
    await refused('write_design_file', { design_id: missing, path: 'index.html', content: 'x', expected_version: null });
    await refused('write_design_file', { ...file, content: 'x', expected_version: null });
    await refused('write_design_file', { ...file, content: 'x', expected_version: 9 });
    await refused('write_design_file', { design_id: busyId, path: 'index.html', content: 'x', expected_version: null });
    await refused('patch_design_file', { ...file, expected_version: 1, expected_text: 'nada', replacement: 'x' });
    await refused('patch_design_file', { ...file, expected_version: 1, expected_text: 'uno', replacement: 'x' });
    await refused('patch_design_file', { design_id: designId, path: 'nope.html', expected_version: 1, expected_text: 'uno', replacement: 'x' });
  });
});
