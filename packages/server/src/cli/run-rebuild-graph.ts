#!/usr/bin/env node
/**
 * `npm run graph:rebuild`: republishes every project from Postgres into FalkorDB (see `../graph-rebuild.ts`).
 * It only reads Postgres, so it can run while a server is up.
 */
import process from 'node:process';
import { FalkorGraphDatabase } from '@prdm/core';
import { createPool } from '@prdm/db';
import { rebuildGraph } from '../graph-rebuild.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

async function main(): Promise<void> {
  const pool = createPool({ connectionString: requireEnv('DATABASE_URL') });
  const graphDb = FalkorGraphDatabase.connect({
    host: process.env.FALKORDB_HOST || '127.0.0.1',
    port: Number(process.env.PRDM_FALKORDB_PORT || 6379),
    password: requireEnv('FALKORDB_PASSWORD'),
  });
  try {
    await graphDb.verify();
    const { rebuilt, failed } = await rebuildGraph(pool, graphDb, (line) => console.log(line));
    console.log(`graph rebuilt: ${rebuilt} project(s), ${failed.length} failed`);
    for (const failure of failed) console.error(`  ${failure}`);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await graphDb.close();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('[graph:rebuild] fatal error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
