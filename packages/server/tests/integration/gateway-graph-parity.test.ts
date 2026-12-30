/**
 * WO-1259 (SDD-175 phase 1): the Rust gateway answers `GET .../graph/full` as this server does.
 */
import { parseDocument, type ParsedDoc } from '@prdm/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

function doc(frontmatter: string, path: string): ParsedDoc {
  const parsed = parseDocument(`---\n${frontmatter}\n---\n\n## Resumen\n`, path);
  if (!parsed?.ok) throw new Error(`bad fixture ${path}`);
  return parsed.doc;
}

describe.skipIf(!GATEWAY_BIN)('gateway parity: full graph', () => {
  let parity: GatewayParity;
  beforeAll(async () => {
    parity = await openGatewayParity();
  });
  afterAll(() => parity?.close());

  test('the gateway serves the full graph with the answers of this server', async () => {
    const org = await parity.organization();
    const otherOrg = await parity.organization();
    const project = await parity.project(org.id);
    const empty = await parity.project(org.id);
    const viewer = await parity.user(org.id);
    const owner = await parity.user(org.id, 'owner');
    const outsider = await parity.user(otherOrg.id, 'owner');
    await parity.projectRole(project, viewer.id, 'viewer');
    await parity.graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` }).writeSnapshot({
      docs: [
        doc('id: PRD-001\ntype: PRD\ntitle: "Ñandú \\"quoted\\""\nstatus: approved', 'docs/prd/PRD-001.md'),
        doc('id: SDD-001\ntype: SDD\ntitle: Design\nstatus: active\narchitects: [PRD-001]', 'docs/sdd/SDD-001.md'),
        // Enough nodes for the answer to be compressed (from 1024 bytes).
        ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => doc(`id: PRD-00${n}\ntype: PRD\ntitle: ${'largo '.repeat(20)}\nstatus: draft`, `docs/prd/PRD-00${n}.md`)),
      ],
      governed: [{ blueprintId: 'SDD-001', key: 'src/a.ts', path: 'src/a.ts', symbol: null, status: 'synced', reason: 'unchanged', hash: 'x' }],
      reviewNeeded: [{ blueprintId: 'SDD-001', featureId: 'PRD-001' }],
      commits: [],
    });

    const path = (orgSlug: string, projectSlug: string) => `/api/app/organizations/${orgSlug}/projects/${projectSlug}/graph/full`;
    const cases: [string, string | undefined, number][] = [
      [path(org.slug, project.slug), viewer.cookie, 200],
      [path(org.slug, empty.slug), owner.cookie, 200],
      [path(org.slug, empty.slug), viewer.cookie, 404],
      [path(org.slug, 'nope'), owner.cookie, 404],
      [path(org.slug, project.slug), outsider.cookie, 404],
      [path(org.slug, project.slug), undefined, 401],
      [path(org.slug, project.slug), `${viewer.cookie}x`, 401],
    ];
    for (const [url, cookie, status] of cases) await parity.same(url, { cookie, status });
    const compressed = await fetch(parity.base + path(org.slug, project.slug), { headers: { cookie: owner.cookie, 'accept-encoding': 'br' } });
    expect(compressed.headers.get('content-encoding')).toBe('br');

    const full = (await parity.same(path(org.slug, project.slug), { cookie: owner.cookie, status: 200 })) as { nodes: unknown[]; edges: unknown[] };
    expect([full.nodes.length, full.edges.length]).toEqual([11, 2]);
    // Anything else on the same path still goes to this server (here: nobody).
    expect((await fetch(parity.base + path(org.slug, project.slug), { method: 'POST' })).status).toBe(502);
  });
});
