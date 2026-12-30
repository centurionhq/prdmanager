/**
 * SDD-178 phase 3: what the Rust gateway writes leaves the database and the graph as this server does. Each
 * operation runs here on one project and there on its twin, and both projects are compared. The gateway has
 * no upstream, so a 502 is a request it left to Node without writing.
 */
import { createHash } from 'node:crypto';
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
    orgId = org.id;
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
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
    await same();
    for (const body of [{ kind: 'WO', title: 'x' }, { kind: 'BC', title: '' }, { kind: 'BC', title: 'x', fields: null }, { kind: 'SDD', title: 'x', fields: { justified_by: ['BC-001'] } }, { kind: 'PRD', title: 'x', fields: { justified_by: ['BC-999'] } }]) {
      await left('documents', body);
    }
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

    await left('documents/PRD-002/publish', await versionOf('PRD-002'));
    await left('documents/SDD-001/publish', await versionOf('SDD-001'));
    await left('documents/PRD-002/publish', { versionId: 'x', contentHash: 'y' });
    await left('documents/PRD-002/publish', {});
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

    await left('work-orders/WO-001/claim', { assignee: 'agent:uno' });
    await left('work-orders/WO-999/claim', { assignee: 'agent:uno' });
    await left('work-orders/WO-001/claim', { assignee: 'dev:ajeno' });
    await left('work-orders/WO-001/complete', { commitSha: 'b'.repeat(40) });
    await left('work-orders/WO-003/archive', { category: 'descartada' });
    await left('documents/PRD-001/generate-work-orders');
    expect((await send('rust', 'POST', 'work-orders/WO-001/claim', {}, viewer)).status).toBe(403);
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

    await left('feedback/FB-008/triage', { root: true });
    await left('feedback/FB-008/close', { reason: 'falso' });
    await left('feedback/FB-008/duplicate', { duplicateOf: 'FB-003' });
    await left('feedback/triage-batch', { action: 'dismiss', ids: ['FB-001', 'FB-008'] });
    await left('feedback/FB-002/triage', { root: true });
    await left('feedback/FB-006/triage', {});
    await left('feedback/triage-batch', { action: 'duplicate', ids: ['FB-001'] });
    expect((await send('rust', 'POST', 'feedback/FB-006/close', { reason: 'falso' }, viewer)).status).toBe(403);
  });
});

describe.skipIf(!GATEWAY_BIN)('gateway writes: what is left to Node', () => {
  let parity: GatewayParity;
  beforeAll(async () => {
    parity = await openGatewayParity({ upstream: true });
  });
  afterAll(() => parity?.close());

  test('reaches it with its body, and Node answers', async () => {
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
