import { describe, expect, test } from 'vitest';
import {
  dbWorkersForInvocation,
  defaultDbWorkers,
  detectDbWorkers,
  e2eWorkerCount,
  repoEnv,
  unitWorkerCount,
  workerDatabaseName,
} from '../../../../scripts/test-workers-lib.mjs';

describe('defaultDbWorkers', () => {
  test('leaves two cores free, up to 6', () => {
    expect(defaultDbWorkers({}, 12)).toBe(6);
    expect(defaultDbWorkers({}, 4)).toBe(2);
    expect(defaultDbWorkers({}, 1)).toBe(1);
  });

  test('PRDM_TEST_DB_WORKERS overrides the cores, up to 8', () => {
    expect(defaultDbWorkers({ PRDM_TEST_DB_WORKERS: '3' }, 64)).toBe(3);
    expect(defaultDbWorkers({ PRDM_TEST_DB_WORKERS: '40' }, 64)).toBe(8);
    expect(defaultDbWorkers({ PRDM_TEST_DB_WORKERS: '1' }, 64)).toBe(1);
  });

  test.each(['', '0', '-2', 'many', '2.5'])('ignores an override of "%s"', (value) => {
    expect(defaultDbWorkers({ PRDM_TEST_DB_WORKERS: value }, 6)).toBe(4);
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
  const env = { PRDM_TEST_DB_SLOTS: '3' };
  const argv = (args: string) => ['node', 'vitest', ...args.split(' ')];

  test.each(['run --project db', 'run --project=db', 'related --run --project db src/a.ts'])('runs "%s" on every database', (args) => {
    expect(dbWorkersForInvocation(argv(args), env)).toBe(3);
  });

  // Unit and db workers would share VITEST_POOL_ID slots, and with them a database.
  test.each(['run', 'run --coverage', 'run --project unit-node --project db', 'run --project=db --project=unit-jsdom'])(
    'keeps db serial for "%s", which may also run unit projects',
    (args) => {
      expect(dbWorkersForInvocation(argv(args), env)).toBe(1);
    },
  );

  test('is serial without worker databases', () => {
    expect(dbWorkersForInvocation(argv('run --project db'), {})).toBe(1);
  });
});

test('every worker has its own database next to the configured one', () => {
  expect(workerDatabaseName('postgres://u:p@127.0.0.1:5433/prdm', 2)).toBe('prdm_w2');
});

describe('detectDbWorkers', () => {
  const all = ['prdm', 'prdm_w1', 'prdm_w2', 'prdm_w3', 'prdm_w4'];
  const base = { DATABASE_TEST_MIGRATION_URL: 'postgres://u:p@127.0.0.1:5433/prdm' };
  const detect = (env: Record<string, string> = {}, databases: string[] | Error = all) =>
    detectDbWorkers({
      env: { ...base, ...env },
      listDatabases: async () => {
        if (databases instanceof Error) throw databases;
        return databases;
      },
    });

  test('one worker per consecutive database', async () => {
    expect(await detect()).toBe(4);
    expect(await detect({}, ['prdm_w1', 'prdm_w2', 'prdm_w4'])).toBe(2);
    expect(await detect({ PRDM_TEST_DB_WORKERS: '2' })).toBe(2);
  });

  test('is serial without worker databases or without Postgres', async () => {
    expect(await detect({}, ['prdm'])).toBe(1);
    expect(await detect({}, new Error('ECONNREFUSED'))).toBe(1);
    expect(await detect({ PRDM_TEST_DB_WORKERS: '1' })).toBe(1);
  });

  test('takes an explicit PRDM_TEST_DB_SLOTS as is', async () => {
    expect(await detect({ PRDM_TEST_DB_SLOTS: '5' })).toBe(5);
  });
});

test('e2e uses at most 4 workers, and one when serial', () => {
  expect([1, 2, 6].map(e2eWorkerCount)).toEqual([1, 2, 4]);
});

// The wrapper reads .env to find the databases, and must not hand the rest of it (API keys, the public URL) to
// the tests it starts.
test('repoEnv merges .env under the real environment without touching either', () => {
  const env = { FALKORDB_PASSWORD: 'real' };
  expect(repoEnv(env, 'FALKORDB_PASSWORD=file\nDEEPSEEK_API_KEY=k\n')).toEqual({ FALKORDB_PASSWORD: 'real', DEEPSEEK_API_KEY: 'k' });
  expect(env).toEqual({ FALKORDB_PASSWORD: 'real' });
});
