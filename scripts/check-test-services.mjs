#!/usr/bin/env node
/**
 * PRD-008 §4.2 (WO-401): `npm run test:services:check`. Exits 0 only if the Neo4j, FalkorDB and Postgres test
 * instances are reachable with the credentials in `.env` (`NEO4J_TEST_URI`, `FALKORDB_PASSWORD`, `DATABASE_TEST_URL`,
 * `DATABASE_TEST_MIGRATION_URL`) — the same variables `packages/testkit/src/db.ts` and `pg.ts`
 * already read. Used by the pre-push hook (SDD-017 §4.4) to fail fast with an actionable
 * message instead of letting a test file hang or error obscurely.
 *
 * Usage: node scripts/check-test-services.mjs
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { FalkorDB } from 'falkordb';
import neo4j from 'neo4j-driver';
import pg from 'pg';

const ROOT = resolve(import.meta.dirname, '..');
const ENV_FILE = resolve(ROOT, '.env');

// Never overrides the real environment. NEO4J_TEST_URI has a default, but the one in .env comes first.
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

async function checkNeo4j() {
  const uri = process.env.NEO4J_TEST_URI ?? 'neo4j://127.0.0.1:7688';
  const password = process.env.NEO4J_PASSWORD;
  if (!password) return `NEO4J_PASSWORD is not set (see .env.example)`;
  const driver = neo4j.driver(uri, neo4j.auth.basic('neo4j', password));
  try {
    await driver.verifyConnectivity();
    return null;
  } catch (err) {
    return `neo4j-test unreachable at ${uri}: ${err.message}`;
  } finally {
    await driver.close();
  }
}

async function checkFalkorDb() {
  const password = process.env.FALKORDB_PASSWORD;
  if (!password) return `FALKORDB_PASSWORD is not set (see .env.example)`;
  const port = Number(process.env.PRDM_FALKORDB_TEST_PORT ?? 6380);
  try {
    const db = await FalkorDB.connect({ password, socket: { host: '127.0.0.1', port, reconnectStrategy: false } });
    await db.close();
    return null;
  } catch (err) {
    return `falkordb-test unreachable at 127.0.0.1:${port}: ${err.message}`;
  }
}

async function checkPostgres(name, envVar) {
  const connectionString = process.env[envVar];
  if (!connectionString) return `${envVar} is not set (see .env.example)`;
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
  try {
    await pool.query('SELECT 1');
    return null;
  } catch (err) {
    return `${name} unreachable via ${envVar}: ${err.message}`;
  } finally {
    await pool.end();
  }
}

async function main() {
  const [neo4jError, falkorError, appError, migrationError] = await Promise.all([
    checkNeo4j(),
    checkFalkorDb(),
    checkPostgres('postgres-test (prdm_app)', 'DATABASE_TEST_URL'),
    checkPostgres('postgres-test (prdm_owner)', 'DATABASE_TEST_MIGRATION_URL'),
  ]);
  const errors = [neo4jError, falkorError, appError, migrationError].filter((e) => e !== null);

  if (errors.length === 0) {
    console.log('test:services:check: neo4j-test, falkordb-test and postgres-test are reachable.');
    return;
  }
  console.error('test:services:check: some test services are not reachable:');
  for (const error of errors) console.error(`  - ${error}`);
  console.error('Run "npm run test:services" to start them.');
  process.exitCode = 1;
}

await main();
