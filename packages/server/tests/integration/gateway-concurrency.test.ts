/**
 * WO-1323 (SDD-178): this server and the Rust gateway write the same project at the same time, as during the
 * migration. No write is lost, no id is given twice and one work order is claimed once.
 */
import { createHash } from 'node:crypto';
import { createPersonalToken } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

const CALLS = 16;

describe.skipIf(!GATEWAY_BIN)('gateway and this server writing one project at once', () => {
  let parity: GatewayParity;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let sides: string[];
  let token: string;
  /** Requests this server got, and those the test sent to it: the difference is what the gateway forwarded. */
  let onNode = 0;
  let sentToNode = 0;

  async function publish(docId: string, markdown: string): Promise<void> {
    await parity.pg.ownerPool.query(
      `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
       VALUES ($1, $2, $3::text, split_part($3::text, '-', 1)::document_kind, $3::text, 'docs/x/' || $3::text || '.md', 'generated', 'published', $4, $5)`,
      [project.orgId, project.id, docId, markdown, createHash('sha256').update(markdown).digest('hex')],
    );
  }

  /** A tool call on one of the two servers; `side` alternates between them. */
  async function call(side: number, name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }> {
    if (side % 2 === 0) sentToNode += 1;
    const res = await fetch(`${sides[side % 2]}/mcp/${project.graphProjectId}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const body = await res.text();
    expect([name, res.status]).toEqual([name, 200]);
    const json = res.headers.get('content-type')!.startsWith('text/event-stream') ? body.split('\n').find((line) => line.startsWith('data: {'))!.slice(6) : body;
    return (JSON.parse(json) as { result: { isError?: boolean; structuredContent?: Record<string, unknown> } }).result;
  }

  const many = (name: string, args: (n: number) => Record<string, unknown>) => Promise.all(Array.from({ length: CALLS }, (_, n) => call(n, name, args(n))));

  beforeAll(async () => {
    parity = await openGatewayParity({ upstream: true });
    // `upstream` already listens; its address is the gateway's upstream.
    sides = [`http://127.0.0.1:${(parity.app.server.address() as { port: number }).port}`, parity.base];
    parity.app.server.on('request', () => (onNode += 1));
    const org = await parity.organization();
    project = await parity.project(org.id);
    const owner = await parity.user(org.id, 'owner');
    await parity.pg.ownerPool.query(`INSERT INTO user_profile (user_id, handle) VALUES ($1, 'dueno') ON CONFLICT (user_id) DO UPDATE SET handle = 'dueno'`, [owner.id]);
    token = (await createPersonalToken(parity.pg.appPool, { orgId: org.id, userId: owner.id, name: 'c', scopes: ['mcp:read', 'mcp:write'], expiresAt: new Date(Date.now() + 3_600_000) })).token;
    await publish('FB-001', '---\nid: FB-001\ntype: FB\ntitle: Origen\nstatus: triaged\nsource: web\nroot: true\ncreated_at: 2026-01-01\n---\n\nAlgo\n');
    await publish('PRD-001', '---\nid: PRD-001\ntype: PRD\ntitle: Producto\nstatus: approved\njustified_by: [FB-001]\ncreated_at: 2026-01-01\n---\n\nObjetivo\n');
    await publish('SDD-001', '---\nid: SDD-001\ntype: SDD\ntitle: Diseño\nstatus: active\narchitects: [PRD-001]\nimpacts_paths: [src/a.ts]\ncreated_at: 2026-01-01\n---\n\n## Tareas\n\n- [ ] Una\n');
    await parity.pg.ownerPool.query(`INSERT INTO id_counters (org_id, project_id, kind, last_seq) VALUES ($1, $2, 'FB', 1), ($1, $2, 'PRD', 1)`, [project.orgId, project.id]);
  });
  afterAll(() => parity?.close());

  test('nothing is lost, repeated or done twice', async () => {
    const feedback = await many('submit_feedback', (n) => ({ text: `Pedido número ${n}`, source: 'mcp' }));
    const drafts = await many('create_document', (n) => ({ kind: 'BC', title: `Caso ${n}` }));
    const tasks = await many('add_blueprint_task', (n) => ({ blueprint_id: 'SDD-001', task: `Tarea ${n}` }));
    expect([...feedback, ...drafts, ...tasks].filter((result) => result.isError)).toEqual([]);
    expect(new Set(feedback.map((result) => result.structuredContent!.id)).size).toBe(CALLS);
    expect(new Set(drafts.map((result) => (result.structuredContent!.document as { docId: string }).docId)).size).toBe(CALLS);

    const { rows } = await parity.pg.ownerPool.query<{ published_raw: string }>(`SELECT published_raw FROM documents WHERE project_id = $1 AND doc_id = 'SDD-001'`, [project.id]);
    for (let n = 0; n < CALLS; n += 1) expect(rows[0]!.published_raw).toContain(`- [ ] Tarea ${n}\n`);

    // The gateway did its half itself. (A claim it would refuse is Node's to answer, so those are forwarded.)
    expect(onNode).toBe(sentToNode);

    expect((await call(0, 'generate_work_orders', { blueprint_id: 'SDD-001' })).isError).toBeFalsy();
    const claims = await many('claim_work_order', (n) => ({ id: 'WO-001', assignee: `agent:a${n}` }));
    expect(claims.filter((result) => !result.isError)).toHaveLength(1);
    const audited = await parity.pg.ownerPool.query(`SELECT count(*)::int AS n FROM audit_log WHERE project_id = $1 AND action = 'mcp.claim_work_order'`, [project.id]);
    expect(audited.rows).toEqual([{ n: 1 }]);
    const calls = await parity.pg.ownerPool.query(`SELECT count(*)::int AS n FROM audit_log WHERE project_id = $1 AND action = 'mcp.tool_call'`, [project.id]);
    expect(calls.rows).toEqual([{ n: CALLS * 4 + 1 }]);

    // The graph the last writer left holds every document.
    const flags = await parity.pg.ownerPool.query(`SELECT graph_dirty FROM projects WHERE id = $1`, [project.id]);
    expect(flags.rows).toEqual([{ graph_dirty: false }]);
    const graph = await parity.graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` }).fullGraph();
    const refs = new Set(graph.nodes.map((node) => node.ref));
    for (const result of feedback) expect(refs).toContain(result.structuredContent!.id);
    expect([...refs].filter((ref) => ref.startsWith('WO-'))).toHaveLength(CALLS + 1);
  });
});
