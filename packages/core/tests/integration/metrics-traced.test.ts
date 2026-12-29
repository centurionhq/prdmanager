import { describe, expect, test } from 'vitest';
import type { ParsedDoc } from '../../src/domain/schema.js';
import type { GovernedState } from '../../src/sync/monitor.js';
import { createFixtureRepo, doc, openTestDb, removeDir, testConfig } from '@prdm/testkit';

/** Qué features cuentan como trazadas en `metricsRaw`: las que llegan a código gobernado a 25 saltos o menos. */
function feature(id: string, justifiedBy: readonly string[] = []): ParsedDoc {
  const link = justifiedBy.length === 0 ? '' : `\njustified_by: [${justifiedBy.join(', ')}]`;
  return doc(`id: ${id}\ntype: PRD\ntitle: ${id}${link}`, 'feature');
}

const DESIGN = doc('id: SDD-001\ntype: SDD\ntitle: Design\narchitects: [PRD-001]\nimpacts_paths: ["src/a/**"]', 'design');
const GOVERNED: GovernedState & { hash: string | null } = { blueprintId: 'SDD-001', key: 'src/a/x.ts', path: 'src/a/x.ts', symbol: null, status: 'synced', reason: 'unchanged', hash: null };

async function tracedByFeature(docs: ParsedDoc[]): Promise<Map<string, boolean>> {
  const root = createFixtureRepo();
  const { db, store } = await openTestDb(testConfig(root));
  try {
    await store.writeSnapshot({ docs, governed: [GOVERNED], reviewNeeded: [], commits: [] });
    const { features } = await store.metricsRaw();
    return new Map(features.map((f) => [f.id, f.traced]));
  } finally {
    await db.close();
    removeDir(root);
  }
}

const featureId = (n: number): string => `PRD-${String(n).padStart(3, '0')}`;

describe('store.metricsRaw: features trazadas', () => {
  test('follows the chain of features up to 25 hops and no further', async () => {
    const chain = Array.from({ length: 27 }, (_, i) => feature(featureId(i + 1), i === 0 ? [] : [featureId(i)]));

    const traced = await tracedByFeature([...chain, DESIGN]);

    expect([1, 2, 26].map((n) => traced.get(featureId(n)))).toEqual([true, true, true]);
    expect(traced.get(featureId(27))).toBe(false);
  });

  test('answers for densely linked features that never reach code', async () => {
    // Todas con todas: probar cada camino posible para concluir que no hay código no termina nunca.
    const cluster = Array.from({ length: 14 }, (_, i) => feature(featureId(i + 2), Array.from({ length: i }, (_, j) => featureId(j + 2))));

    const traced = await tracedByFeature([feature('PRD-001'), ...cluster, DESIGN]);

    expect(traced.get('PRD-001')).toBe(true);
    expect([...traced.values()].filter(Boolean)).toHaveLength(1);
  });
});
