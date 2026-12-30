import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { testFalkorConfig } from '@prdm/testkit';

const NO_FILE = join('/nonexistent', '.env');
const env = { FALKORDB_PASSWORD: 'x' };

describe('testFalkorConfig', () => {
  test('defaults to falkordb-test', () => {
    expect(testFalkorConfig(env, NO_FILE)).toMatchObject({ host: '127.0.0.1', port: 6380, password: 'x' });
  });

  test('each run and each worker get a namespace of their own', () => {
    const of = (extra: NodeJS.ProcessEnv) => testFalkorConfig({ ...env, ...extra }, NO_FILE).namespace;
    expect(of({ PRDM_TEST_RUN: 'r1', VITEST_POOL_ID: '2' })).toBe('r1_2');
    expect(of({ PRDM_TEST_RUN: 'r1', TEST_PARALLEL_INDEX: '1' })).toBe('r1_1');
    expect(of({ PRDM_TEST_RUN: 'r2', VITEST_POOL_ID: '2' })).toBe('r2_2');
  });

  test('refuses the port of the development instance', () => {
    expect(() => testFalkorConfig({ ...env, PRDM_FALKORDB_TEST_PORT: '6379' }, NO_FILE)).toThrow(/development/);
  });
});
