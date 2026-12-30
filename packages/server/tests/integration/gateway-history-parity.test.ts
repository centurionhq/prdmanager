/**
 * WO-1276..1279 (SDD-176 phase 2): the Rust gateway answers the reads of history (audit log, commits and
 * code reports) as this server does.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

describe.skipIf(!GATEWAY_BIN)('gateway parity: history', () => {
  let parity: GatewayParity;
  let org: string;
  let project: string;
  let owner: ParityUser;
  let admin: ParityUser;
  let viewer: ParityUser;
  let outsider: ParityUser;
  let orgId: string;
  let projectId: string;
  let tokenId: string;

  beforeAll(async () => {
    parity = await openGatewayParity();
    const created = await parity.organization();
    const otherOrg = await parity.organization();
    const main = await parity.project(created.id);
    const sibling = await parity.project(created.id);
    orgId = created.id;
    projectId = main.id;
    org = `/api/app/organizations/${created.slug}`;
    project = `${org}/projects/${main.slug}`;
    owner = await parity.user(created.id, 'owner');
    admin = await parity.user(created.id);
    viewer = await parity.user(created.id);
    outsider = await parity.user(otherOrg.id, 'owner');
    await parity.projectRole(main, admin.id, 'admin');
    await parity.projectRole(main, viewer.id, 'viewer');

    tokenId = randomUUID();
    await parity.pg.ownerPool.query(
      `INSERT INTO api_tokens (id, org_id, kind, project_ids, name, prefix, secret_hash, scopes, expires_at, created_by)
       VALUES ($1, $2, 'project_ci', $3, 'CI «main»', 'prdm_ci_x', $4, '{reports:baseline}', now() + interval '1 day', $5)`,
      [tokenId, orgId, [projectId], randomUUID(), owner.id],
    );

    const entries: [string | null, string, string, string, string][] = [
      [projectId, 'user', owner.id, 'document.created', '2026-01-01T00:00:00.000Z'],
      [projectId, 'user', owner.id, 'document.created', '2026-01-02T23:59:59.999Z'],
      [projectId, 'token', tokenId, 'drift.acknowledged', '2026-01-03T10:00:00.123456Z'],
      [projectId, 'agent', 'agent:rsi-loop', 'wo.claimed', '2026-01-03T10:00:00.123456Z'],
      [projectId, 'agent', 'agent:', 'wo.claimed', '2026-01-04T00:00:00.000Z'],
      [projectId, 'user', 'gone', 'document.created', '2026-02-01T00:00:00.000Z'],
      [sibling.id, 'user', admin.id, 'document.archived', '2026-03-01T00:00:00.000Z'],
      [null, 'user', admin.id, 'member.invited', '2026-03-02T00:00:00.000Z'],
    ];
    for (const [ofProject, actorType, actorId, action, at] of entries) {
      await parity.pg.ownerPool.query(
        `INSERT INTO audit_log (org_id, project_id, actor_type, actor_id, action, target, metadata, ip, created_at)
         VALUES ($1, $2, $3, $4, $5, 'PRD-001', '{"kind":"PRD","n":[1,null]}', '10.0.0.1', $6)`,
        [orgId, ofProject, actorType, actorId, action, at],
      );
    }
  });
  afterAll(() => parity?.close());

  const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

  /** Follows `nextCursor` to the end, comparing every page. */
  const pages = async (url: string, user: ParityUser) => {
    let next: string | null = '';
    let count = 0;
    while (next !== null) {
      const page = (await parity.same(`${url}&cursor=${next}`, { cookie: user.cookie, status: 200 })) as { nextCursor: string | null };
      next = page.nextCursor;
      count += 1;
    }
    return count;
  };

  test('audit log', async () => {
    const logs = [`${project}/audit-log`, `${org}/audit-log`];
    const filters = [
      '',
      '?action=document.created',
      `?actorType=user&actorId=${owner.id}`,
      '?from=2026-01-02&to=2026-01-02',
      '?from=2026-01-03T10:00:00.123Z&to=2026-01-03T12:00:00%2B02:00',
      '?from=2026-01-01%2000:00&to=2026-01-02T24:00Z',
      '?from=2025-12-32',
      '?from=2026-02-30',
      '?other=1&limit=200&cursor=',
    ];
    for (const url of logs) {
      for (const filter of filters.filter((f) => f !== '?from=2025-12-32')) await parity.same(url + filter, { cookie: owner.cookie, status: 200 });
      for (const bad of ['?from=2025-12-32', '?to=2026-13-01', '?from=yesterday', '?from=2026-01-01T25:00Z', '?action=', `?actorType=${'x'.repeat(41)}`, '?limit=0', '?limit=201', '?action=a&action=b']) {
        await parity.same(url + bad, { cookie: owner.cookie, status: 400 });
      }
      for (const bad of ['zz', cursor({ timestamp: '2026-01-01T00:00:00Z', id: 'not-a-uuid' })]) await parity.same(`${url}?cursor=${bad}`, { cookie: owner.cookie, status: 400 });
      await parity.same(url, { status: 401 });
      await parity.same(url, { cookie: outsider.cookie, status: 404 });
      await parity.same(url, { cookie: viewer.cookie, status: 403 });
    }
    expect(await pages(`${project}/audit-log?limit=2`, admin)).toBe(3);
    await parity.same(`${org}/audit-log`, { cookie: admin.cookie, status: 403 });
  });

  test('audit facets', async () => {
    for (const url of [`${project}/audit-log/facets`, `${org}/audit-log/facets`]) {
      await parity.same(url, { cookie: owner.cookie, status: 200 });
      await parity.same(url, { status: 401 });
      await parity.same(url, { cookie: outsider.cookie, status: 404 });
      await parity.same(url, { cookie: viewer.cookie, status: 403 });
    }
    await parity.same(`${project}/audit-log/facets`, { cookie: admin.cookie, status: 200 });
    await parity.same(`${org}/audit-log/facets`, { cookie: admin.cookie, status: 403 });
  });

  test('project commits', async () => {
    const commits: [string, string, string[], string][] = [
      ['a'.repeat(40), '2026-01-01T00:00:00Z', ['main'], 'baseline'],
      ['b'.repeat(40), '2026-01-02T00:00:00Z', ['main', 'feat/ñ'], 'preview'],
      ['c'.repeat(40), '2026-01-02T00:00:00Z', ['feat/ñ'], 'import'],
    ];
    for (const [sha, date, branches, trust] of commits) {
      await parity.pg.ownerPool.query(
        `INSERT INTO commits (org_id, project_id, sha, trust, author, date, subject, refs, files, branches)
         VALUES ($1, $2, $3, $4, 'Ana', $5, 'feat: «algo»', '{WO-001}', '{src/a.ts}', $6)`,
        [orgId, projectId, sha, trust, date, branches],
      );
    }
    const url = `${project}/commits`;
    for (const query of ['', '?ref=main', '?ref=feat%2F%C3%B1&limit=1', '?ref=nope', '?limit=200&other=1']) await parity.same(url + query, { cookie: viewer.cookie, status: 200 });
    for (const query of ['?ref=', '?limit=x', '?cursor=zz', '?ref=a&ref=b']) await parity.same(url + query, { cookie: viewer.cookie, status: 400 });
    expect(await pages(`${url}?limit=1`, viewer)).toBe(3);
    await parity.same(url, { status: 401 });
    await parity.same(url, { cookie: outsider.cookie, status: 404 });
  });

  test('drift reports', async () => {
    const url = `${project}/drift/reports`;
    await parity.same(url, { cookie: viewer.cookie, status: 200 });

    const headSha = 'a'.repeat(40);
    const issue = { kind: 'stale', severity: 'error', nodeId: 'SDD-001', message: 'm' };
    const result = (issues: unknown[], extra: object = {}) => ({ mode: 'preview', reportId: 'r', headSha, issues, hasBlockingIssues: true, ...extra });
    const reports: [string, string | null, unknown][] = [
      ['preview', 'feat/a', result([issue])],
      ['baseline', 'main', result([issue, { ...issue, target: 'src/a.ts' }], { mode: 'baseline' })],
      ['preview', 'feat/a', result([])],
      ['preview', null, result([{ ...issue, target: null }])],
      ['preview', 'feat/b', result([issue], { extra: 1 })],
      ['preview', 'feat/c', result([issue], { headSha: 'nope' })],
      ['baseline', 'main', {}],
    ];
    for (const [index, [mode, branch, body]] of reports.entries()) {
      await parity.pg.ownerPool.query(
        `INSERT INTO code_reports (project_id, org_id, token_id, idempotency_key, body_sha256, mode, head_sha, branch, result, created_at)
         VALUES ($1, $2, $3, $4, 'h', $5, $6, $7, $8, $9)`,
        [projectId, orgId, tokenId, `key-${index}`, mode, headSha, branch, JSON.stringify(body), `2026-01-0${index + 1}T00:00:00Z`],
      );
    }
    for (const cookie of [owner.cookie, viewer.cookie]) await parity.same(url, { cookie, status: 200 });
    await parity.same(url, { status: 401 });
    await parity.same(url, { cookie: outsider.cookie, status: 404 });
    // The detail of one report scans the documents: it stays in Node (here: nobody).
    expect((await fetch(`${parity.base}${url}/${randomUUID()}`, { headers: { cookie: owner.cookie } })).status).toBe(502);
  });
});
