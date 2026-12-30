/**
 * WO-1311..1316 (SDD-178 phase 3): the Rust gateway answers code reports and drift as this server does, and
 * leaves the same rows behind. Its upstream is a port nobody listens on, so a 502 is a request it forwards to
 * Node and anything else it answered itself.
 */
import { createCiToken, createPersonalToken, type TokenScope } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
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

  beforeAll(async () => {
    parity = await openGatewayParity({ vars: { PRDM_TRUSTED_ORIGINS: 'https://app.example.test' } });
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
      expect([bad, (await onRust('POST', url, headers, bad)).status]).toEqual([bad, FORWARDED]);
    }
  });
});
