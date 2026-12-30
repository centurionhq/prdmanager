/**
 * WO-1273..1275 (SDD-176 phase 2): the Rust gateway answers the reads of documents and their versions as
 * this server does.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

describe.skipIf(!GATEWAY_BIN)('gateway parity: documents', () => {
  let parity: GatewayParity;
  let base: string;
  let owner: ParityUser;
  let viewer: ParityUser;
  let outsider: ParityUser;

  beforeAll(async () => {
    parity = await openGatewayParity();
    const org = await parity.organization();
    const otherOrg = await parity.organization();
    const project = await parity.project(org.id);
    const sibling = await parity.project(org.id);
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    outsider = await parity.user(otherOrg.id, 'owner');
    await parity.projectRole(project, viewer.id, 'viewer');
    base = `/api/app/organizations/${org.slug}/projects/${project.slug}/documents`;

    const insert = async (projectId: string, docId: string, kind: string, state: string, extra: Record<string, unknown> = {}) => {
      const { rows } = await parity.pg.ownerPool.query<{ id: string }>(
        `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash, last_validation, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'collab', $7, $8, $9, $10, '2026-03-04T05:06:07.123456Z') RETURNING id`,
        [org.id, projectId, docId, kind, `Título «${docId}»`, `docs/${docId}.md`, state, extra.raw ?? null, extra.raw ? 'h' : null, extra.validation ?? null],
      );
      return rows[0]!.id;
    };
    const prd = await insert(project.id, 'PRD-001', 'PRD', 'published', { raw: '---\nid: PRD-001\n---\n', validation: JSON.stringify([{ severity: 'warning', code: 'x', message: 'm' }]) });
    await insert(project.id, 'FR-001', 'FR', 'draft');
    await insert(sibling.id, 'PRD-002', 'PRD', 'draft');
    for (const versionNo of [1, 2]) {
      await parity.pg.ownerPool.query(
        `INSERT INTO document_versions (org_id, document_id, version_no, label, reason, rendered_markdown, frontmatter, content_hash, contributors, created_at)
         VALUES ($1, $2, $3, $4, 'manual', $5, $6, $7, $8, $9)`,
        [org.id, prd, versionNo, versionNo === 2 ? 'segunda' : null, `# v${versionNo}\n${'texto '.repeat(300)}`, JSON.stringify({ id: 'PRD-001', n: versionNo }), `hash${versionNo}`, [owner.id], `2026-03-0${versionNo}T00:00:00.000999Z`],
      );
    }
  });
  afterAll(() => parity?.close());

  const denied = async (path: string) => {
    for (const [cookie, status] of [[undefined, 401], [outsider.cookie, 404]] as const) await parity.same(base + path, { cookie, status });
  };

  test('list and detail', async () => {
    for (const cookie of [owner.cookie, viewer.cookie]) await parity.same(base, { cookie, status: 200 });
    for (const query of ['?kind=PRD', '?workflowState=draft', '?kind=FR&workflowState=published', '?other=1']) await parity.same(base + query, { cookie: owner.cookie, status: 200 });
    for (const query of ['?kind=', '?kind=NOPE', '?workflowState=x', '?kind=PRD&kind=FR']) await parity.same(base + query, { cookie: owner.cookie, status: 400 });
    for (const id of ['PRD-001', 'FR-001']) await parity.same(`${base}/${id}`, { cookie: viewer.cookie, status: 200 });
    for (const id of ['PRD-002', 'PRD-999', 'search', '%C3%B1']) await parity.same(`${base}/${id}`, { cookie: owner.cookie, status: 404 });
    await denied('');
    await denied('/PRD-001');
    // Writing stays in Node (here: nobody).
    expect((await fetch(parity.base + base, { method: 'POST' })).status).toBe(502);
  });

  test('version list', async () => {
    const path = '/PRD-001/versions';
    for (const query of ['', '?limit=1', '?limit=1&offset=1', '?limit=0&offset=-1', '?limit=500', '?limit=abc&offset=2x', '?limit=1&limit=2', '?offset=9']) {
      await parity.same(base + path + query, { cookie: viewer.cookie, status: 200 });
    }
    await parity.same(`${base}/FR-001/versions`, { cookie: owner.cookie, status: 200 });
    await parity.same(`${base}/PRD-002/versions`, { cookie: owner.cookie, status: 404 });
    await denied(path);
  });
});
