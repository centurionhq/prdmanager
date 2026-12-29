import { describe, expect, test, vi } from 'vitest';
import type { Driver } from 'neo4j-driver';
import { METRICS_TIMEOUT_MS, metricsRaw, untracedCommits } from '../../src/graph/store-read.js';

function fakeDriver(record: Record<string, unknown> | null) {
  const executeQuery = vi.fn().mockResolvedValue({ records: record ? [{ toObject: () => record }] : [] });
  return { driver: { executeQuery } as unknown as Driver, executeQuery };
}

/** Sin límite, una consulta que no termina sigue ocupando Neo4j después de que el navegador se fue. */
describe('lecturas de indicadores', () => {
  test('metricsRaw carries a transaction timeout', async () => {
    const { driver, executeQuery } = fakeDriver({});

    await metricsRaw(driver, 'neo4j', 'prj_1');

    expect(executeQuery.mock.calls[0]?.[2]).toMatchObject({ transactionConfig: { timeout: METRICS_TIMEOUT_MS } });
  });

  test('untracedCommits carries a transaction timeout', async () => {
    const { driver, executeQuery } = fakeDriver(null);

    await untracedCommits(driver, 'neo4j', 'prj_1');

    expect(executeQuery.mock.calls[0]?.[2]).toMatchObject({ transactionConfig: { timeout: METRICS_TIMEOUT_MS } });
  });
});
