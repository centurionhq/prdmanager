/** WO-1233 (ADR-018): the graph must stay within `docs/model/memory-budget.json`. Needs `falkordb-test`. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FalkorDB } from 'falkordb';
import { expect, test } from 'vitest';
import { testFalkorConfig } from '@prdm/testkit';
import { graphKey } from '../../src/graph/falkor/client.js';
import { FalkorGraphDatabase } from '../../src/graph/falkor/database.js';
import { parseDocument } from '../../src/parser/frontmatter.js';

const budget = JSON.parse(readFileSync(new URL('../../../../docs/model/memory-budget.json', import.meta.url), 'utf8')) as { graphPer100kNodesMiB: number };

/** A tenth of the unit of the budget: the engine reports the size of this graph alone, so it scales. */
const NODES = 10_000;
/** The average size of a document body in the sample of `docs/model/falkordb-verification.md`. */
const BODY = 'texto '.repeat(420);

test('the graph stays within its memory budget per 100.000 nodes', async () => {
  const parsed = parseDocument(`---\nid: WO-001\ntype: WO\ntitle: 'Orden de trabajo'\nimplements: [SDD-001]\n---\n${BODY}\n`, 'docs/WO-001.md');
  if (!parsed?.ok) throw new Error(parsed?.error);
  const { node, edges } = parsed.doc;
  const docs = Array.from({ length: NODES }, (_, i) => ({
    ...parsed.doc,
    node: { ...node, id: `WO-${i}` },
    edges: edges.map((edge) => ({ ...edge, from: `WO-${i}`, to: `WO-${(i + 1) % NODES}` })),
  }));

  const config = testFalkorConfig();
  const project = { id: `prj_${randomBytes(8).toString('hex')}`, name: 'budget', root: '/tmp/budget' };
  const falkor = FalkorGraphDatabase.connect(config);
  const server = await FalkorDB.connect({ password: config.password, socket: { host: config.host, port: config.port } });
  try {
    await falkor.forProject(project).writeSnapshot({ docs, reviewNeeded: [], governed: [], commits: [] });
    const reply = (await (await server.connection).sendCommand(['GRAPH.MEMORY', 'USAGE', graphKey(project.id, config.namespace)])) as unknown[];
    const megabytes = Number(reply[reply.indexOf('total_graph_sz_mb') + 1]);
    console.log(`graph memory: ${megabytes} MB for ${NODES} nodes`);

    expect(megabytes).toBeGreaterThan(0);
    expect((megabytes * 100_000) / NODES).toBeLessThanOrEqual(budget.graphPer100kNodesMiB);
  } finally {
    await falkor.dropProject(project.id);
    await falkor.close();
    await server.close();
  }
});
