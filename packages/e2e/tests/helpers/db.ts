/**
 * The test services of `npm run test:services`: a Postgres database per parallel worker and a graph
 * namespace per run and worker. Never the development ones: these are emptied.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID, scryptSync, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { binary, onlyEnv, ROOT } from './bin.js';

const ENV_FILE = resolve(ROOT, '.env');

export interface PgTestDb {
  /** The owner of the schema: fixtures and assertions go through it, past row level security. */
  ownerPool: pg.Pool;
  close(): Promise<void>;
}

function loadEnv(): void {
  // Never overrides what the environment already has.
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

/** Points this process at the database of one parallel worker (`<name>_w<slot>`). */
export function useWorkerDb(slot: number): void {
  const slots = Number(process.env.PRDM_TEST_DB_SLOTS ?? 1);
  if (!(slots > 1)) return;
  loadEnv();
  if (!(slot >= 1 && slot <= slots)) throw new Error(`no test database for worker ${slot}: PRDM_TEST_DB_SLOTS is ${slots}`);
  for (const name of ['DATABASE_TEST_URL', 'DATABASE_TEST_MIGRATION_URL']) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} must be set`);
    const url = new URL(value);
    url.pathname = `${url.pathname.replace(/_w\d+$/, '')}_w${slot}`;
    process.env[name] = url.toString();
  }
}

export function testPgConfig(): { migrationUrl: string; appUrl: string } {
  loadEnv();
  const migrationUrl = process.env.DATABASE_TEST_MIGRATION_URL;
  const appUrl = process.env.DATABASE_TEST_URL;
  if (!migrationUrl || !appUrl) throw new Error('DATABASE_TEST_MIGRATION_URL and DATABASE_TEST_URL must be set (see .env.example)');
  if (migrationUrl === process.env.DATABASE_MIGRATION_URL || appUrl === process.env.DATABASE_URL) {
    throw new Error('refusing to run destructive tests against the development Postgres instance');
  }
  return { migrationUrl, appUrl };
}

export function testFalkorConfig(): { host: string; port: number; password: string; namespace: string } {
  loadEnv();
  const password = process.env.FALKORDB_PASSWORD;
  if (!password) throw new Error('FALKORDB_PASSWORD is not set (see .env.example)');
  const port = Number(process.env.PRDM_FALKORDB_TEST_PORT || 6380);
  if (port === Number(process.env.PRDM_FALKORDB_PORT || 6379)) throw new Error('refusing to run destructive tests against the development FalkorDB instance');
  const namespace = `${process.env.PRDM_TEST_RUN || `p${process.pid}`}_${process.env.TEST_PARALLEL_INDEX || '0'}`;
  return { host: '127.0.0.1', port, password, namespace };
}

/** `prdm-server <command>` as the owner of the test schema. */
export function serverCommand(...args: string[]): void {
  execFileSync(binary('prdm-server'), ['--env-file', '/dev/null', ...args], {
    env: onlyEnv({ DATABASE_MIGRATION_URL: testPgConfig().migrationUrl }),
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

/** Publishes every project's graph from what is in Postgres, as `prdm-server graph-rebuild` does on an install. */
export function rebuildGraph(): void {
  const falkor = testFalkorConfig();
  execFileSync(binary('prdm-server'), ['--env-file', '/dev/null', 'graph-rebuild'], {
    env: onlyEnv({
      DATABASE_URL: testPgConfig().appUrl,
      FALKORDB_HOST: falkor.host,
      PRDM_FALKORDB_PORT: String(falkor.port),
      FALKORDB_PASSWORD: falkor.password,
      FALKORDB_GRAPH_NAMESPACE: falkor.namespace,
    }),
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

/** Migrated, empty, and with the collaboration owned by Rust, as an install is. */
export async function openTestPg(): Promise<PgTestDb> {
  const ownerPool = new pg.Pool({ connectionString: testPgConfig().migrationUrl });
  try {
    serverCommand('migrate');
    // In the order the tables were made, so that two writers lock them in one order.
    const { rows } = await ownerPool.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.oid`,
    );
    await ownerPool.query(`TRUNCATE TABLE ${rows.map((row) => `"public"."${row.name}"`).join(', ')} RESTART IDENTITY CASCADE`);
    serverCommand('collab-owner', 'rust');
  } catch (error) {
    await ownerPool.end();
    throw error;
  }
  return { ownerPool, close: () => ownerPool.end() };
}

export interface SeededUser {
  id: string;
  email: string;
}

/** `account.password` as `crates/server/src/auth/password.rs` reads it: the salt is its hex text. */
function passwordHash(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(password.normalize('NFKC'), salt, 64, { N: 16_384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt}:${key.toString('hex')}`;
}

export async function seedUser(db: PgTestDb, password: string): Promise<SeededUser> {
  const id = randomUUID();
  const email = `${randomUUID()}@example.test`;
  await db.ownerPool.query(`INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ($1, 'Test User', $2, now(), now())`, [id, email]);
  await db.ownerPool.query(
    `INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), id, passwordHash(password)],
  );
  return { id, email };
}

export async function createOrganization(db: PgTestDb): Promise<{ id: string; slug: string }> {
  const suffix = randomUUID();
  const organization = { id: `org_${suffix}`, slug: `test-org-${suffix}` };
  await db.ownerPool.query(`INSERT INTO organization (id, name, slug, "createdAt") VALUES ($1, $2, $3, now())`, [organization.id, `Test Org ${suffix}`, organization.slug]);
  return organization;
}

export async function createMember(db: PgTestDb, organizationId: string, userId: string, role: 'owner' | 'member'): Promise<void> {
  await db.ownerPool.query(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, $4, now())`, [`member_${randomUUID()}`, organizationId, userId, role]);
}

export async function createProject(db: PgTestDb, orgId: string): Promise<{ id: string; slug: string; name: string; graphProjectId: string }> {
  const suffix = randomUUID();
  const project = { id: randomUUID(), slug: `test-project-${suffix}`, name: `Test Project ${suffix}`, graphProjectId: `prj_${suffix.replace(/-/g, '').slice(0, 16)}` };
  await db.ownerPool.query(`INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES ($1, $2, $3, $4, $5)`, [project.id, orgId, project.slug, project.name, project.graphProjectId]);
  return project;
}
