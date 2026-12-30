/** How the FalkorDB store publishes a snapshot (shadow graph and `RENAME`). Needs `falkordb-test`. */
import { randomBytes } from 'node:crypto';
import { FalkorDB } from 'falkordb';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { testFalkorConfig } from '@prdm/testkit';
import { graphKey } from '../../src/graph/falkor/client.js';
import { FalkorGraphDatabase } from '../../src/graph/falkor/database.js';
import type { GraphSnapshot } from '../../src/graph/types.js';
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

let falkor: FalkorGraphDatabase;
/** The server as it is, to look at what no `GraphStore` shows: shadow graphs and expirations. */
let server: FalkorDB;
const keysOf = async (projectId: string) => (await server.list()).filter((key) => key.includes(projectId));
const liveKey = (projectId: string) => graphKey(projectId, testFalkorConfig().namespace);
const projects: string[] = [];
const project = () => {
  const created = newProject();
  projects.push(created.id);
  return created;
};

beforeAll(async () => {
  falkor = FalkorGraphDatabase.connect(testFalkorConfig());
  await falkor.verify();
  const { host, port, password } = testFalkorConfig();
  server = await FalkorDB.connect({ password, socket: { host, port } });
});

afterAll(async () => {
  for (const id of projects) await falkor?.dropProject(id);
  await falkor?.close();
  await server?.close();
});

describe('FalkorDB publication', () => {
  test('two namespaces of one instance do not see each other', async () => {
    const p = project();
    const other = FalkorGraphDatabase.connect({ ...testFalkorConfig(), namespace: `other_${p.id}` });
    try {
      await falkor.forProject(p).writeSnapshot(SNAPSHOT);
      expect(await other.forProject(p).getNode('PRD-001')).toBeNull();
      expect((await other.listProjects()).map((r) => r.id)).toEqual([]);
      expect((await falkor.listProjects()).map((r) => r.id)).toContain(p.id);
    } finally {
      await other.close();
    }
  });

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
    expect(await keysOf(p.id)).toEqual([liveKey(p.id)]);
  });

  test('the published graph does not inherit the expiry of its shadow', async () => {
    const p = project();
    await falkor.forProject(p).writeSnapshot(SNAPSHOT);
    expect(await (await server.connection).pTTL(liveKey(p.id))).toBe(-1);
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
