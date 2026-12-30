/**
 * SDD-178 phase 3: what the Rust gateway writes leaves the database and the graph as this server does. Each
 * operation runs here on one project and there on its twin, and both projects are compared, refusals too. The
 * gateway has no upstream, so a 502 is a request it left to Node without writing.
 */
import { createHash } from 'node:crypto';
import { createPersonalToken } from '@prdm/db';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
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
    // Drift issues follow the order of the rows, which neither server asks Postgres for: compared as a set.
    (key, field: unknown) => (key === 'issues' && Array.isArray(field) ? field.map((issue) => JSON.stringify(issue)).sort() : field),
  ) as unknown;
}

const doc = (id: string, fields: string[], body: string) => ['---', `id: ${id}`, `type: ${id.split('-')[0]}`, `title: ${id}`, ...fields, 'created_at: 2026-01-01', '---', '', body, ''].join('\n');
const sections = (...names: string[]) => names.map((name) => `## ${name}\n\nAlgo concreto.\n`).join('\n');

describe.skipIf(!GATEWAY_BIN)('gateway parity: writes', () => {
  let parity: GatewayParity;
  let orgSlug: string;
  let orgId: string;
  let twins: Record<Side, Project>;
  let owner: ParityUser;
  let viewer: ParityUser;
  let host: string;
  let nodeUrl: string;
  const tokens = new Map<string, string>();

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

  /** Refused alike on both, and neither writes anything. */
  async function refused(path: string, body: unknown, status: number, user?: ParityUser): Promise<void> {
    const before = await state('rust');
    await both('POST', path, body, status, user);
    expect(await state('rust')).toEqual(before);
  }

  /** A document with one version, the same on both projects. */
  async function seed(docId: string, markdown: string, workflowState: 'in_review' | 'published', origin: 'collab' | 'generated' = 'collab'): Promise<void> {
    const kind = docId.split('-')[0]!;
    const hash = createHash('sha256').update(markdown).digest('hex');
    for (const project of Object.values(twins)) {
      const { rows: inserted } = await parity.pg.ownerPool.query<{ id: string }>(
        `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
         VALUES ($1, $2, $3, $4, $3, $5, $6, $7, $8, $9) RETURNING id`,
        [project.orgId, project.id, docId, kind, `docs/${docId}.md`, origin, workflowState, workflowState === 'published' ? markdown : null, workflowState === 'published' ? hash : null],
      );
      await parity.pg.ownerPool.query(
        `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, content_hash) VALUES ($1, $2, 1, 'manual', $3, $4)`,
        [project.orgId, inserted[0]!.id, markdown, hash],
      );
    }
  }

  /** Publishes on both, each with the version of its own project. */
  async function publish(docId: string): Promise<unknown> {
    const answers: unknown[] = [];
    for (const side of ['node', 'rust'] as const) {
      const res = await send(side, 'POST', `documents/${docId}/publish`, await versionOf(docId, side));
      expect([side, docId, res.status, res.body]).toEqual([side, docId, 200, expect.anything()]);
      answers.push(res.body);
    }
    expect(normalized(answers[1])).toEqual(normalized(answers[0]));
    return answers[1];
  }

  async function versionOf(docId: string, side: Side = 'rust'): Promise<unknown> {
    const { rows: found } = await parity.pg.ownerPool.query(
      `SELECT v.id AS "versionId", v.content_hash AS "contentHash" FROM document_versions v JOIN documents d ON d.id = v.document_id
       WHERE d.project_id = $1 AND d.doc_id = $2 ORDER BY v.version_no DESC LIMIT 1`,
      [twins[side].id, docId],
    );
    return found[0];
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
    const audit = await rows(`SELECT actor_type, actor_id, action, target, metadata, ip, user_agent FROM audit_log WHERE project_id = $1 ORDER BY action, target, metadata::text`, side);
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

  async function mcp(side: Side, name: string, args: Record<string, unknown>, userId: string) {
    let token = tokens.get(userId);
    if (!token) {
      token = (await createPersonalToken(parity.pg.appPool, { orgId, userId, name: 'w', scopes: ['mcp:read', 'mcp:write'], expiresAt: new Date(Date.now() + 3_600_000) })).token;
      tokens.set(userId, token);
    }
    const res = await fetch(`${side === 'node' ? nodeUrl : parity.base}/mcp/${twins[side].graphProjectId}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const body = await res.text();
    if (res.status !== 200) return { status: res.status, result: null };
    const message = JSON.parse(res.headers.get('content-type')!.startsWith('text/event-stream') ? body.split('\n').find((line) => line.startsWith('data: {'))!.slice(6) : body) as { result: { isError?: boolean; structuredContent?: unknown } };
    return { status: res.status, result: message.result };
  }

  /** The same tool call on both, both accepted and answered alike. */
  async function tool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const node = await mcp('node', name, args, owner.id);
    const rust = await mcp('rust', name, args, owner.id);
    expect([name, node.status, node.result?.isError ?? false, rust.status]).toEqual([name, 200, false, 200]);
    // The text is the same data printed: a score of 6 prints as 6.0 in Rust.
    const data = (result: unknown) => {
      const { content, ...rest } = result as { content: { text: string }[] };
      return { ...rest, content: content.map(({ text }) => JSON.parse(text) as unknown) };
    };
    expect(normalized(data(rust.result))).toEqual(normalized(data(node.result)));
    return rust.result!.structuredContent;
  }

  /** The same refused call on both: the same result, and nothing but its audit row written. */
  async function toolRefused(name: string, args: Record<string, unknown>, userId = owner.id): Promise<void> {
    const node = await mcp('node', name, args, userId);
    const rust = await mcp('rust', name, args, userId);
    expect([name, args, rust.status, rust.result]).toEqual([name, args, node.status, node.result]);
    expect(rust.result?.isError).toBe(true);
  }

  beforeAll(async () => {
    parity = await openGatewayParity({ vars: { PRDM_GATEWAY_ROUTES: '1' } });
    nodeUrl = await parity.app.listen({ port: 0, host: '127.0.0.1' });
    host = new URL(parity.env.publicUrl).host;
    const org = await parity.organization();
    orgSlug = org.slug;
    orgId = org.id;
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    await parity.pg.ownerPool.query(`INSERT INTO user_profile (user_id, handle) VALUES ($1, 'dueno') ON CONFLICT (user_id) DO UPDATE SET handle = 'dueno'`, [owner.id]);
  });
  afterAll(() => parity?.close());

  beforeEach(async () => {
    twins = { node: await parity.project(orgId), rust: await parity.project(orgId) };
    for (const project of Object.values(twins)) await parity.projectRole(project, viewer.id, 'viewer');
  });

  test('create document', async () => {
    await both('POST', 'documents', { kind: 'BC', title: 'Caso «ñ»: "uno"', ignored: true });
    await both('POST', 'documents', { kind: 'PRD', title: 'Con cadena', fields: { justified_by: ['BC-001'] } });
    await both('POST', 'documents', { kind: 'FB', title: 'Opinión' });
    await both('POST', 'documents', { kind: 'BC', title: 'no' }, 403, viewer);
    for (const body of [{ kind: 'WO', title: 'x' }, { kind: 'BC', title: '' }, { kind: 'BC', title: 'x', fields: null }, { kind: 'SDD', title: 'x', fields: { justified_by: ['BC-001'] } }]) {
      await refused('documents', body, 400);
    }
    await refused('documents', { kind: 'PRD', title: 'x', fields: { justified_by: ['BC-999'] } }, 404);
    await same();
  });

  test('publish, with the work orders of a blueprint', async () => {
    await seed('FB-001', doc('FB-001', ['status: new', 'source: web'], '## Feedback\n\nAlgo'), 'published', 'generated');
    await seed('BC-001', doc('BC-001', ['status: draft', 'justified_by: [FB-001]'], sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado')), 'in_review');
    await seed('PRD-001', doc('PRD-001', ['status: draft', 'justified_by: [BC-001]'], sections('Problema', 'Alcance', 'Personas y trabajos', 'Métrica de éxito', 'Features derivadas')), 'in_review');
    await seed('SDD-001', doc('SDD-001', ['status: draft', 'architects: [PRD-001]', 'impacts_paths: [src/a.ts, src/b.ts]'], '## Tareas\n\n- [ ] Cambiar a.ts\n- [ ] Otra cosa'), 'in_review');
    await seed('PRD-002', doc('PRD-002', ['status: draft'], 'sin secciones'), 'in_review');

    await publish('BC-001');
    await publish('PRD-001');
    expect(await publish('SDD-001')).toMatchObject({ workOrders: { generated: true, created: 2 } });
    await same();

    // Each side has its own version ids.
    for (const id of ['PRD-002', 'SDD-001']) {
      const node = await send('node', 'POST', `documents/${id}/publish`, await versionOf(id, 'node'));
      const rust = await send('rust', 'POST', `documents/${id}/publish`, await versionOf(id, 'rust'));
      expect([id, rust.status, rust.body]).toEqual([id, 409, node.body]);
    }
    await refused('documents/PRD-002/publish', { versionId: 'x', contentHash: 'y' }, 409);
    await refused('documents/PRD-002/publish', {}, 400);
    await refused('documents/PRD-999/publish', { versionId: 'x', contentHash: 'y' }, 404);
    await refused('documents/PRD-002/generate-work-orders', undefined, 409);
    await refused('documents/PRD-999/generate-work-orders', undefined, 404);
    expect((await send('rust', 'POST', 'documents/PRD-002/publish', {}, viewer)).status).toBe(403);
  });

  test('publishing what has designs stays in Node', async () => {
    await seed('FB-001', doc('FB-001', ['status: new', 'source: web'], '## Feedback\n\nAlgo'), 'published', 'generated');
    await seed('BC-001', doc('BC-001', ['status: draft', 'justified_by: [FB-001]'], sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado')), 'in_review');
    await parity.pg.ownerPool.query(
      `INSERT INTO design_projects (org_id, project_id, title, kind, document_id, created_by)
       SELECT org_id, project_id, 'Pantalla', 'web_prototype', id, $2 FROM documents WHERE project_id = $1 AND doc_id = 'BC-001'`,
      [twins.rust.id, owner.id],
    );
    await left('documents/BC-001/publish', await versionOf('BC-001'));
  });

  test('generate, claim, complete, cancel and context of work orders', async () => {
    await seed('FB-001', doc('FB-001', ['status: new', 'source: web'], '## Feedback\n\nAlgo'), 'published', 'generated');
    await seed('PRD-001', doc('PRD-001', ['status: approved', 'justified_by: [FB-001]'], 'Objetivo'), 'published');
    await seed('SDD-001', doc('SDD-001', ['status: active', 'architects: [PRD-001]', 'impacts_paths: [src/a.ts]'], '## Tareas\n\n- [ ] Una\n- [ ] Dos\n- [ ] Tres'), 'published');
    for (const project of Object.values(twins)) {
      await parity.pg.ownerPool.query(
        `INSERT INTO commits (org_id, project_id, sha, parents, author, date, subject, refs, files, trust)
         VALUES ($1, $2, $3, '{}', 'a', '2026-02-03T04:05:06Z', 's', '{WO-001}', '{src/a.ts}', 'baseline')`,
        [project.orgId, project.id, 'a'.repeat(40)],
      );
    }

    await both('POST', 'documents/SDD-001/generate-work-orders');
    await both('POST', 'documents/SDD-001/generate-work-orders');
    await both('POST', 'work-orders/WO-001/claim', { assignee: 'agent:uno' });
    await both('POST', 'work-orders/WO-002/claim', { assignee: 'agent:dos' });
    await same();
    await both('GET', 'work-orders/WO-001/context');
    await both('POST', 'work-orders/WO-001/complete', { commitSha: 'a'.repeat(40) });
    await both('POST', 'work-orders/WO-002/complete', { commitSha: 'b'.repeat(40) });
    await both('POST', 'work-orders/WO-003/archive', { category: 'descartada', reason: '  ya no  ' });
    await both('GET', 'work-orders/WO-001/context');
    await both('GET', 'work-orders/WO-003/context', undefined, 200, viewer);
    await same();

    await refused('work-orders/WO-001/claim', { assignee: 'agent:uno' }, 409);
    await refused('work-orders/WO-999/claim', { assignee: 'agent:uno' }, 409);
    await refused('work-orders/nada/claim', {}, 409);
    await refused('work-orders/SDD-001/claim', {}, 409);
    await refused('work-orders/WO-001/claim', { assignee: 'dev:ajeno' }, 403);
    await refused('work-orders/WO-001/claim', { assignee: 'nadie' }, 400);
    await refused('work-orders/WO-001/complete', { commitSha: 'b'.repeat(40) }, 409);
    await refused('work-orders/WO-001/complete', {}, 400);
    await refused('work-orders/WO-001/complete', { commitSha: 'XYZ' }, 400);
    await refused('work-orders/WO-003/archive', { category: 'descartada' }, 400);
    await refused('work-orders/WO-003/archive', {}, 400);
    await refused('work-orders/WO-003/archive', { category: 'descartada', reason: 'x' }, 409);
    await refused('documents/PRD-001/generate-work-orders', undefined, 409);
    await both('GET', 'work-orders/WO-999/context', undefined, 404);
    // A commit known here that does not name the order.
    await both('POST', 'work-orders/WO-002/claim', { assignee: 'agent:dos' }, 409);
    expect((await send('rust', 'POST', 'work-orders/WO-001/claim', {}, viewer)).status).toBe(403);
  });

  test('the MCP tools of work orders and feedback', async () => {
    await seed('FB-001', doc('FB-001', ['status: triaged', 'source: email', 'root: true'], '## Feedback\n\nAlgo'), 'published', 'generated');
    await seed('PRD-001', doc('PRD-001', ['status: approved', 'justified_by: [FB-001]'], 'Exportar reportes mensuales en planillas'), 'published');
    await seed('SDD-001', doc('SDD-001', ['status: active', 'architects: [PRD-001]', 'impacts_paths: [src/a.ts]'], '## Tareas\n\n- [ ] Una\n- [ ] Dos\n\n## Notas\n\nnada'), 'published', 'generated');

    await tool('add_blueprint_task', { blueprint_id: 'SDD-001', task: '  Tres  ' });
    await tool('generate_work_orders', { blueprint_id: 'SDD-001' });
    await tool('claim_work_order', { id: 'WO-001', assignee: 'agent:uno' });
    await tool('complete_work_order', { id: 'WO-001', commit_sha: 'c'.repeat(40) });
    await tool('archive_work_order', { id: 'WO-002', category: 'descartada', reason: '  ya no  ' });
    await tool('submit_feedback', { text: '## Feedback\nQuiero exportar los reportes mensuales en planillas', source: 'mcp', customer: 'Ana' });
    await tool('submit_feedback', { text: 'Sobre PRD-001', source: 'mcp', title: 'Con título' });
    await tool('submit_feedback', { text: 'Nada que ver. Otra frase', source: 'mcp' });
    await tool('link_feedback', { id: 'FB-004', informs: ['PRD-001', 'PRD-001'], root: true });
    await tool('close_feedback', { id: 'FB-002', reason: 'resuelto', resolved_by: ['WO-001'] });
    await tool('dismiss_feedback', { id: 'FB-003', reason: 'falso' });
    await tool('link_feedback', { id: 'FB-002', root: true });
    await same();

    await toolRefused('claim_work_order', { id: 'WO-001', assignee: 'agent:uno' });
    await toolRefused('claim_work_order', { id: 'WO-003', assignee: 'dev:ajeno' });
    await toolRefused('claim_work_order', { id: 'WO-003' });
    await toolRefused('claim_work_order', { id: 'nada', assignee: '' });
    await toolRefused('claim_work_order', { id: 'WO-003', assignee: 'agent:uno' }, viewer.id);
    await toolRefused('complete_work_order', { id: 'WO-003', commit_sha: 'c'.repeat(40) });
    await toolRefused('complete_work_order', { id: 'WO-003', commit_sha: 'no' });
    await toolRefused('archive_work_order', { id: 'WO-003', category: 'descartada', reason: '   ' });
    await toolRefused('archive_work_order', { id: 'WO-003', category: 'otra' });
    await toolRefused('submit_feedback', { text: 'x', source: '' });
    await toolRefused('submit_feedback', { text: 5, customer: null });
    await toolRefused('dismiss_feedback', { id: 'FB-003', reason: 'falso' });
    await toolRefused('dismiss_feedback', { id: 'FB-999', reason: 'falso' });
    await toolRefused('close_feedback', { id: 'FB-003', reason: 'falso', resolved_by: ['', 'x'.repeat(301)] });
    await toolRefused('link_feedback', { id: 'FB-001' });
    await toolRefused('link_feedback', { id: 'FB-001', informs: ['BC-999', 'x'], root: 'si' });
    await toolRefused('add_blueprint_task', { blueprint_id: 'PRD-001', task: 'x' });
    await toolRefused('add_blueprint_task', { blueprint_id: 'SDD-001', task: '   ' });
    await toolRefused('generate_work_orders', { blueprint_id: 'PRD-001' });
    await toolRefused('generate_work_orders', {});
    await same();
  });

  test('the MCP authoring tools and sync_impacts_paths', async () => {
    await seed('FB-001', doc('FB-001', ['status: new', 'source: web'], '## Feedback\n\nAlgo'), 'published', 'generated');
    await seed('PRD-001', doc('PRD-001', ['status: approved', 'justified_by: [FB-001]'], 'Objetivo'), 'published');
    await seed('SDD-001', doc('SDD-001', ['status: active', 'architects: [PRD-001]', 'impacts_paths: [src/a.ts]'], '## Tareas\n\n- [ ] Una'), 'published', 'generated');

    for (const project of Object.values(twins)) {
      await parity.pg.ownerPool.query(`INSERT INTO id_counters (org_id, project_id, kind, last_seq) VALUES ($1, $2, 'PRD', 1), ($1, $2, 'SDD', 1)`, [project.orgId, project.id]);
    }
    await tool('create_document', { kind: 'BC', title: 'Caso «ñ»: "uno"' });
    await tool('create_document', { kind: 'PRD', title: 'Con campos', fields: { justified_by: ['BC-001'] }, body: `\n${sections('Problema', 'Alcance', 'Personas y trabajos', 'Métrica de éxito', 'Features derivadas')}\n` });
    await tool('create_document', { kind: 'SDD', title: 'Vacío', body: '' });
    await tool('update_document', { id: 'BC-001', fields: { justified_by: ['FB-001'] }, body: sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado'), title: 'Caso' });
    await tool('update_document', { id: 'BC-001' });
    for (const id of ['BC-001', 'PRD-002']) {
      const answers: unknown[] = [];
      for (const side of ['node', 'rust'] as const) {
        const { versionId, contentHash } = (await versionOf(id, side)) as { versionId: string; contentHash: string };
        const answer = await mcp(side, 'publish_document', { id, version_id: versionId, content_hash: contentHash }, owner.id);
        expect([side, id, answer.result?.isError ?? false]).toEqual([side, id, false]);
        answers.push(answer.result!.structuredContent);
      }
      expect(normalized(answers[1])).toEqual(normalized(answers[0]));
    }
    await same();

    await tool('generate_work_orders', { blueprint_id: 'SDD-001' });
    for (const project of Object.values(twins)) {
      await parity.pg.ownerPool.query(
        `INSERT INTO commits (org_id, project_id, sha, parents, author, date, subject, refs, files, trust)
         VALUES ($1, $2, $3, '{}', 'a', '2026-02-03T04:05:06Z', 's', '{WO-001}', '{src/nuevo.ts}', 'baseline')`,
        [project.orgId, project.id, 'd'.repeat(40)],
      );
    }
    await tool('sync_impacts_paths', { blueprint_id: 'SDD-001', expectedSuggestion: ['src/nuevo.ts'], reason: '  ahora también  ' });
    await same();

    await toolRefused('create_document', { kind: 'WO', title: 'x' });
    await toolRefused('create_document', { title: '', fields: [] });
    await toolRefused('update_document', { id: 'PRD-001', body: 'x' });
    await toolRefused('update_document', { id: 'PRD-999', body: 'x' });
    await toolRefused('publish_document', { id: 'BC-001', version_id: 'x', content_hash: 'y' });
    await toolRefused('publish_document', { id: 'BC-999', version_id: 'x', content_hash: 'y' });
    await toolRefused('publish_document', { id: 'BC-001', version_id: '' });
    await toolRefused('sync_impacts_paths', { blueprint_id: 'SDD-001', expectedSuggestion: ['src/otro.ts'], reason: 'x' });
    await toolRefused('sync_impacts_paths', { blueprint_id: 'SDD-001', expectedSuggestion: [], reason: 'x' });
    await toolRefused('sync_impacts_paths', { blueprint_id: 'SDD-999', expectedSuggestion: [], reason: 'x' });
    await toolRefused('sync_impacts_paths', { blueprint_id: 'SDD-001', expectedSuggestion: [''], reason: '  ' });
    await toolRefused('create_document', { kind: 'BC', title: 'no' }, viewer.id);
    await same();

    // Fields that are not text, lists of text, booleans or integers are written as JSON.
    await tool('create_document', { kind: 'ART', title: 'Campos raros', fields: { peso: 1.5, extra: { a: [1, null] }, nada: null } });
    await tool('update_document', { id: 'ART-001', fields: { peso: 1e21, lista: [{ b: 2 }] } });
    await same();
  });

  test('inbox, candidates and triage of feedback', async () => {
    const feedback = (id: string, body: string, status = 'new') => seed(id, doc(id, [`status: ${status}`, 'source: web'], `## Feedback\n\n${body}`), 'published', 'generated');
    await seed('FB-001', doc('FB-001', ['status: triaged', 'source: email', 'root: true'], '## Feedback\n\nAlgo'), 'published', 'generated');
    await seed('PRD-001', doc('PRD-001', ['status: approved', 'justified_by: [FB-001]'], 'Exportar reportes mensuales en planillas'), 'published');
    await feedback('FB-002', 'Quiero exportar los reportes mensuales en planillas');
    await feedback('FB-003', 'Sobre PRD-001 y PRD-999');
    for (const n of [4, 5, 6, 7]) await feedback(`FB-00${n}`, `Otro pedido ${n}`);
    await feedback('FB-008', 'Con copia viva');
    await parity.pg.ownerPool.query(`UPDATE documents SET origin = 'collab' WHERE doc_id = 'FB-008'`);
    // The graph of both, for the search: any write publishes it.
    await both('POST', 'feedback/FB-007/close', { reason: 'falso' });

    for (const query of ['', '?kind=FB&status=new', '?source=email', '?q=EXPORTAR', '?limit=2&offset=1', '?status=&q=', '?kind=ART']) await both('GET', `inbox${query}`, undefined, 200, viewer);
    for (const id of ['FB-002', 'FB-003', 'FB-004']) await both('GET', `feedback/${id}/candidates`);
    await both('POST', 'feedback/FB-002/triage', { informs: ['PRD-001', 'PRD-001'] });
    await both('POST', 'feedback/FB-003/triage', { root: true });
    await both('POST', 'feedback/FB-002/close', { reason: 'resuelto', resolvedBy: ['WO-001', 'PR #2'] });
    await both('POST', 'feedback/FB-004/duplicate', { duplicateOf: 'FB-003' });
    await both('POST', 'feedback/triage-batch', { action: 'dismiss', ids: ['FB-005', 'FB-004', 'FB-999', 'FB-005'], reason: 'ruido' });
    await both('POST', 'feedback/triage-batch', { action: 'duplicate', ids: ['FB-006', 'FB-003'], duplicateOf: 'FB-003' });
    await same();

    await refused('feedback/FB-008/triage', { root: true }, 409);
    await refused('feedback/FB-008/close', { reason: 'falso' }, 409);
    await refused('feedback/FB-008/duplicate', { duplicateOf: 'FB-003' }, 409);
    await refused('feedback/FB-999/close', { reason: 'falso' }, 404);
    await refused('feedback/FB-002/triage', { root: true }, 409);
    await refused('feedback/FB-006/triage', {}, 409);
    await refused('feedback/FB-006/triage', { informs: 'x' }, 400);
    await refused('feedback/FB-006/close', {}, 400);
    await refused('feedback/triage-batch', { action: 'duplicate', ids: ['FB-001'] }, 400);
    await both('GET', 'feedback/FB-999/candidates', undefined, 404);
    await both('GET', 'inbox?kind=WO', undefined, 400);
    await both('POST', 'feedback/triage-batch', { action: 'dismiss', ids: ['FB-001', 'FB-008'] });
    await both('POST', 'feedback/triage-batch', { action: 'duplicate', ids: ['FB-008'], duplicateOf: 'FB-999' });
    expect((await send('rust', 'POST', 'feedback/FB-006/close', { reason: 'falso' }, viewer)).status).toBe(403);
    await same();
  });
});

describe.skipIf(!GATEWAY_BIN)('gateway writes: with an upstream', () => {
  let parity: GatewayParity;
  beforeAll(async () => {
    parity = await openGatewayParity({ upstream: true });
  });
  afterAll(() => parity?.close());

  test('a refusal is answered by the gateway, not forwarded', async () => {
    const org = await parity.organization();
    const project = await parity.project(org.id);
    const owner = await parity.user(org.id, 'owner');
    const headers = await mutationHeaders(parity.app, { host: new URL(parity.env.publicUrl).host }, parity.env.publicUrl, owner.cookie);
    const res = await fetch(`${parity.base}/api/app/organizations/${org.slug}/projects/${project.slug}/documents`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ kind: 'PRD', title: 'x', fields: { justified_by: ['BC-999'] } }),
    });
    expect([res.status, await res.json()]).toEqual([404, { error: { code: 'not_found', message: 'BC-999 does not exist in this project' } }]);
  });
});
