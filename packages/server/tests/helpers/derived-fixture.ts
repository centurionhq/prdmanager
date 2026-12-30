/**
 * A project with what the derived reads of the gateway look at (SDD-178): published documents, one of them
 * invalid, a draft, commits, code refs, a stored code report and its graph.
 */
import { createHash } from 'node:crypto';
import { createCiToken, createTenantDb } from '@prdm/db';
import { resolvePgProjectEngine } from '../../src/engine/resolve-pg-project-engine.js';
import type { GatewayParity } from './gateway-parity.js';

type Org = { id: string };
type Project = { id: string; orgId: string };

const DOCS: [id: string, frontmatter: string, body?: string][] = [
  ['BC-001', 'type: BC\ntitle: Caso\nstatus: approved\ncreated_at: 2026-01-02'],
  ['PRD-001', 'type: PRD\ntitle: "Ñandú búsqueda"\nstatus: approved\njustified_by: [BC-001]\ncreated_at: 2026-01-02', '## Resumen\nBúsqueda de grafos.\n'],
  ['PRD-002', 'type: PRD\ntitle: Suelta búsqueda\nstatus: approved\ncreated_at: 2026-01-02'],
  ['FR-001', 'type: FR\ntitle: Pedido\nstatus: draft\njustified_by: [BC-001, PRD-001]\nevolves_from: [PRD-009]'],
  ['SDD-001', 'type: SDD\ntitle: Diseño\nstatus: active\narchitects: [PRD-001]\nimpacts_paths: [src/**]'],
  ['WO-001', 'type: WO\ntitle: Primera\nstatus: done\nimplements: [SDD-001]\nassigned_to: "agent:rsi"\ncreated_at: 2026-01-03\nclaimed_at: "2026-01-03T10:00:00.000Z"\ncompleted_at: "2026-01-05T12:30:00.000Z"'],
  ['WO-002', 'type: WO\ntitle: Segunda\nstatus: in_progress\nimplements: [SDD-001]\nassigned_to: "dev:ana"'],
  ['WO-003', 'type: WO\ntitle: Tercera\nstatus: pending\nimplements: [SDD-001]\ncreated_at: 2026-01-04'],
  ['FB-001', 'type: FB\ntitle: Comentario\nstatus: new\ninforms: [PRD-001]'],
];

const raw = (id: string, frontmatter: string, body = '## Resumen\n') => `---\nid: ${id}\n${frontmatter}\n---\n\n${body}`;
const sha = (digit: string) => digit.repeat(40);

export async function insertDocument(parity: GatewayParity, project: Project, id: string, content: string, state = 'published'): Promise<string> {
  const published = state === 'published' ? content : null;
  const { rows } = await parity.pg.ownerPool.query(
    `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
     VALUES ($1, $2, $3::text, split_part($3::text, '-', 1)::document_kind, $3::text, 'docs/x/' || $3::text || '.md', 'collab', $4, $5, $6) RETURNING id`,
    [project.orgId, project.id, id, state, published, published && createHash('sha256').update(published).digest('hex')],
  );
  return (rows[0] as { id: string }).id;
}

/** Writes the graph as a write of the platform would leave it. */
export async function publishGraph(parity: GatewayParity, project: Project): Promise<void> {
  await parity.pg.ownerPool.query('UPDATE projects SET graph_dirty = true, graph_version = graph_version + 1 WHERE id = $1', [project.id]);
  const record = (await createTenantDb(parity.pg.appPool).forOrg(project.orgId).forProject(project.id).get())!;
  await resolvePgProjectEngine(parity.pg.appPool, parity.graphDb, project.orgId, record).recover();
}

export async function seedDerived(parity: GatewayParity, org: Org, project: Project, userId: string): Promise<{ reportId: string }> {
  for (const [id, frontmatter, body] of DOCS) await insertDocument(parity, project, id, raw(id, frontmatter, body));
  await insertDocument(parity, project, 'PRD-003', raw('PRD-003', 'type: PRD\ntitle: Borrador\nstatus: draft'), 'draft');
  // Without `title`: a document that cannot be read.
  await insertDocument(parity, project, 'ADR-001', raw('ADR-001', 'type: ADR\nstatus: active'));

  const query = (text: string, values: unknown[]) => parity.pg.ownerPool.query(text, values);
  const token = await createCiToken(parity.pg.appPool, { orgId: org.id, projectIds: [project.id], name: 'ci', scopes: ['governance:read'], createdBy: userId, expiresAt: new Date(Date.now() + 3_600_000) });
  const commits: [string, string[], string[], string][] = [
    ['1', ['WO-001'], ['src/a.ts'], 'feat: uno'],
    ['2', [], ['src/b.ts'], 'fix: sin refs'],
    ['3', ['WO-999'], ['docs/x.md'], 'docs: colgado'],
  ];
  for (const [digit, refs, files, subject] of commits) {
    await query(`INSERT INTO commits (project_id, org_id, sha, trust, author, date, subject, refs, files) VALUES ($1, $2, $3, 'baseline', 'ana', $4, $5, $6, $7)`, [project.id, org.id, sha(digit), `2026-01-0${digit}T10:00:00Z`, subject, refs, files]);
  }
  const issues = [
    { kind: 'code_out_of_sync', severity: 'error', nodeId: 'SDD-001', target: 'src/a.ts', message: 'cambió' },
    { kind: 'something_new', severity: 'warning', nodeId: 'PRD-001', message: 'otra cosa' },
  ];
  const result = { mode: 'baseline', reportId: 'r1', headSha: sha('1'), issues, hasBlockingIssues: true };
  const { rows } = await query(
    `INSERT INTO code_reports (project_id, org_id, token_id, idempotency_key, body_sha256, result, mode, head_sha, branch) VALUES ($1, $2, $3, 'k', 'h', $4, 'baseline', $5, 'main') RETURNING id`,
    [project.id, org.id, token.record.id, JSON.stringify(result), sha('1')],
  );
  const reportId = (rows[0] as { id: string }).id;
  for (const [path, hash] of [['src/a.ts', 'x'], ['src/b.ts', null]]) {
    await query(`INSERT INTO project_code_refs (project_id, org_id, blueprint_id, ref_key, path, hash, hash_algo_version, report_id, head_sha) VALUES ($1, $2, 'SDD-001', $3, $3, $4, 1, $5, $6)`, [project.id, org.id, path, hash, reportId, sha('1')]);
  }
  const impacts = createHash('sha256').update(JSON.stringify(['src/**'])).digest('hex');
  await query(`INSERT INTO project_code_state (project_id, org_id, impacts_hashes, latest_baseline_head_sha, latest_baseline_branch) VALUES ($1, $2, $3, $4, 'main')`, [project.id, org.id, JSON.stringify({ 'SDD-001': impacts }), sha('1')]);
  await publishGraph(parity, project);
  return { reportId };
}
