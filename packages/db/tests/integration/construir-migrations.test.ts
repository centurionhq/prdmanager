/**
 * SDD-140/ADR-012 data migrations, applied over pre-existing rows: the harness only ever migrates an empty
 * database, so each case builds its own scratch database, migrates it up to the previous step, seeds it and
 * then applies the rest.
 */
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createPool, MIGRATIONS_FOLDER, runMigrations } from '@prdm/db';
import { testPgConfig } from '@prdm/testkit';
import type { Pool } from 'pg';
import { afterEach, describe, expect, test } from 'vitest';

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A copy of the migrations folder whose journal stops right before `firstPendingIdx`. */
async function migrationsBefore(firstPendingIdx: number): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'prdm-migrations-'));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: { idx: number }[] };
  await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < firstPendingIdx) }));
  return folder;
}

async function scratchDatabase(): Promise<Pool> {
  const { migrationUrl } = testPgConfig();
  const name = `prdm_scratch_${randomUUID().replaceAll('-', '')}`;
  const admin = createPool({ connectionString: migrationUrl });
  cleanups.push(() => admin.end());
  await admin.query(`CREATE DATABASE ${name}`);
  cleanups.push(() => admin.query(`DROP DATABASE ${name} WITH (FORCE)`));
  const url = new URL(migrationUrl);
  url.pathname = `/${name}`;
  const pool = createPool({ connectionString: url.toString() });
  // `end()` can resolve while a backend is still closing; the forced drop then kills it, and the FATAL it sends
  // back would surface as an uncaught error.
  pool.on('error', () => undefined);
  cleanups.push(() => pool.end());
  return pool;
}

/** One organization, user, project and document, plus a conversation in the pre-SDD-140 shape. */
async function seedLegacyConversation(pool: Pool): Promise<{ orgId: string; userId: string; projectId: string; documentId: string; conversationId: string }> {
  const orgId = `org_${randomUUID()}`;
  const userId = `user_${randomUUID()}`;
  const projectId = randomUUID();
  const documentId = randomUUID();
  const conversationId = randomUUID();
  await pool.query(`INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ($1, 'Org', $1, now())`, [orgId]);
  await pool.query(`INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ($1::text, 'U', $1::text || '@example.com', now(), now())`, [userId]);
  await pool.query(`INSERT INTO "projects" (id, org_id, slug, name, graph_project_id) VALUES ($1, $2, 'p', 'P', $3)`, [projectId, orgId, `prj_${projectId.replaceAll('-', '').slice(0, 16)}`]);
  await pool.query(
    `INSERT INTO "documents" (id, org_id, project_id, doc_id, kind, title, source_path, origin) VALUES ($1, $2, $3, 'PRD-001', 'PRD', 'T', 'docs/prd/PRD-001.md', 'collab')`,
    [documentId, orgId, projectId],
  );
  await pool.query(`INSERT INTO "agent_conversations" (id, org_id, document_id, owner_id) VALUES ($1, $2, $3, $4)`, [conversationId, orgId, documentId, userId]);
  return { orgId, userId, projectId, documentId, conversationId };
}

describe('Construir migrations over existing data (SDD-140)', () => {
  test('WO-893: an existing conversation gets its project_id from its document and keeps forced RLS', async () => {
    const pool = await scratchDatabase();
    await runMigrations(connect(pool), await migrationsBefore(26));
    const seeded = await seedLegacyConversation(pool);

    await runMigrations(connect(pool));

    const { rows } = await pool.query(`SELECT project_id, document_id, title, plan, card FROM agent_conversations WHERE id = $1`, [seeded.conversationId]);
    expect(rows).toEqual([{ project_id: seeded.projectId, document_id: seeded.documentId, title: null, plan: null, card: null }]);
    const { rows: security } = await pool.query(
      `SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('agent_conversations', 'documents') ORDER BY relname`,
    );
    expect(security).toEqual([
      { relname: 'agent_conversations', relforcerowsecurity: true },
      { relname: 'documents', relforcerowsecurity: true },
    ]);
  });

  test('WO-895: usage already counted stays on the chat bucket, with no cache or reasoning tokens', async () => {
    const pool = await scratchDatabase();
    await runMigrations(connect(pool), await migrationsBefore(28));
    const orgId = `org_${randomUUID()}`;
    await pool.query(`INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ($1, 'Org', $1, now())`, [orgId]);
    await pool.query(`INSERT INTO llm_usage (org_id, usage_date, total_tokens, request_count) VALUES ($1, '2026-09-14', 42, 1)`, [orgId]);

    await runMigrations(connect(pool));

    const { rows } = await pool.query(`SELECT bucket, total_tokens, cache_hit_tokens, cache_miss_tokens, reasoning_tokens FROM llm_usage`);
    expect(rows).toEqual([{ bucket: 'chat', total_tokens: 42, cache_hit_tokens: 0, cache_miss_tokens: 0, reasoning_tokens: 0 }]);
  });
});
