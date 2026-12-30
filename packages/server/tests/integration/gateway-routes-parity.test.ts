/**
 * WO-1364 (SDD-183): with `PRDM_GATEWAY_ROUTES=1` the Rust gateway answers the MCP methods, tools and routes of the
 * app that it left to this server. It has no upstream here, so whatever it answers comes from Rust.
 */
import { createHash } from 'node:crypto';
import { createPersonalToken, createTenantDb, type TokenScope } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore } from '../../src/design/store.js';
import { resolvePgProjectEngine } from '../../src/engine/resolve-pg-project-engine.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { publishGraph, seedDerived } from '../helpers/derived-fixture.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Project = Awaited<ReturnType<GatewayParity['project']>>;
type Side = 'node' | 'rust';

const VARS = { PRDM_GATEWAY_ROUTES: '1' };

/**
 * Ids of rows, times, hashes and fence suffixes differ between two runs. So do the search scores of twin projects:
 * the full-text index of each graph counts what was rewritten in it.
 */
const normalized = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+(Z|\+00:00)/g, '<time>')
      .replace(/\b[0-9a-f]{64}\b/g, '<hash>')
      .replace(/context_bundle_[0-9a-f]{8}/g, 'context_bundle_<x>')
      .replace(/design_data_[0-9a-f]{8}/g, 'design_data_<x>')
      .replace(/"score":[0-9.]+/g, '"score":0'),
  ) as unknown;

describe.skipIf(!GATEWAY_BIN)('gateway parity: MCP without this server', () => {
  let parity: GatewayParity;
  let node: string;
  let project: Project;
  let headers: Record<string, string>;
  let writeOnly: Record<string, string>;

  beforeAll(async () => {
    parity = await openGatewayParity({ vars: VARS });
    node = await parity.app.listen({ port: 0, host: '127.0.0.1' });
    const org = await parity.organization();
    project = await parity.project(org.id);
    const owner = (await parity.user(org.id, 'owner')).id;
    const token = async (scopes: TokenScope[]) => ({
      authorization: `Bearer ${(await createPersonalToken(parity.pg.appPool, { orgId: org.id, userId: owner, name: 't', scopes, expiresAt: new Date(Date.now() + 3_600_000) })).token}`,
    });
    headers = await token(['mcp:read']);
    writeOnly = await token(['mcp:write']);
    await seedDerived(parity, org, project, owner);
  });
  afterAll(() => parity?.close());

  async function post(base: string, path: string, body: unknown, as: Record<string, string>) {
    const res = await fetch(base + path, { method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...as }, body: JSON.stringify(body) });
    const text = await res.text();
    const data = text.split('\n').find((line) => line.startsWith('data: {'))?.slice(6) ?? text;
    return { status: res.status, body: data === '' ? '' : (JSON.parse(data) as unknown) };
  }

  /** Both answer the same; a JSON text inside is compared as data. */
  async function same(method: string, params?: unknown, path = `/mcp/${project.graphProjectId}`, as = headers) {
    const message = { jsonrpc: '2.0', ...(method.startsWith('notifications/') ? {} : { id: 1 }), method, ...(params === undefined ? {} : { params }) };
    const [expected, actual] = [await post(node, path, message, as), await post(parity.base, path, message, as)];
    // A JSON text, alone or fenced inside the prompt, is compared as data.
    const parsed = (text: string): unknown => {
      if (text.startsWith('{')) return JSON.parse(text) as unknown;
      const fenced = /^([\s\S]*\n<(context_bundle_\w+)>\n)([\s\S]*)\n<\/\2>$/.exec(text);
      return fenced ? [fenced[1], JSON.parse(fenced[3]!) as unknown] : text;
    };
    const data = (value: unknown): unknown => JSON.parse(JSON.stringify(value), (key, v: unknown) => (key === 'text' && typeof v === 'string' ? parsed(v) : v)) as unknown;
    expect([method, params, actual.status]).toEqual([method, params, expected.status]);
    expect([method, params, normalized(data(actual.body))]).toEqual([method, params, normalized(data(expected.body))]);
    return actual.body as { result?: Record<string, unknown>; error?: unknown };
  }

  test('the handshake, the lists and the methods that are refused', async () => {
    for (const path of ['/mcp', `/mcp/${project.graphProjectId}`]) {
      for (const protocolVersion of ['2025-06-18', '1999-01-01']) await same('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'c', version: '1' } }, path);
      await same('notifications/initialized', undefined, path);
      await same('ping', undefined, path);
      await same('tools/list', undefined, path);
      for (const method of ['GET', 'DELETE']) {
        const [expected, actual] = [await fetch(node + path, { method, headers }), await fetch(parity.base + path, { method, headers })];
        expect([actual.status, await actual.json()]).toEqual([expected.status, await expected.json()]);
      }
    }
    await same('resources/list');
    await same('resources/templates/list');
    await same('prompts/list');
  });

  /** JSON with its keys in order: two servers may write them in another. */
  const canonical = (value: unknown): string =>
    JSON.stringify(value, (key, v: unknown) => {
      if (key === 'text' && typeof v === 'string' && v.startsWith('{')) return canonical(JSON.parse(v) as unknown);
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v;
    });

  /** The raw request on both: status and every message of the answer, whatever their order. */
  async function sameRaw(body: unknown, sent: Record<string, string> = {}, as = headers, path = `/mcp/${project.graphProjectId}`) {
    const raw = async (base: string) => {
      const res = await fetch(base + path, { method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...as, ...sent }, body: typeof body === 'string' ? body : JSON.stringify(body) });
      const text = await res.text();
      const events = text.split('\n').filter((line) => line.startsWith('data: {')).map((line) => line.slice(6));
      const messages = (events.length > 0 ? events : [text]).map((one) => (one.startsWith('{') ? (JSON.parse(one) as unknown) : one));
      return [res.status, normalized(messages.map(canonical).sort())];
    };
    const expected = await raw(node);
    expect([body, sent, path, ...(await raw(parity.base))]).toEqual([body, sent, path, ...expected]);
  }

  test('what the transport refuses, and batches', async () => {
    const ping = (id: unknown = 1) => ({ jsonrpc: '2.0', id, method: 'ping' });
    for (const path of ['/mcp', `/mcp/${project.graphProjectId}`]) {
      await sameRaw(ping(), {}, {}, path);
      await sameRaw({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, {}, path);
      await sameRaw('not json', {}, headers, path);
      await sameRaw(ping(), { accept: 'application/json' }, headers, path);
      await sameRaw(ping(), { 'content-type': 'text/plain' }, headers, path);
      await sameRaw(ping(), { 'mcp-protocol-version': '1999-01-01' }, headers, path);
      await sameRaw({ jsonrpc: '1.0', id: 1, method: 'ping' }, {}, headers, path);
      await sameRaw({ ...ping(), extra: 1 }, {}, headers, path);
      await sameRaw(ping(1.5), {}, headers, path);
      await sameRaw([ping(1), ping('b'), { jsonrpc: '2.0', method: 'notifications/initialized' }], {}, headers, path);
      await sameRaw([{ jsonrpc: '2.0', method: 'notifications/initialized' }], {}, headers, path);
      await sameRaw([], {}, headers, path);
      await sameRaw({ jsonrpc: '2.0', id: 3, result: {} }, {}, headers, path);
      await sameRaw([ping(1), { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } }], {}, headers, path);
      await sameRaw(Array.from({ length: 101 }, (_, id) => ping(id)), {}, headers, path);
      for (const method of ['logging/setLevel', 'sampling/createMessage', 'resources/subscribe', 'nada', 'tools/call/x']) await sameRaw({ jsonrpc: '2.0', id: 1, method }, {}, headers, path);
    }
    await sameRaw({ jsonrpc: '2.0', id: 1, method: 'resources/list' }, {}, headers, '/mcp');
    for (const uri of ['prdm://templates/NADA', 'graph://node/nope', 'prdm://nada']) await sameRaw({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri } });
    for (const params of [{ name: 'nada' }, { name: 'implement_work_order', arguments: { id: 'x' } }, { name: 'implement_work_order', arguments: {} }]) await sameRaw({ jsonrpc: '2.0', id: 1, method: 'prompts/get', params });
  });

  test('tool arguments and scopes that are refused', async () => {
    const tool = (name: string, args?: unknown, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, ...(args === undefined ? {} : { arguments: args }) } });
    for (const [name, args] of [
      ['nada', {}], ['get_node', undefined], ['get_node', { id: 'nope' }], ['get_node', { id: 7 }], ['search_nodes', { query: '', label: 'x', limit: 0 }],
      ['search_nodes', { query: 'a', limit: 1.5 }], ['search_nodes', { query: 'a', limit: 101 }], ['get_feature_tree', { format: null }], ['list_work_orders', { status: 'x', blueprint_id: 'y' }],
      ['get_drift_report', { limit: '1', offset: -1 }], ['triage_feedback', {}], ['get_design', { design_id: 'x', revision: 0 }], ['claim_work_order', {}],
      ['link_feedback', { id: 'FB-001', informs: ['x', 2], root: 1 }], ['close_feedback', { id: 'FB-001', reason: 'x', resolved_by: Array(21).fill('a') }],
    ] as [string, unknown][]) await sameRaw(tool(name, args));
    await sameRaw(tool('get_node', { id: 'PRD-001' }), {}, writeOnly);
    await sameRaw(tool('claim_work_order', { id: 'WO-001', assignee: 'agent:a' }));
    await sameRaw(tool('list_projects', {}), {}, writeOnly, '/mcp');
    await sameRaw(tool('get_node', { id: 'PRD-001' }), {}, headers, '/mcp');
    await sameRaw([tool('get_node', { id: 'PRD-001' }, 1), tool('nada', {}, 2), tool('get_node', {}, 3)]);
  });

  test('resources and the prompt, with their scope', async () => {
    for (const uri of ['prdm://project', 'prdm://templates/PRD', 'graph://node/PRD-001', 'graph://node/PRD-999']) await same('resources/read', { uri });
    for (const id of ['WO-001', 'WO-999']) await same('prompts/get', { name: 'implement_work_order', arguments: { id } });
    await same('resources/read', { uri: 'prdm://project' }, undefined, writeOnly);
  });

  test('the context of an order whose feature has designs, over MCP and in the app', async () => {
    const owner = await parity.user(project.orgId, 'owner');
    const designs = createTenantDb(parity.pg.appPool).forOrg(project.orgId).designs;
    const written = async (title: string) => {
      const { id } = await designs.create({ projectId: project.id, title, kind: 'web_prototype', createdBy: owner.id });
      await createDesignStore(parity.pg.appPool, project.orgId).writeFile(id, { path: 'index.html', content: '<p>x</p>', expectedVersion: null }, { createdBy: owner.id, origin: 'agent', summary: 'inicio' });
      await parity.pg.ownerPool.query("UPDATE design_projects SET document_id = (SELECT id FROM documents WHERE project_id = $2 AND doc_id = 'PRD-001') WHERE id = $1", [id, project.id]);
      return id;
    };
    const approved = await written('Panel <aprobado>');
    await written('Borrador');
    await parity.pg.ownerPool.query(
      `WITH document AS (SELECT id, org_id FROM documents WHERE project_id = $1 AND doc_id = 'PRD-001'),
       version AS (INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, content_hash) SELECT org_id, id, 7, 'import', 'x', 'h' FROM document RETURNING id, document_id),
       published AS (UPDATE documents SET published_version_id = version.id FROM version WHERE documents.id = version.document_id)
       INSERT INTO design_pins (org_id, project_id, document_id, document_version_id, design_id, revision, tokens_css, pinned_by)
       SELECT d.org_id, $1, d.id, v.id, $2, 1, '', $3 FROM document d JOIN version v ON v.document_id = d.id`,
      [project.id, approved, owner.id],
    );

    const answer = await same('tools/call', { name: 'get_work_order_context', arguments: { id: 'WO-001' } });
    expect(JSON.stringify(answer.result)).toContain('sin versión aprobada');
    expect(answer.result).not.toHaveProperty('structuredContent');

    const slug = (await parity.pg.ownerPool.query<{ slug: string }>('SELECT slug FROM organization WHERE id = $1', [project.orgId])).rows[0]!.slug;
    const url = `/api/app/organizations/${slug}/projects/${project.slug}/work-orders/WO-001/context`;
    const was = await parity.app.inject({ method: 'GET', url, headers: { host: new URL(parity.env.publicUrl).host, cookie: owner.cookie } });
    const is = await fetch(parity.base + url, { headers: { cookie: owner.cookie } });
    expect([is.status, was.statusCode]).toEqual([200, 200]);
    expect(normalized(await is.json())).toEqual(normalized(was.json()));
  });

  test('the tools that were left', async () => {
    const tool = (name: string, args: Record<string, unknown>) => same('tools/call', { name, arguments: args });
    await tool('get_project', {});
    for (const id of ['WO-001', 'WO-003', 'WO-999']) await tool('get_work_order_context', { id });
    for (const text of ['Ñandú búsqueda de grafos', 'sobre PRD-001 y otra cosa', 'zzz']) await tool('triage_feedback', { text });
    for (const blueprint_id of ['SDD-001', 'SDD-999']) await tool('get_impacts_paths_drift', { blueprint_id });
  });
});

const doc = (id: string, fields: string[], body = '## Resumen\n') => ['---', `id: ${id}`, `type: ${id.split('-')[0]}`, `title: ${id}`, ...fields, 'created_at: 2026-01-01', '---', '', body, ''].join('\n');

describe.skipIf(!GATEWAY_BIN)('gateway parity: the routes that were left', () => {
  let parity: GatewayParity;
  let orgSlug: string;
  let twins: Record<Side, Project>;
  let owner: ParityUser;
  let viewer: ParityUser;
  let host: string;

  const url = (side: Side, path: string) => `/api/app/organizations/${orgSlug}/projects/${twins[side].slug}/${path}`;

  beforeAll(async () => {
    parity = await openGatewayParity({ vars: VARS });
    host = new URL(parity.env.publicUrl).host;
    const org = await parity.organization();
    orgSlug = org.slug;
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    await parity.pg.ownerPool.query('INSERT INTO user_profile (user_id, handle) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [owner.id, 'ana']);
    twins = { node: await parity.project(org.id), rust: await parity.project(org.id) };
    const documents = [
      doc('BC-001', ['status: approved']),
      doc('PRD-001', ['status: approved', 'justified_by: [BC-001]'], '## Resumen\nBúsqueda de grafos.\n'),
      doc('SDD-001', ['status: active', 'architects: [PRD-001]', 'impacts_paths: [src/**]']),
      ...['WO-001', 'WO-002'].map((id) => doc(id, ['status: pending', 'implements: [SDD-001]'])),
      doc('WO-003', ['status: done', 'implements: [SDD-001]']),
      ...['FB-001', 'FB-002'].map((id) => doc(id, ['status: new', 'informs: [PRD-001]'])),
      doc('FB-003', ['status: dismissed']),
    ];
    for (const project of Object.values(twins)) {
      await parity.projectRole(project, viewer.id, 'viewer');
      for (const markdown of documents) {
        const id = /^id: (.+)$/m.exec(markdown)![1]!;
        await parity.pg.ownerPool.query(
          `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
           VALUES ($1, $2, $3::text, $4::document_kind, $3::text, $5, 'generated', 'published', $6, $7)`,
          [project.orgId, project.id, id, id.split('-')[0], `docs/${id}.md`, markdown, createHash('sha256').update(markdown).digest('hex')],
        );
      }
      await publishGraph(parity, project);
      // The counter of FB ids follows the documents, as a write of the platform would leave it.
      const record = (await createTenantDb(parity.pg.appPool).forOrg(project.orgId).forProject(project.id).get())!;
      await resolvePgProjectEngine(parity.pg.appPool, parity.graphDb, project.orgId, record).refresh();
    }
  });
  afterAll(() => parity?.close());

  async function send(side: Side, method: 'GET' | 'POST', path: string, body: unknown, user: ParityUser) {
    const sent: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, user.cookie)), 'user-agent': 'parity' };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) sent['content-type'] = 'application/json';
    if (side === 'node') {
      const res = await parity.app.inject({ method, url: url(side, path), headers: sent, payload });
      return { status: res.statusCode, body: res.json() as unknown };
    }
    const res = await fetch(parity.base + url(side, path), { method, headers: { ...sent, 'sec-fetch-site': 'same-origin' }, body: payload });
    return { status: res.status, body: (await res.json()) as unknown };
  }

  async function both(method: 'GET' | 'POST', path: string, body?: unknown, status = 200, user = owner) {
    const [node, rust] = [await send('node', method, path, body, user), await send('rust', method, path, body, user)];
    expect([path, body, node.status, rust.status]).toEqual([path, body, status, status]);
    expect([path, body, normalized(rust.body)]).toEqual([path, body, normalized(node.body)]);
    return rust.body;
  }

  async function written(side: Side) {
    const query = async (sql: string) => (await parity.pg.ownerPool.query(sql, [twins[side].id])).rows as unknown[];
    return normalized({
      documents: await query('SELECT doc_id, source_path, published_raw FROM documents WHERE project_id = $1 ORDER BY doc_id'),
      audit: await query('SELECT actor_type, actor_id, action, target, metadata, user_agent FROM audit_log WHERE project_id = $1 ORDER BY action, target, metadata::text'),
    });
  }

  test('work orders in batch: applied, refused one by one and refused whole', async () => {
    await both('POST', 'work-orders/batch', { action: 'claim', ids: ['WO-001', 'WO-003', 'WO-999', 'PRD-001', 'x'] });
    await both('POST', 'work-orders/batch', { action: 'claim', ids: ['WO-002'], assignee: 'dev:otra-persona' }, 403);
    await both('POST', 'work-orders/batch', { action: 'archive', ids: ['WO-002'] }, 400);
    await both('POST', 'work-orders/batch', { action: 'archive', ids: ['WO-002', 'WO-003'], category: 'descartada', reason: ' no va ' });
    await both('POST', 'work-orders/batch', { action: 'claim', ids: ['WO-002'] }, 403, viewer);
    expect(await written('rust')).toEqual(await written('node'));
  });

  test('feedback: submitted and dismissed', async () => {
    await both('POST', 'feedback', { text: 'La búsqueda de grafos falla en PRD-001', source: 'soporte' });
    await both('POST', 'feedback', { text: '', source: 'soporte' }, 400);
    await both('POST', 'feedback/FB-001/dismiss', { reason: 'no aplica' });
    await both('POST', 'feedback/FB-002/dismiss', {});
    await both('POST', 'feedback/FB-003/dismiss', {}, 409);
    await both('POST', 'feedback/FB-999/dismiss', {}, 404);
    await both('POST', 'feedback/FB-001/dismiss', {}, 403, viewer);
    expect(await written('rust')).toEqual(await written('node'));
  });

  test('media and the CSRF token', async () => {
    await parity.same(url('rust', 'media'), { cookie: owner.cookie, status: 200 });
    const issued = await fetch(`${parity.base}/api/app/csrf-token`);
    const { token } = (await issued.json()) as { token: string };
    const cookie = issued.headers.getSetCookie()[0]!.split(';')[0]!;
    // A token of the gateway is one this server takes.
    const accepted = await parity.app.inject({ method: 'POST', url: url('node', 'feedback'), headers: { host, origin: parity.env.publicUrl, cookie: `${owner.cookie}; ${cookie}`, 'x-csrf-token': token, 'content-type': 'application/json' }, payload: '{"text":"hola","source":"x"}' });
    expect(accepted.statusCode).toBe(200);
  });
});
