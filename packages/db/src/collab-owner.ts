/**
 * Which server writes the collaborative state (`doc_updates`, `documents.working_state`,
 * `pending_editable_patch`, `last_validation`): the Node server or the Rust one (WO-1345, migration 0113).
 * Call these first in the transaction that writes.
 */
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { PgDatabase } from './pool.js';

export type CollabOwner = 'node' | 'rust';

export interface CollabOwnerState {
  owner: CollabOwner;
  epoch: number;
}

/** Fails the transaction unless Node owns the collaboration; the owner cannot change until it ends. */
export async function assertNodeOwnsCollab(tx: PgDatabase): Promise<void> {
  await tx.execute(sql`SELECT collab_assert_owner('node')`);
}

/** For a write that only leaves work for the owner (the pending patch): either server may, and the owner
 * cannot change until the transaction ends. */
export async function lockCollabOwner(tx: PgDatabase): Promise<void> {
  await tx.execute(sql`SELECT collab_lock_owner()`);
}

/** Needs `prdm_owner`. Waits (10 s at most) for the writes under way. */
export async function switchCollabOwner(pool: Pool, owner: CollabOwner): Promise<CollabOwnerState> {
  const { rows } = await pool.query<{ owner: CollabOwner; epoch: string }>('SELECT owner, epoch FROM collab_switch_owner($1)', [owner]);
  return toState(rows[0]);
}

export async function readCollabOwner(pool: Pool): Promise<CollabOwnerState> {
  const { rows } = await pool.query<{ owner: CollabOwner; epoch: string }>('SELECT owner, epoch FROM collab_owner');
  return toState(rows[0]);
}

function toState(row: { owner: CollabOwner; epoch: string } | undefined): CollabOwnerState {
  return row ? { owner: row.owner, epoch: Number(row.epoch) } : { owner: 'node', epoch: 0 };
}
