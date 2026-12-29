/**
 * The internal source (SDD-156, WO-1100): the project's own work orders and metrics. Read-only, no
 * credential and no network. Who may read it is checked by the resolver on every request; what it reads is
 * kept for a minute, since it is the same for everyone who may.
 */
import { getMetrics, type Neo4jGraphDatabase } from '@prdm/core';
import type { ProjectRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { resolvePgProjectEngine } from '../engine/resolve-pg-project-engine.js';

export interface SourceReading {
  data: unknown;
  fetchedAt: string;
}

const KEEP_MS = 60_000;

async function read(pool: Pool, neo4j: Neo4jGraphDatabase, orgId: string, project: ProjectRecord) {
  const engine = resolvePgProjectEngine(pool, neo4j, orgId, project);
  const scan = await engine.scan();
  const orders = await engine.store.listWorkOrders();
  const count = (...statuses: string[]) => orders.filter((order) => statuses.includes(order.status)).length;
  return {
    nombre: project.name,
    ordenes: {
      total: count('pending', 'in_progress', 'done', 'out_of_sync'),
      abiertas: count('pending', 'in_progress', 'out_of_sync'),
      pendientes: count('pending'),
      en_curso: count('in_progress'),
      hechas: count('done'),
      desactualizadas: count('out_of_sync'),
    },
    metricas: await getMetrics(engine.store, scan.docs),
  };
}

export function createProjectSource({ pool, neo4j, now = Date.now }: { pool: Pool; neo4j: Neo4jGraphDatabase; now?: () => number }) {
  const kept = new Map<string, { at: number; reading: Promise<SourceReading> }>();
  return (orgId: string, project: ProjectRecord): Promise<SourceReading> => {
    const known = kept.get(project.id);
    if (known && now() - known.at < KEEP_MS) return known.reading;
    const at = now();
    const reading = read(pool, neo4j, orgId, project).then((data) => ({ data, fetchedAt: new Date(at).toISOString() }));
    kept.set(project.id, { at, reading });
    reading.catch(() => kept.delete(project.id));
    return reading;
  };
}
export type ProjectSource = ReturnType<typeof createProjectSource>;
