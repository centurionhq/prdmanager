import { describe, expect, test, vi } from 'vitest';
import type { FalkorConnection } from '../../src/graph/falkor/client.js';
import { graphKey, isProjectKey } from '../../src/graph/falkor/client.js';
import { FalkorGraphStore } from '../../src/graph/falkor/store.js';
import { METRICS_TIMEOUT_MS } from '../../src/graph/read-shape.js';

const PROJECT = { id: 'prj_0123456789abcdef', name: 'demo', root: '/tmp/demo' };

function fakeConnection(rows: unknown[] = []) {
  const read = vi.fn().mockResolvedValue(rows);
  return { connection: { read, keyFor: graphKey } as unknown as FalkorConnection, read };
}

describe('FalkorGraphStore', () => {
  test('rejects an invalid project id at construction', () => {
    const { connection } = fakeConnection();
    expect(() => new FalkorGraphStore(connection, { ...PROJECT, id: 'not-a-project-id' })).toThrow(/invalid project id/);
  });

  /** Without a limit, a query that does not finish keeps the engine busy after the browser is gone. */
  test.each(['metricsRaw', 'untracedCommits'] as const)('%s carries a timeout', async (method) => {
    const { connection, read } = fakeConnection();
    await new FalkorGraphStore(connection, PROJECT)[method]();
    expect(read.mock.calls[0]?.[3]).toBe(METRICS_TIMEOUT_MS);
  });

  test('derives mirrorPath on read and keeps sourcePath', async () => {
    const { connection } = fakeConnection([{ id: 'WO-001', sourcePath: 'docs/work-orders/WO-001.md', createdAt: null }]);
    const [item] = await new FalkorGraphStore(connection, PROJECT).listWorkOrders();
    expect(item).toMatchObject({ mirrorPath: '.prdm/remote/docs/WO-001.md', sourcePath: 'docs/work-orders/WO-001.md' });
  });
});

describe('graph keys', () => {
  test('a namespace keeps its graphs apart', () => {
    expect(isProjectKey(graphKey(PROJECT.id))).toBe(true);
    expect(isProjectKey(graphKey(PROJECT.id, 'run_1'), 'run_1')).toBe(true);
    expect(isProjectKey(graphKey(PROJECT.id, 'run_1'))).toBe(false);
    expect(isProjectKey(graphKey(PROJECT.id), 'run_1')).toBe(false);
    expect(isProjectKey(`${graphKey(PROJECT.id)}:tmp:abc`)).toBe(false);
  });
});
