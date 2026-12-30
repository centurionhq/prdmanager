/**
 * WO-1319 (SDD-178 phase 3): the Rust gateway answers the MCP tools it owns (`list_projects`) as this server
 * does, refusals, rate limit and audit included, and forwards everything else unchanged.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createCiToken, createPersonalToken, type TokenScope } from '@prdm/db';
import { PRDM_INSTRUCTIONS } from '@prdm/mcp/lib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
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
    parity = await openGatewayParity();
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
