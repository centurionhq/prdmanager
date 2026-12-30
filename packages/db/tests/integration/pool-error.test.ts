import { createPool } from '@prdm/db';
import { openTestPg, testPgConfig, type PgTestDb } from '@prdm/testkit';
import type { Pool, PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

let pg: PgTestDb;
let pool: Pool;
const log = vi.fn<(message: string) => void>();

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await pool.end();
  log.mockReset();
});

afterAll(async () => {
  await pg.close();
});

async function backendPid(client: Pool | PoolClient): Promise<number> {
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return rows[0]!.pid;
}

/** What a Postgres restart does to every open connection. */
async function terminate(pid: number): Promise<void> {
  await pg.ownerPool.query('SELECT pg_terminate_backend($1)', [pid]);
  await vi.waitFor(() => expect(log).toHaveBeenCalled());
}

function expectSafeLog(): void {
  const { password } = new URL(testPgConfig().appUrl);
  for (const [message] of log.mock.calls) {
    expect(message).toContain('Postgres connection lost');
    expect(message).not.toContain('postgres://');
    expect(message).not.toContain(password);
  }
}

describe('createPool when Postgres drops a connection', () => {
  test('an idle connection is logged and replaced', async () => {
    pool = createPool({ connectionString: testPgConfig().appUrl, maxConnections: 1, onConnectionError: log });
    const pid = await backendPid(pool);

    await terminate(pid);

    expect(await backendPid(pool)).not.toBe(pid);
    expectSafeLog();
  });

  test('a checked-out connection is logged, rejects its queries and is discarded on release', async () => {
    pool = createPool({ connectionString: testPgConfig().appUrl, maxConnections: 1, onConnectionError: log });
    const client = await pool.connect();
    const pid = await backendPid(client);

    await terminate(pid);

    await expect(client.query('SELECT 1')).rejects.toThrow();
    client.release();
    expect(await backendPid(pool)).not.toBe(pid);
    expectSafeLog();
  });
});
