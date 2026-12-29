/**
 * Builds a `PgProjectEngine` for a given project (SDD-007 "PgProjectEngine", WO-137): the one place
 * route handlers turn a Postgres `ProjectRecord` + the server's shared `Neo4jGraphDatabase` connection
 * into a fully wired `ProjectEngine`, so every caller (publish, generate-work-orders-on-publish,
 * acknowledge, future graph reads) gets the exact same `settings`/store-fingerprint construction.
 */
import type { Neo4jGraphDatabase } from '@prdm/core';
import type { ProjectRecord } from '@prdm/db';
import type { Hocuspocus } from '@hocuspocus/server';
import type { Pool } from 'pg';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { createPgProjectEngine, type PgProjectEngine } from './pg-project-engine.js';
import { buildProjectSettings, projectHashAlgoVersion, saasProjectRoot } from './pg-project-settings.js';

/**
 * Throws a clear, user-facing error instead of a `Cannot read properties of undefined` when this
 * server instance was booted without a graph store configured (mirrors `@prdm/mcp`'s
 * `requireAuthoring` for the same "profile doesn't have this dependency" shape) — every route that
 * needs a `PgProjectEngine` must go through this rather than assuming `neo4j` is present.
 */
export function requireNeo4j(neo4j: Neo4jGraphDatabase | undefined): Neo4jGraphDatabase {
  if (!neo4j) throw new Error('graph store not configured for this server instance');
  return neo4j;
}

/**
 * `hocuspocus` (WO-250) is optional and, today, only ever passed by `close-feature.ts`: it's what lets a
 * server-managed collab-field write (`closeFeature`'s status flip) also reach an already-open live editor
 * immediately, rather than only `published_raw` — see `PgProjectEngineOptions.hocuspocus`'s own doc
 * comment for why every other call site is unaffected by leaving it `undefined`.
 */
export function resolvePgProjectEngine(pool: Pool, neo4j: Neo4jGraphDatabase, orgId: string, project: ProjectRecord, hocuspocus?: Hocuspocus, designSystems?: DesignSystemCatalog): PgProjectEngine {
  const store = neo4j.forProject({ id: project.graphProjectId, name: project.name, root: saasProjectRoot(project.id) });
  return createPgProjectEngine({ pool, orgId, projectId: project.id, settings: buildProjectSettings(project), hashAlgoVersion: projectHashAlgoVersion(project), store, hocuspocus, designSystems });
}
