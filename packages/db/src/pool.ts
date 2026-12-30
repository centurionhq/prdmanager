import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import * as schema from './schema.js';

export interface PgConfig {
  /** `postgres://user:password@host:port/database`; the app connects as `prdm_app` (SDD-006 §Aislamiento). */
  connectionString: string;
  /** Defaults to 10; kept small since the MVP runs a single server instance (ADR-006). */
  maxConnections?: number;
  /** How long a caller waits for a connection before failing; without a limit an exhausted pool hangs
   * every request (and shutdown) forever. Defaults to 30s. */
  connectionTimeoutMs?: number;
  /** Told about each connection Postgres drops; defaults to stderr. */
  onConnectionError?: (message: string) => void;
}

const DEFAULT_CONNECTION_TIMEOUT_MS = 30_000;

export type PgDatabase = NodePgDatabase<typeof schema>;

/**
 * Creates a `pg` connection pool from an already-validated config. Building a `Pool` never opens a
 * socket by itself (`pg` connects lazily on the first query), so this is safe to call from unit tests
 * without a reachable database.
 */
export function createPool(config: PgConfig): Pool {
  const options: PoolConfig = {
    connectionString: config.connectionString,
    max: config.maxConnections ?? 10,
    connectionTimeoutMillis: config.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS,
  };
  const pool = new Pool(options);
  handleConnectionErrors(pool, config.onConnectionError ?? ((message) => console.error(message)));
  return pool;
}

/**
 * A connection Postgres drops (restart, failover, `pg_terminate_backend`) emits `error`, which ends the
 * process if nobody listens. `pg-pool` only listens while a client is idle, so each client gets its own
 * listener for its whole life; the pool already discards a broken client on its own and opens another.
 * Only the code is logged: the error object `pg-pool` hands over carries the client, password included.
 */
function handleConnectionErrors(pool: Pool, log: (message: string) => void): void {
  pool.on('connect', (client) => {
    client.on('error', (error: Error & { code?: string }) => log(`[prdm-db] Postgres connection lost (${error.code ?? error.name})`));
  });
  // The idle client's own listener already logged it.
  pool.on('error', () => {});
}

/** Wraps a pool with the Drizzle query builder bound to this package's (still empty) schema. */
export function connect(pool: Pool | PoolClient): PgDatabase {
  return drizzle(pool, { schema });
}
