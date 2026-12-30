/**
 * Atomic replacement of a project's graph (FalkorDB has no multi-query transaction, and `MULTI` is not atomic on
 * errors): the snapshot is written whole into a shadow graph, then `RENAME`d over the live one.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConstraintType, EntityType } from 'falkordb';
import { DOC_REL_TYPES, NODE_LABELS } from '../../domain/schema.js';
import type { ProjectRef } from '../../project/types.js';
import { buildEdgeRows, buildNodeRows, groupActors, ProjectFingerprintMismatch } from '../snapshot-rows.js';
import type { GraphSnapshot } from '../types.js';
import type { FalkorConnection } from './client.js';
import * as cypher from './queries.js';

const BATCH = 500;
/** A shadow graph abandoned by a killed process expires by itself. */
const SHADOW_TTL_MS = 60 * 60 * 1000;
const PUBLISH_ATTEMPTS = 3;
const SCHEMA_TIMEOUT_MS = 30_000;

export async function assertOwner(connection: FalkorConnection, project: ProjectRef): Promise<void> {
  const [row] = await connection.read<{ fingerprint: string | null }>(connection.keyFor(project.id), cypher.PROJECT_FINGERPRINT_CHECK, { projectId: project.id });
  if (row?.fingerprint && row.fingerprint !== project.root) throw new ProjectFingerprintMismatch(project.id, row.fingerprint);
}

async function createSchema(connection: FalkorConnection, key: string): Promise<void> {
  for (const statement of cypher.INDEXES) await connection.write(key, statement);
  const graph = (await connection.db()).selectGraph(key);
  for (const [label, property] of cypher.UNIQUE_CONSTRAINTS) await graph.constraintCreate(ConstraintType.UNIQUE, EntityType.NODE, label, property);
  // Constraints and indexes are built asynchronously.
  const deadline = Date.now() + SCHEMA_TIMEOUT_MS;
  for (;;) {
    const states = [
      ...(await connection.read<{ status: string }>(key, 'CALL db.constraints()')),
      ...(await connection.read<{ status: string }>(key, 'CALL db.indexes() YIELD status RETURN status')),
    ];
    if (states.every((s) => s.status === 'OPERATIONAL')) return;
    if (states.some((s) => s.status === 'FAILED') || Date.now() > deadline) throw new Error('FalkorDB did not build the graph schema');
    await sleep(20);
  }
}

async function fill(connection: FalkorConnection, key: string, project: ProjectRef, snapshot: GraphSnapshot): Promise<void> {
  const projectId = project.id;
  const nodes = buildNodeRows(project, snapshot.docs);
  const edges = buildEdgeRows(snapshot.docs, snapshot.reviewNeeded);
  const each = async (query: string, name: string, rows: unknown[]) => {
    for (let at = 0; at < rows.length; at += BATCH) await connection.write(key, query, { projectId, [name]: rows.slice(at, at + BATCH) });
  };

  await createSchema(connection, key);
  await (await (await connection.db()).connection).pExpire(key, SHADOW_TTL_MS);
  await connection.write(key, cypher.PROJECT_UPSERT, {
    projectId,
    name: project.name,
    root: project.root,
    updatedAt: new Date().toISOString(),
    commitsBranch: snapshot.commitsWindow?.branch ?? null,
    commitsSha: snapshot.commitsWindow?.sha ?? null,
    commitsReportedAt: snapshot.commitsWindow?.reportedAt ?? null,
  });
  for (const label of NODE_LABELS) await each(cypher.mergeNodes(label), 'nodes', nodes.filter((n) => n.label === label));
  for (const type of DOC_REL_TYPES) await each(cypher.mergeEdges(type), 'edges', edges.filter((e) => e.type === type));
  await each(cypher.MERGE_ACTORS, 'actors', groupActors(snapshot.docs));
  await each(cypher.MERGE_GOVERNED, 'governed', snapshot.governed);
  await each(cypher.MERGE_COMMITS, 'commits', snapshot.commits);
  await connection.write(key, cypher.MERGE_BELONGS_TO, { projectId });
}

/**
 * The live key is `WATCH`ed from before its fingerprint is read: a claim or another publication in between aborts
 * the swap and the snapshot is rebuilt.
 */
export async function publishSnapshot(connection: FalkorConnection, project: ProjectRef, snapshot: GraphSnapshot): Promise<void> {
  const live = connection.keyFor(project.id);
  const shared = await (await connection.db()).connection;
  for (let attempt = 1; ; attempt += 1) {
    const shadow = `${live}:tmp:${randomUUID()}`;
    const watcher = shared.duplicate();
    watcher.on('error', () => {});
    try {
      await watcher.connect();
      await watcher.watch(live);
      await assertOwner(connection, project);
      await fill(connection, shadow, project, snapshot);
      await watcher.multi().persist(shadow).rename(shadow, live).exec();
      return;
    } catch (error) {
      // Best effort: the publication's own error is the one to report, and the shadow expires anyway.
      await shared.del(shadow).catch(() => {});
      if ((error as Error).constructor.name !== 'WatchError' || attempt >= PUBLISH_ATTEMPTS) throw error;
    } finally {
      if (watcher.isOpen) watcher.destroy();
    }
  }
}
