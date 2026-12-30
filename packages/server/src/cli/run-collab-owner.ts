#!/usr/bin/env node
/**
 * `npm run collab:owner -- [status|node|rust]`: which server writes the collaborative state (WO-1345). The
 * switch needs `DATABASE_MIGRATION_URL` (`prdm_owner`) and waits for the writes under way. A server that
 * keeps documents open is not told: restart it after switching. To move a live installation use
 * `scripts/collab-cutover.sh` (`docs/model/collab-cutover.md`).
 */
import process from 'node:process';
import { createPool, readCollabOwner, switchCollabOwner } from '@prdm/db';

async function main(): Promise<void> {
  const [wanted = 'status', ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (wanted !== 'status' && wanted !== 'node' && wanted !== 'rust')) {
    throw new Error('usage: collab:owner -- [status|node|rust]');
  }
  const connectionString = process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) throw new Error('DATABASE_MIGRATION_URL must be set');
  const pool = createPool({ connectionString });
  try {
    const state = wanted === 'status' ? await readCollabOwner(pool) : await switchCollabOwner(pool, wanted);
    console.log(`collaboration owner: ${state.owner} (epoch ${state.epoch})`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('[collab:owner]', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
