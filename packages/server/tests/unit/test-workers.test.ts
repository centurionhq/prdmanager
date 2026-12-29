import { describe, expect, test } from 'vitest';
import {
  dbWorkersForInvocation,
  defaultDbWorkers,
  detectDbWorkers,
  e2eWorkerCount,
  repoEnv,
  unitWorkerCount,
  workerDatabaseName,
  workerNeo4jUri,
} from '../../../../scripts/test-workers-lib.mjs';

const GiB = 1024 ** 3;

describe('defaultDbWorkers', () => {
  test.each([
    [18, 6],
    [12, 4],
    [9.3, 3],
    [9, 2],
    [7, 1],
    [2, 1],
    [64, 6],
  ])('with %s GiB available beside neo4j-test starts %s', (gib, workers) => {
    expect(defaultDbWorkers({ env: {}, availableBytes: gib * GiB })).toBe(workers);
  });

  test('counts the memory of the workers already running as available, so a second run does not shrink them', () => {
    expect(defaultDbWorkers({ env: {}, availableBytes: 10.5 * GiB, running: 5 })).toBe(6);
  });

  test('PRDM_TEST_DB_WORKERS overrides memory, up to the number of services docker-compose.yml declares', () => {
    expect(defaultDbWorkers({ env: { PRDM_TEST_DB_WORKERS: '3' }, availableBytes: 64 * GiB })).toBe(3);
    expect(defaultDbWorkers({ env: { PRDM_TEST_DB_WORKERS: '40' }, availableBytes: 64 * GiB })).toBe(8);
    expect(defaultDbWorkers({ env: { PRDM_TEST_DB_WORKERS: '1' }, availableBytes: 64 * GiB })).toBe(1);
  });

  test.each(['', '0', '-2', 'many', '2.5'])('ignores an override of "%s"', (value) => {
    expect(defaultDbWorkers({ env: { PRDM_TEST_DB_WORKERS: value }, availableBytes: 12 * GiB })).toBe(4);
  });
});

describe('unitWorkerCount', () => {
  test('leaves two cores free, up to 6', () => {
    expect(unitWorkerCount({}, 12)).toBe(6);
    expect(unitWorkerCount({}, 4)).toBe(2);
    expect(unitWorkerCount({}, 1)).toBe(1);
  });

  test('stays serial on CI, whose runners are too small for the wall-clock tests to share', () => {
    expect(unitWorkerCount({ CI: 'true' }, 4)).toBe(1);
  });

  test('PRDM_TEST_UNIT_WORKERS overrides both', () => {
    expect(unitWorkerCount({ CI: 'true', PRDM_TEST_UNIT_WORKERS: '3' }, 4)).toBe(3);
  });
});

describe('dbWorkersForInvocation', () => {
  const env = { PRDM_TEST_NEO4J_URIS: 'neo4j://a,neo4j://b,neo4j://c' };
  const argv = (args: string) => ['node', 'vitest', ...args.split(' ')];

  test.each(['run --project db', 'run --project=db', 'related --run --project db src/a.ts'])('runs "%s" on every instance', (args) => {
    expect(dbWorkersForInvocation(argv(args), env)).toBe(3);
  });

  // Unit and db workers would share VITEST_POOL_ID slots, and with them a database.
  test.each(['run', 'run --coverage', 'run --project unit-node --project db', 'run --project=db --project=unit-jsdom'])(
    'keeps db serial for "%s", which may also run unit projects',
    (args) => {
      expect(dbWorkersForInvocation(argv(args), env)).toBe(1);
    },
  );

  test('is serial without instances', () => {
    expect(dbWorkersForInvocation(argv('run --project db'), {})).toBe(1);
  });
});

describe('worker names', () => {
  test('worker 1 keeps NEO4J_TEST_URI; the rest have their own port', () => {
    expect(workerNeo4jUri({ NEO4J_TEST_URI: 'neo4j://127.0.0.1:9999' }, 1)).toBe('neo4j://127.0.0.1:9999');
    expect(workerNeo4jUri({}, 1)).toBe('neo4j://127.0.0.1:7688');
    expect(workerNeo4jUri({}, 3)).toBe('neo4j://127.0.0.1:7703');
    expect(workerNeo4jUri({ PRDM_NEO4J_WORKER_PORT_PREFIX: '781' }, 3)).toBe('neo4j://127.0.0.1:7813');
  });

  test('every worker has its own database next to the configured one', () => {
    expect(workerDatabaseName('postgres://u:p@127.0.0.1:5433/prdm', 2)).toBe('prdm_w2');
  });
});

describe('detectDbWorkers', () => {
  const all = ['prdm', 'prdm_w1', 'prdm_w2', 'prdm_w3', 'prdm_w4'];
  const base = { DATABASE_TEST_MIGRATION_URL: 'postgres://u:p@127.0.0.1:5433/prdm' };
  const detect = (over: { env?: Record<string, string>; up?: number[]; databases?: string[] | Error }) =>
    detectDbWorkers({
      env: { ...base, ...over.env },
      probeNeo4j: async (uri) => (over.up ?? []).map((n) => workerNeo4jUri({}, n)).includes(uri),
      listDatabases: async () => {
        if (over.databases instanceof Error) throw over.databases;
        return over.databases ?? all;
      },
    });

  test('lists one URI per instance that answers and has its database', async () => {
    expect(await detect({ up: [1, 2, 3] })).toEqual([1, 2, 3].map((n) => workerNeo4jUri({}, n)));
  });

  test('stops at the first gap: slots are consecutive', async () => {
    expect(await detect({ up: [1, 2, 4] })).toHaveLength(2);
    expect(await detect({ up: [1, 2, 3], databases: ['prdm_w1', 'prdm_w2'] })).toHaveLength(2);
  });

  test.each([
    ['only the base instance answers', { up: [1] }],
    ['the worker databases are missing', { up: [1, 2], databases: ['prdm'] }],
    ['Postgres does not answer', { up: [1, 2], databases: new Error('ECONNREFUSED') }],
    ['the override asks for one', { up: [1, 2], env: { PRDM_TEST_DB_WORKERS: '1' } }],
  ])('falls back to serial (no URIs) when %s', async (_name, over) => {
    expect(await detect(over)).toEqual([]);
  });

  test('respects the override as a ceiling', async () => {
    expect(await detect({ up: [1, 2, 3, 4], env: { PRDM_TEST_DB_WORKERS: '2' } })).toHaveLength(2);
  });

  test('takes an explicit PRDM_TEST_NEO4J_URIS as is', async () => {
    expect(await detect({ env: { PRDM_TEST_NEO4J_URIS: 'neo4j://x:1,neo4j://x:2' } })).toEqual(['neo4j://x:1', 'neo4j://x:2']);
  });
});

test('e2e uses at most 4 of the instances, and one when serial', () => {
  expect(e2eWorkerCount([])).toBe(1);
  expect(e2eWorkerCount(['a', 'b'])).toBe(2);
  expect(e2eWorkerCount(['a', 'b', 'c', 'd', 'e', 'f'])).toBe(4);
});

// The wrapper reads .env to find the instances, and must not hand the rest of it (API keys, the public URL) to
// the tests it starts.
test('repoEnv merges .env under the real environment without touching either', () => {
  const env = { NEO4J_PASSWORD: 'real' };
  expect(repoEnv(env, 'NEO4J_PASSWORD=file\nDEEPSEEK_API_KEY=k\n')).toEqual({ NEO4J_PASSWORD: 'real', DEEPSEEK_API_KEY: 'k' });
  expect(env).toEqual({ NEO4J_PASSWORD: 'real' });
});
