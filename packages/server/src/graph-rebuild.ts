/**
 * The graph is derived from Postgres: this republishes every project of every organization, for a graph store
 * that starts empty (first boot on FalkorDB, or a lost volume).
 */
import type { GraphDatabase } from '@prdm/core';
import { createTenantDb, schema, withTenantTx } from '@prdm/db';
import { eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { resolvePgProjectEngine } from './engine/resolve-pg-project-engine.js';

export interface GraphRebuild {
  rebuilt: number;
  /** `<project id>: <error>` for each project that could not be published; the others still are. */
  failed: string[];
}

export async function rebuildGraph(pool: Pool, graphDb: GraphDatabase, log: (line: string) => void = () => {}): Promise<GraphRebuild> {
  const result: GraphRebuild = { rebuilt: 0, failed: [] };
  const { rows: orgs } = await pool.query<{ id: string }>('select id from organization order by id');
  for (const { id: orgId } of orgs) {
    const tenant = createTenantDb(pool).forOrg(orgId);
    for (const { id } of await withTenantTx(pool, orgId, (tx) => tx.select({ id: schema.projects.id }).from(schema.projects))) {
      try {
        await withTenantTx(pool, orgId, (tx) =>
          tx
            .update(schema.projects)
            .set({ graphVersion: sql`${schema.projects.graphVersion} + 1`, graphDirty: true })
            .where(eq(schema.projects.id, id)),
        );
        const project = (await tenant.projects.findById(id))!;
        await resolvePgProjectEngine(pool, graphDb, orgId, project).recover();
        result.rebuilt += 1;
        log(`${id}: published`);
      } catch (error) {
        result.failed.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return result;
}
