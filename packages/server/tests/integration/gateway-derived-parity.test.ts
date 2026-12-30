/**
 * WO-1317, WO-1318 (SDD-178 phase 3): the Rust gateway computes what is derived from the documents as this
 * server does.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { seedDerived } from '../helpers/derived-fixture.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

describe.skipIf(!GATEWAY_BIN)('gateway parity: derived reads', () => {
  let parity: GatewayParity;
  let viewer: string;
  let owner: string;
  let outsider: string;
  let org: string;
  let base: string;
  let emptyBase: string;
  let reportId: string;

  beforeAll(async () => {
    parity = await openGatewayParity();
    const organization = await parity.organization();
    const project = await parity.project(organization.id);
    const empty = await parity.project(organization.id);
    const viewerUser = await parity.user(organization.id);
    await parity.projectRole(project, viewerUser.id, 'viewer');
    viewer = viewerUser.cookie;
    const ownerUser = await parity.user(organization.id, 'owner');
    owner = ownerUser.cookie;
    outsider = (await parity.user((await parity.organization()).id, 'owner')).cookie;
    ({ reportId } = await seedDerived(parity, organization, project, ownerUser.id));
    org = `/api/app/organizations/${organization.slug}`;
    base = `${org}/projects/${project.slug}`;
    emptyBase = `${org}/projects/${empty.slug}`;
  });
  afterAll(() => parity?.close());

  /** Who may ask, the same for every route of a project. */
  async function access(path: string): Promise<void> {
    await parity.same(`${base}${path}`, { cookie: viewer, status: 200 });
    await parity.same(`${base}${path}`, { cookie: outsider, status: 404 });
    await parity.same(`${base}${path}`, { status: 401 });
    await parity.same(`${emptyBase}${path}`, { cookie: viewer, status: 404 });
  }

  /** For answers that carry the time of the request. */
  async function sameIssues(url: string): Promise<unknown[]> {
    const headers = { host: new URL(parity.env.publicUrl).host, cookie: owner };
    const node = (await parity.app.inject({ method: 'GET', url, headers })).json<{ issues: Record<string, unknown>[] }>();
    const rust = (await (await fetch(parity.base + url, { headers: { cookie: owner } })).json()) as typeof node;
    const timeless = (body: typeof node) => body.issues.map((issue) => ({ ...issue, detectedAt: typeof issue.detectedAt }));
    expect(timeless(rust)).toEqual(timeless(node));
    return rust.issues;
  }

  test('drift, its issues and the detail of a report', async () => {
    await access('/drift');
    await parity.same(`${emptyBase}/drift`, { cookie: owner, status: 200 });
    expect((await sameIssues(`${base}/drift/issues`)).length).toBeGreaterThan(2);
    await access(`/drift/reports/${reportId}`);
    const report = (await parity.same(`${base}/drift/reports/${reportId}`, { cookie: owner, status: 200 })) as { issues: unknown[] };
    expect(report.issues).toHaveLength(2);
    await parity.same(`${emptyBase}/drift/reports/${reportId}`, { cookie: owner, status: 404 });
    await parity.same(`${base}/drift/reports/00000000-0000-0000-0000-000000000000`, { cookie: owner, status: 404 });
  });

  test('line board, metrics and closure readiness', async () => {
    await access('/line-board');
    const board = (await parity.same(`${base}/line-board`, { cookie: owner, status: 200 })) as { andon: unknown };
    expect(board.andon).not.toBeNull();
    await access('/metrics');
    const metrics = (await parity.same(`${base}/metrics`, { cookie: owner, status: 200 })) as { traceability: { commitsTotal: number; untracedCommits: { total: number } } };
    expect([metrics.traceability.commitsTotal, metrics.traceability.untracedCommits.total]).toEqual([3, 2]);
    await parity.same(`${emptyBase}/metrics`, { cookie: owner, status: 200 });
    await access('/documents/PRD-001/closure-readiness');
    for (const id of ['BC-001', 'PRD-002', 'WO-001', 'PRD-999']) await parity.same(`${base}/documents/${id}/closure-readiness`, { cookie: owner, status: 200 });
  });

  test('the overview of the projects of an organization', async () => {
    for (const cookie of [owner, viewer, owner]) await parity.same(`${org}/projects/overview`, { cookie, status: 200 });
    await parity.same(`${org}/projects/overview`, { cookie: outsider, status: 404 });
    await parity.same(`${org}/projects/overview`, { status: 401 });
  });

  test('code refs with their verdict', async () => {
    // The fixture stores a hash that the contract of the answer does not take.
    await parity.pg.ownerPool.query(`UPDATE project_code_refs SET hash = repeat('a', 64) WHERE hash = 'x'`);
    await access('/code-refs');
    const all = (await parity.same(`${base}/code-refs`, { cookie: owner, status: 200 })) as { refs: { verdict: unknown }[] };
    expect(all.refs).toHaveLength(2);
    expect(all.refs.every((ref) => ref.verdict !== null)).toBe(true);
    for (const blueprints of ['SDD-001,SDD-999', 'SDD-999', '']) await parity.same(`${base}/code-refs?blueprints=${blueprints}`, { cookie: owner, status: 200 });
    await parity.same(`${base}/code-refs?blueprints=a&blueprints=b`, { cookie: owner, status: 400 });
    const bare = (await parity.same(`${base}/code-refs?verdicts=0`, { cookie: owner, status: 200 })) as typeof all;
    expect(bare.refs.map((ref) => ref.verdict)).toEqual([null, null]);
    for (const query of ['verdicts=1', 'verdicts=', 'verdicts=0&verdicts=0']) await parity.same(`${base}/code-refs?${query}`, { cookie: owner, status: 400 });
  });
});
