/**
 * The approved initiatives (BC) a PRD can hang from (PRD-046 R2). The same rule is checked when the model
 * proposes and again when the person confirms.
 */
import type { Neo4jGraphDatabase, ParsedDoc } from '@prdm/core';
import type { ProjectRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { resolvePgProjectEngine } from '../../engine/resolve-pg-project-engine.js';

export interface ProjectScope {
  pool: Pool;
  neo4j: Neo4jGraphDatabase;
  orgId: string;
  project: ProjectRecord;
}

export async function scanProject(scope: ProjectScope): Promise<readonly ParsedDoc[]> {
  return (await resolvePgProjectEngine(scope.pool, scope.neo4j, scope.orgId, scope.project).scan()).docs;
}

export async function listApprovedInitiatives(scope: ProjectScope): Promise<{ id: string; title: string; status: string }[]> {
  return (await scanProject(scope))
    .filter((doc) => doc.frontmatter.type === 'BC' && (doc.node.status === 'approved' || doc.node.status === 'closed'))
    .map((doc) => ({ id: doc.node.id, title: doc.node.title, status: doc.node.status }));
}
