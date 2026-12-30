/**
 * WO-1253: the FalkorDB store answers what the Neo4j one answers for the same snapshot. Needs `neo4j-test` and
 * `falkordb-test`. WO-1254 removes the Neo4j side.
 */
import { randomBytes } from 'node:crypto';
import { FalkorDB } from 'falkordb';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { testConfig, testFalkorConfig, createFixtureRepo, removeDir } from '@prdm/testkit';
import { Neo4jGraphDatabase } from '../../src/graph/database.js';
import { FalkorGraphDatabase } from '../../src/graph/falkor/database.js';
import type { GraphSnapshot, GraphStore, Subgraph } from '../../src/graph/types.js';
import { parseDocument } from '../../src/parser/frontmatter.js';

const newProject = () => ({ id: `prj_${randomBytes(8).toString('hex')}`, name: 'equivalence', root: '/tmp/equivalence' });

function doc(id: string, frontmatter = '', body = 'texto del documento') {
  const type = id.split('-')[0]!;
  const result = parseDocument(`---\nid: ${id}\ntype: ${type}\ntitle: 'Título de ${id}'\n${frontmatter}\n---\n${body}\n`, `docs/${id}.md`);
  if (!result?.ok) throw new Error(`${id}: ${result?.error}`);
  return result.doc;
}

const HOSTILE = 'comillas "dobles" \'simples\' \\ barra \\" $projectId {a:1} `tick` ñ\nsegunda línea\t"}) DETACH DELETE n //';

const DOCS = [
  doc('MRD-001'),
  doc('BC-001', 'justified_by: [FB-001]'),
  doc('PRD-001', 'evolves_from: [MRD-001]\njustified_by: [BC-001]\ntags: [grafo, sync]', HOSTILE),
  doc('PRD-002'), // no links, no blueprint: untraced
  doc('FR-001', 'implements: [PRD-001]\njustified_by: [BC-001]', 'la migración de las órdenes de trabajo'),
  doc('SDD-001', 'architects: [PRD-001, FR-001]\nimpacts_paths: ["src/**"]'),
  doc('ADR-001', 'architects: [PRD-001]'),
  doc('SDD-002', 'architects: [PRD-002]'), // no work orders, no code
  doc('WO-001', 'implements: [SDD-001, ADR-001]\nassigned_to: agent:test\nstatus: done\ncreated_at: 2026-01-02\ncompleted_at: 2026-02-03'),
  doc('WO-002', 'implements: [SDD-001]\nassigned_to: dev:ana\nstatus: in_progress'),
  doc('WO-003', 'implements: [ADR-001]'),
  doc('WO-004', 'implements: [SDD-001]\nstatus: archived'),
  { ...doc('WO-005', 'implements: [SDD-001]'), edges: [] }, // no blueprint at all
  doc('ART-001', 'provides_context_for: [PRD-001]'),
  doc('FB-001', 'informs: [MRD-001]'),
];

const commit = (n: number, refs: string[], files: string[], subject = 'feat: algo', parents = ['a']) => ({
  sha: `${n}`.repeat(40),
  author: 'ana',
  date: `2026-03-0${n}T10:00:00Z`,
  subject,
  refs,
  files,
  parents,
});

const SNAPSHOT: GraphSnapshot = {
  docs: DOCS,
  reviewNeeded: [{ blueprintId: 'SDD-001', featureId: 'PRD-001' }],
  governed: [
    { key: 'src/a.ts#f', path: 'src/a.ts', symbol: 'f', hash: 'h1', blueprintId: 'SDD-001', status: 'synced', reason: 'unchanged' },
    { key: 'src/b.ts', path: 'src/b.ts', symbol: null, hash: null, blueprintId: 'ADR-001', status: 'out_of_sync', reason: 'code_changed' },
  ] as GraphSnapshot['governed'],
  commits: [
    commit(1, ['WO-001'], ['src/a.ts']),
    commit(2, ['WO-001', 'WO-002'], ['src/a.ts']),
    commit(3, ['WO-005'], ['src/a.ts']), // refs that reach no feature
    commit(4, [], ['src/a.ts']),
    commit(5, [], ['docs/a.md']),
    commit(6, [], [], 'chore: tidy'),
    commit(7, [], [], 'sin prefijo'),
    commit(8, [], ['src/a.ts'], 'Merge', ['a', 'b']),
  ],
  commitsWindow: { branch: 'main', sha: 'abc', reportedAt: '2026-03-09T00:00:00Z' },
};

/** A second publication: documents, commits and code that go away must go away in both. */
const SMALLER: GraphSnapshot = { ...SNAPSHOT, docs: DOCS.filter((d) => !['WO-003', 'ART-001'].includes(d.node.id)), commits: SNAPSHOT.commits.slice(2), governed: SNAPSHOT.governed.slice(0, 1) };

const byJson = <T>(list: T[]): T[] => [...list].sort((a, b) => JSON.stringify(a, sortedKeys).localeCompare(JSON.stringify(b, sortedKeys)));
const sortedKeys = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
/** Neither engine promises an order for the elements of a subgraph. */
const subgraph = (g: Subgraph) => ({ nodes: byJson(g.nodes), edges: byJson(g.edges) });

const IDS = [...DOCS.map((d) => d.node.id), 'WO-999'];

/** Every read of the `GraphStore`, with the orders that are not part of its answer removed. */
async function readAll(store: GraphStore) {
  const out: Record<string, unknown> = {};
  for (const id of IDS) {
    const detail = await store.getNode(id);
    out[`getNode ${id}`] = detail && { node: detail.node, links: byJson(detail.links) };
    out[`branch ${id}`] = subgraph(await store.branch(id));
    out[`context ${id}`] = await store.workOrderContext(id);
  }
  out.fullGraph = subgraph(await store.fullGraph());
  for (const filter of [{}, { status: 'done' }, { blueprint: 'ADR-001' }]) out[`list ${JSON.stringify(filter)}`] = await store.listWorkOrders(filter);
  const filters = [
    {},
    { status: 'archived' },
    { status: 'done' },
    { blueprint: 'ADR-001' },
    { actorKind: 'agent' as const },
    { actorKind: 'dev' as const },
    { actorKind: 'unassigned' as const },
    { assignedTo: 'dev:ana' },
    { q: 'ADR-0' },
    { q: 'no-existe' },
    { limit: 2, offset: 1 },
  ];
  for (const filter of filters) {
    // The paginated view never promised an order for `blueprints`.
    const page = await store.queryWorkOrders(filter);
    out[`query ${JSON.stringify(filter)}`] = { ...page, items: page.items.map((item) => ({ ...item, blueprints: [...item.blueprints].sort() })) };
  }
  out.metrics = await store.metricsRaw();
  out.untraced = await store.untracedCommits();
  // Scoring differs between engines (accepted in the verification): the same documents are found.
  for (const text of ['migración', 'órdenes de trabajo', 'migracion', 'orden', 'grafo', 'the and']) {
    out[`search ${text}`] = (await store.search(text, { limit: 100 })).map(({ score: _score, ...hit }) => hit).sort((a, b) => a.id.localeCompare(b.id));
  }
  out['search labels'] = (await store.search('texto', { labels: ['WorkOrder'], limit: 100 })).map((hit) => hit.id).sort();
  return out;
}

let root: string;
let neo4j: Neo4jGraphDatabase;
let falkor: FalkorGraphDatabase;
/** The server as it is, to look at what no `GraphStore` shows: shadow graphs and expirations. */
let server: FalkorDB;
const keysOf = async (projectId: string) => (await server.list()).filter((key) => key.includes(projectId));
const projects: string[] = [];
const project = () => {
  const created = newProject();
  projects.push(created.id);
  return created;
};

beforeAll(async () => {
  root = createFixtureRepo();
  neo4j = Neo4jGraphDatabase.connect(testConfig(root).neo4j);
  await neo4j.migrate();
  falkor = FalkorGraphDatabase.connect(testFalkorConfig());
  await falkor.verify();
  const { host, port, password } = testFalkorConfig();
  server = await FalkorDB.connect({ password, socket: { host, port } });
});

afterAll(async () => {
  for (const id of projects) {
    await neo4j?.dropProject(id);
    await falkor?.dropProject(id);
  }
  await neo4j?.close();
  await falkor?.close();
  await server?.close();
  if (root) removeDir(root);
});

async function expectSameReads(reference: GraphStore, ported: GraphStore) {
  const expected = await readAll(reference);
  const actual = await readAll(ported);
  for (const [read, value] of Object.entries(expected)) expect.soft(actual[read], read).toStrictEqual(value);
}

describe('FalkorDB answers what Neo4j answers', () => {
  test('for a project that was never written', async () => {
    const p = project();
    await expectSameReads(neo4j.forProject(p), falkor.forProject(p));
  });

  test('for a claimed project with nothing in it', async () => {
    const p = project();
    await neo4j.claimProject(p);
    await falkor.claimProject(p);
    await expectSameReads(neo4j.forProject(p), falkor.forProject(p));
  });

  test('after a publication, a smaller one, and a clear', async () => {
    const p = project();
    const [reference, ported] = [neo4j.forProject(p), falkor.forProject(p)];
    for (const snapshot of [SNAPSHOT, SMALLER]) {
      await reference.writeSnapshot(snapshot);
      await ported.writeSnapshot(snapshot);
      await expectSameReads(reference, ported);
    }
    const record = async (db: Neo4jGraphDatabase | FalkorGraphDatabase) => {
      const { updatedAt: _updatedAt, ...rest } = (await db.listProjects()).find((r) => r.id === p.id)!;
      return rest;
    };
    expect(await record(falkor)).toStrictEqual(await record(neo4j));

    await reference.clear();
    await ported.clear();
    await expectSameReads(reference, ported);
    expect(await record(falkor)).toStrictEqual(await record(neo4j));
  });
});

describe('FalkorDB publication', () => {
  test('a reader sees the old graph or the new one, never a partial one', async () => {
    const store = falkor.forProject(project());
    await store.writeSnapshot(SNAPSHOT);
    const sizes = new Set<number>();
    let done = false;
    const writing = store.writeSnapshot(SMALLER).finally(() => (done = true));
    while (!done) sizes.add((await store.fullGraph()).nodes.length);
    await writing;
    const after = (await store.fullGraph()).nodes.length;
    await store.writeSnapshot(SNAPSHOT);
    const before = (await store.fullGraph()).nodes.length;
    expect([...sizes].filter((size) => size !== before && size !== after)).toEqual([]);
  });

  test('a failed publication leaves the live graph and no shadow behind', async () => {
    const p = project();
    const store = falkor.forProject(p);
    await store.writeSnapshot(SNAPSHOT);
    const before = await store.fullGraph();
    const broken = { ...SNAPSHOT, commits: [{ ...commit(1, [], []), sha: null }] } as unknown as GraphSnapshot;
    await expect(store.writeSnapshot(broken)).rejects.toThrow();
    expect(await store.fullGraph()).toStrictEqual(before);
    expect(await keysOf(p.id)).toEqual([`prdm:{${p.id}}`]);
  });

  test('the published graph does not inherit the expiry of its shadow', async () => {
    const p = project();
    await falkor.forProject(p).writeSnapshot(SNAPSHOT);
    expect(await (await server.connection).pTTL(`prdm:{${p.id}}`)).toBe(-1);
  });

  test('a change to the live graph during a publication rebuilds it instead of being overwritten blindly', async () => {
    const p = project();
    const store = falkor.forProject(p);
    await store.writeSnapshot(SNAPSHOT);
    const writing = store.writeSnapshot(SMALLER);
    const shadows = new Set<string>();
    const look = async () => (await keysOf(p.id)).filter((key) => key.includes(':tmp:'));
    while (shadows.size === 0) for (const key of await look()) shadows.add(key);
    await falkor.claimProject(p);
    let done = false;
    void writing.finally(() => (done = true));
    while (!done) for (const key of await look()) shadows.add(key);
    await writing;
    expect(shadows.size).toBe(2);
    expect(await store.getNode('WO-003')).toBeNull();
  });

  test('a claim from another checkout blocks writes until the owner claims it back', async () => {
    const owner = project();
    const other = { ...owner, root: '/tmp/other' };
    await falkor.forProject(owner).writeSnapshot(SNAPSHOT);
    await expect(falkor.forProject(other).writeSnapshot(SMALLER)).rejects.toThrow(/is bound to/);
    await expect(falkor.forProject(other).clear()).rejects.toThrow(/is bound to/);
    await falkor.claimProject(other);
    await falkor.forProject(other).writeSnapshot(SMALLER);
    await expect(falkor.forProject(owner).clear()).rejects.toThrow(/is bound to/);
  });

  test('a NUL character in a document does not break the publication', async () => {
    const store = falkor.forProject(project());
    await store.writeSnapshot({ ...SNAPSHOT, docs: [doc('PRD-001', '', 'antes\0después')] });
    expect((await store.getNode('PRD-001'))?.node.body).toContain('antesdespués');
  });
});
