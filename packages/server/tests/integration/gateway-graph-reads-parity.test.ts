/**
 * WO-1269..1272 (SDD-176 phase 2): the Rust gateway answers the graph reads as this server does.
 */
import { parseDocument, type ParsedDoc } from '@prdm/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

function doc(frontmatter: string, path: string, body = '## Resumen\n'): ParsedDoc {
  const parsed = parseDocument(`---\n${frontmatter}\n---\n\n${body}`, path);
  if (!parsed?.ok) throw new Error(`bad fixture ${path}`);
  return parsed.doc;
}

const commit = (digit: string, refs: string[]) => ({ sha: digit.repeat(40), author: 'ana', date: `2026-01-0${digit}T10:00:00Z`, subject: `feat: cambio ${digit}`, refs, files: ['src/a.ts'], parents: [] });

describe.skipIf(!GATEWAY_BIN)('gateway parity: graph reads', () => {
  let parity: GatewayParity;
  let viewer: string;
  let owner: string;
  let outsider: string;
  let base: string;
  let emptyBase: string;

  beforeAll(async () => {
    parity = await openGatewayParity();
    const org = await parity.organization();
    const otherOrg = await parity.organization();
    const project = await parity.project(org.id);
    const empty = await parity.project(org.id);
    const viewerUser = await parity.user(org.id);
    await parity.projectRole(project, viewerUser.id, 'viewer');
    viewer = viewerUser.cookie;
    owner = (await parity.user(org.id, 'owner')).cookie;
    outsider = (await parity.user(otherOrg.id, 'owner')).cookie;
    base = `/api/app/organizations/${org.slug}/projects/${project.slug}/graph`;
    emptyBase = `/api/app/organizations/${org.slug}/projects/${empty.slug}/graph`;
    await parity.graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` }).writeSnapshot({
      docs: [
        doc('id: PRD-001\ntype: PRD\ntitle: "Ñandú \\"quoted\\" búsqueda"\nstatus: approved\ntags: [alfa, beta]\ncreated_at: 2026-01-02', 'docs/prd/PRD-001.md', '## Resumen\nLa canción del árbol: búsqueda de grafos.\n'),
        doc('id: PRD-002\ntype: PRD\ntitle: Hija búsqueda\nstatus: draft\nevolves_from: [PRD-001]', 'docs/prd/PRD-002.md'),
        doc('id: SDD-001\ntype: SDD\ntitle: Diseño de búsqueda\nstatus: active\narchitects: [PRD-001, PRD-002]', 'docs/sdd/SDD-001.md'),
        doc('id: ADR-001\ntype: ADR\ntitle: Decisión\nstatus: active\narchitects: [PRD-001]', 'docs/adr/ADR-001.md'),
        doc('id: WO-001\ntype: WO\ntitle: Primera búsqueda\nstatus: done\nimplements: [SDD-001, ADR-001]\nassigned_to: "agent:rsi"\ncreated_at: 2026-01-03', 'docs/wo/WO-001.md'),
        doc('id: WO-002\ntype: WO\ntitle: Segunda\nstatus: pending\nimplements: [SDD-001]', 'docs/wo/WO-002.md'),
        doc('id: WO-003\ntype: WO\ntitle: Tercera Ñ\nstatus: in_progress\nimplements: [ADR-001]\nassigned_to: "dev:ana"', 'docs/wo/WO-003.md'),
        doc('id: WO-004\ntype: WO\ntitle: Archivada\nstatus: archived\nimplements: [SDD-001]', 'docs/wo/WO-004.md'),
        doc('id: ART-001\ntype: ART\ntitle: Nota de reunión\nprovides_context_for: [PRD-002]', 'docs/art/ART-001.md'),
        doc('id: FB-001\ntype: FB\ntitle: Comentario suelto\nstatus: new\nroot: true', 'docs/fb/FB-001.md'),
      ],
      // Mixed case and punctuation: the tree sorts these as `localeCompare` does.
      governed: ['src/b.ts', 'src/B.ts', 'src/a_b.ts', 'src/a-b.ts', 'src/a.ts', 'src/a1.ts', 'src/Á.ts', 'src/z/ñ.ts', '.env.example'].map((path, index) => ({
        blueprintId: 'SDD-001', key: path, path, symbol: index === 0 ? 'fn' : null, status: index % 2 ? ('out_of_sync' as const) : ('synced' as const), reason: 'unchanged' as const, hash: 'x',
      })),
      reviewNeeded: [{ blueprintId: 'SDD-001', featureId: 'PRD-001' }],
      commits: [commit('1', ['WO-001']), commit('2', ['WO-001', 'WO-002'])],
    });
  });
  afterAll(() => parity?.close());

  /** Who may ask, the same for every route. */
  async function access(path: string): Promise<void> {
    await parity.same(`${base}${path}`, { cookie: viewer, status: 200 });
    await parity.same(`${base}${path}`, { cookie: outsider, status: 404 });
    await parity.same(`${base}${path}`, { status: 401 });
    await parity.same(`${emptyBase}${path}`, { cookie: viewer, status: 404 });
  }

  test('node detail and branch', async () => {
    await access('/node/PRD-001');
    await access('/branch/PRD-001');
    for (const id of ['PRD-001', 'PRD-002', 'SDD-001', 'ADR-001', 'WO-001', 'WO-002', 'ART-001', 'FB-001']) {
      await parity.same(`${base}/node/${id}`, { cookie: owner, status: 200 });
      await parity.same(`${base}/branch/${id}`, { cookie: owner, status: 200 });
    }
    for (const id of ['PRD-999', '%C3%B1%27%22%5C%24x', 'code%3Asrc%2Fa.ts', 'a%00b']) {
      await parity.same(`${base}/node/${id}`, { cookie: owner, status: 404 });
      await parity.same(`${base}/branch/${id}`, { cookie: owner, status: 404 });
    }
    await parity.same(`${emptyBase}/node/PRD-001`, { cookie: owner, status: 404 });
    await parity.same(`${emptyBase}/branch/PRD-001`, { cookie: owner, status: 404 });
    const branch = (await parity.same(`${base}/branch/PRD-001`, { cookie: owner, status: 200 })) as { nodes: unknown[] };
    expect(branch.nodes.length).toBeGreaterThan(15);
  });

  test('tree', async () => {
    await access('/tree');
    const full = (await parity.same(`${base}/tree`, { cookie: owner, status: 200 })) as { forest: unknown[] };
    expect(full.forest.map((root) => (root as { ref: string }).ref)).toEqual(['PRD-001', 'FB-001']);
    for (const id of ['PRD-001', 'PRD-002', 'SDD-001', 'WO-001', 'ART-001', 'FB-001']) await parity.same(`${base}/tree?root=${id}`, { cookie: owner, status: 200 });
    await parity.same(`${base}/tree?root=PRD-999`, { cookie: owner, status: 404 });
    for (const query of ['root=', 'root=nope', 'root=PRD-1', 'root=PRD-001&root=PRD-002', 'root=PRD-%D9%A1%D9%A2%D9%A3']) {
      await parity.same(`${base}/tree?${query}`, { cookie: owner, status: 400 });
    }
    await parity.same(`${base}/tree?root=nope`, { cookie: outsider, status: 404 });
    await parity.same(`${emptyBase}/tree?other=1`, { cookie: owner, status: 200 });
    await parity.same(`${emptyBase}/tree?root=PRD-001`, { cookie: owner, status: 404 });
  });

  test('the features-only tree and the branch without code (WO-1364)', async () => {
    const get = async (path: string) => JSON.stringify(await parity.same(`${base}${path}`, { cookie: owner, status: 200 }));
    for (const path of ['/tree?scope=features', '/tree?scope=features&root=PRD-001', '/branch/PRD-001?scope=orders', '/branch/WO-001?scope=orders']) {
      const body = await get(path);
      expect(body).toContain('PRD-001');
      expect(body).not.toContain('code:');
      expect(body.includes('WO-00')).toBe(path.includes('/branch/'));
    }
    for (const path of ['/tree?scope=other', '/branch/PRD-001?scope=other']) await parity.same(`${base}${path}`, { cookie: owner, status: 400 });
  });

  test('search', async () => {
    await access('/search?q=b%C3%BAsqueda');
    const found = async (query: string) => ((await parity.same(`${base}/search?${query}`, { cookie: owner, status: 200 })) as { results: unknown[] }).results.length;
    expect(await found('q=B%C3%9ASQUEDA+%C3%A1rbol')).toBeGreaterThan(3);
    expect(await found('q=b%C3%BAsqueda&limit=1')).toBe(1);
    expect(await found('q=b%C3%BAsqueda&label=Blueprint&limit=100')).toBe(1);
    // Nothing to search for, stopwords only, and the syntax of the index.
    for (const q of ['a', 'con+para+the', '%7C%40%28%29*%22%27-%7E%25%3A%5C', 'cancion', 'can%00ci%C3%B3n+2026', `${'x'.repeat(300)}`]) await found(`q=${q}`);
    await found('q=hija&other=1&limit=0x10');
    for (const query of ['', 'q=', `q=${'x'.repeat(301)}`, 'q=a&q=b', 'q=a&label=Commit', 'q=a&label=', 'q=a&limit=0', 'q=a&limit=101', 'q=a&limit=1.5']) {
      await parity.same(`${base}/search?${query}`, { cookie: owner, status: 400 });
    }
    await parity.same(`${base}/search`, { cookie: outsider, status: 404 });
    await parity.same(`${emptyBase}/search?q=algo`, { cookie: owner, status: 200 });
  });

  test('work orders', async () => {
    await access('/work-orders');
    type Page = { items: { id: string }[]; total: number };
    const ids = async (query: string) => ((await parity.same(`${base}/work-orders?${query}`, { cookie: owner, status: 200 })) as Page).items.map((item) => item.id);
    // Archived ones are left out unless asked for.
    expect(await ids('')).toEqual(['WO-001', 'WO-002', 'WO-003']);
    expect(await ids('status=archived')).toEqual(['WO-004']);
    expect(await ids('status=done')).toEqual(['WO-001']);
    expect(await ids('blueprint=ADR-001')).toEqual(['WO-001', 'WO-003']);
    expect(await ids('actorKind=agent')).toEqual(['WO-001']);
    expect(await ids('actorKind=dev')).toEqual(['WO-003']);
    expect(await ids('actorKind=unassigned')).toEqual(['WO-002']);
    expect(await ids('assignedTo=dev%3Aana')).toEqual(['WO-003']);
    for (const q of ['B%C3%9ASQUEDA', 'tercera+%C3%B1', 'adr-001', 'AGENT%3A', 'wo-00', '%27%22%5C%24', 'a%00b']) await ids(`q=${q}`);
    expect(await ids('limit=1&offset=1')).toEqual(['WO-002']);
    expect(await ids('offset=9007199254740991')).toEqual([]);
    await ids('status=pending&blueprint=SDD-001&actorKind=unassigned&q=seg&limit=200&offset=&other=1');
    for (const query of ['status=', 'status=todo', 'blueprint=nope', 'actorKind=human', 'assignedTo=', `assignedTo=${'x'.repeat(201)}`, 'q=', `q=${'x'.repeat(301)}`, 'q=a&q=b', 'limit=0', 'limit=201', 'offset=-1', 'offset=a']) {
      await parity.same(`${base}/work-orders?${query}`, { cookie: owner, status: 400 });
    }
    await parity.same(`${base}/work-orders?limit=0`, { cookie: outsider, status: 404 });
    await parity.same(`${emptyBase}/work-orders`, { cookie: owner, status: 200 });
  });
});
