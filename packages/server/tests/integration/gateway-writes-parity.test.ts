/**
 * SDD-178 phase 3: what the Rust gateway writes leaves the database and the graph as this server does. Each
 * operation runs here on one project and there on its twin, and both projects are compared. The gateway has
 * no upstream, so a 502 is a request it left to Node without writing.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Project = Awaited<ReturnType<GatewayParity['project']>>;
type Side = 'node' | 'rust';

/** Ids of rows, times and the hashes of contents that hold times differ between the two runs. */
function normalized(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+(Z|\+00:00)/g, '<time>')
      .replace(/\b[0-9a-f]{64}\b/g, '<hash>'),
  ) as unknown;
}

describe.skipIf(!GATEWAY_BIN)('gateway parity: writes', () => {
  let parity: GatewayParity;
  let orgSlug: string;
  let twins: Record<Side, Project>;
  let owner: ParityUser;
  let viewer: ParityUser;
  let host: string;

  const url = (side: Side, path: string) => `/api/app/organizations/${orgSlug}/projects/${twins[side].slug}/${path}`;

  async function send(side: Side, method: 'GET' | 'POST', path: string, body?: unknown, user: ParityUser = owner) {
    const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, user.cookie)), 'user-agent': 'parity' };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers['content-type'] = 'application/json';
    if (side === 'node') {
      const res = await parity.app.inject({ method, url: url(side, path), headers, payload });
      return { status: res.statusCode, body: res.json() as unknown };
    }
    const res = await fetch(parity.base + url(side, path), { method, headers: { ...headers, 'sec-fetch-site': 'same-origin' }, body: payload });
    const text = await res.text();
    return { status: res.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  }

  /** The same request on both, answered alike. Returns what the gateway answered. */
  async function both(method: 'GET' | 'POST', path: string, body?: unknown, status = 200, user?: ParityUser): Promise<unknown> {
    const node = await send('node', method, path, body, user);
    const rust = await send('rust', method, path, body, user);
    expect([path, node.status, node.body]).toEqual([path, status, expect.anything()]);
    expect([path, rust.status]).toEqual([path, status]);
    expect(normalized(rust.body)).toEqual(normalized(node.body));
    return rust.body;
  }

  /** The gateway leaves it to Node, and writes nothing. */
  async function left(path: string, body?: unknown, user?: ParityUser): Promise<void> {
    const before = await state('rust');
    expect([path, (await send('rust', 'POST', path, body, user)).status]).toEqual([path, 502]);
    expect(await state('rust')).toEqual(before);
  }

  async function rows(sql: string, side: Side): Promise<unknown[]> {
    return (await parity.pg.ownerPool.query(sql, [twins[side].id])).rows as unknown[];
  }

  async function state(side: Side) {
    const project = twins[side];
    const documents = await rows(
      `SELECT doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash, pending_editable_patch, created_by,
              (SELECT version_no FROM document_versions v WHERE v.id = d.published_version_id) AS published_version
       FROM documents d WHERE project_id = $1 ORDER BY doc_id`,
      side,
    );
    for (const row of documents as { published_raw: string | null; published_content_hash: string | null }[]) {
      if (row.published_raw !== null) expect(row.published_content_hash).toBe(createHash('sha256').update(row.published_raw).digest('hex'));
    }
    const versions = await rows(
      `SELECT d.doc_id, v.version_no, v.reason, v.rendered_markdown, v.frontmatter, v.contributors, v.created_by
       FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.project_id = $1 ORDER BY d.doc_id, v.version_no`,
      side,
    );
    const audit = await rows(`SELECT actor_type, actor_id, action, target, metadata, ip, user_agent FROM audit_log WHERE project_id = $1 ORDER BY created_at, target`, side);
    const counters = await rows(`SELECT kind, last_seq FROM id_counters WHERE project_id = $1 ORDER BY kind`, side);
    const flags = await rows(`SELECT graph_dirty, graph_version FROM projects WHERE id = $1`, side);
    const store = parity.graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` });
    const graph = await store.fullGraph();
    const byRef = <T>(list: T[]) => [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const orders = (await store.listWorkOrders()).map(({ id, status, title }) => ({ id, status, title }));
    return normalized({ documents, versions, audit, counters, flags, nodes: byRef(graph.nodes), edges: byRef(graph.edges), orders });
  }

  async function same(): Promise<void> {
    expect(await state('rust')).toEqual(await state('node'));
  }

  beforeAll(async () => {
    parity = await openGatewayParity();
    host = new URL(parity.env.publicUrl).host;
    const org = await parity.organization();
    orgSlug = org.slug;
    twins = { node: await parity.project(org.id), rust: await parity.project(org.id) };
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    for (const project of Object.values(twins)) await parity.projectRole(project, viewer.id, 'viewer');
  });
  afterAll(() => parity?.close());

  test('create document', async () => {
    await both('POST', 'documents', { kind: 'BC', title: 'Caso «ñ»: "uno"', ignored: true });
    await both('POST', 'documents', { kind: 'PRD', title: 'Con cadena', fields: { justified_by: ['BC-001'] } });
    await both('POST', 'documents', { kind: 'FB', title: 'Opinión' });
    await both('POST', 'documents', { kind: 'BC', title: 'no' }, 403, viewer);
    await same();
    for (const body of [{ kind: 'WO', title: 'x' }, { kind: 'BC', title: '' }, { kind: 'BC', title: 'x', fields: null }, { kind: 'SDD', title: 'x', fields: { justified_by: ['BC-001'] } }, { kind: 'PRD', title: 'x', fields: { justified_by: ['BC-999'] } }]) {
      await left('documents', body);
    }
  });
});
