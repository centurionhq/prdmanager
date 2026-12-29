/**
 * A person publishing a document that is `in_review`: the publication and its audit row, the same from the
 * editor's route and from a conversation's card. The caller checked the permission and the state.
 */
import type { Neo4jGraphDatabase, DraftKind } from '@prdm/core';
import { createTenantDb, DesignsChangedError, type ExpectedPins, type DocumentRecord, type DocumentVersionRecord, type ProjectRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { ConflictError } from '../errors.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { buildProjectSettings } from '../engine/pg-project-settings.js';
import { requireNeo4j, resolvePgProjectEngine } from '../engine/resolve-pg-project-engine.js';
import { publishDocumentVersion, type PublishDocumentVersionResult } from './publish.js';

export interface PublishRequest {
  pool: Pool;
  neo4j?: Neo4jGraphDatabase;
  designSystems?: DesignSystemCatalog;
  orgId: string;
  project: ProjectRecord;
  document: DocumentRecord;
  latestVersion: DocumentVersionRecord;
  expectedVersionId: string;
  expectedContentHash: string;
  userId: string;
  ip: string;
  userAgent: string | undefined;
  expectedDesigns?: ExpectedPins;
  /** Where the person confirmed, when not in the editor. */
  via?: 'construir';
}

export const DESIGNS_CHANGED = 'Los diseños cambiaron desde que se armó la tarjeta: pedilo de nuevo.';

export async function publishForPerson(request: PublishRequest): Promise<PublishDocumentVersionResult> {
  const { pool, orgId, project, document, latestVersion, userId } = request;
  const engine = resolvePgProjectEngine(pool, requireNeo4j(request.neo4j), orgId, project, undefined, request.designSystems);
  const result = await publishDocumentVersion(engine, await engine.scan(), {
    docId: document.docId,
    sourcePath: document.sourcePath,
    kind: document.kind as DraftKind,
    latestVersion,
    expectedVersionId: request.expectedVersionId,
    expectedContentHash: request.expectedContentHash,
    publishedBy: userId,
    grandfathered: buildProjectSettings(project).lifecycle.grandfathered,
    expectedDesigns: request.expectedDesigns,
  }).catch((error: unknown) => {
    if (error instanceof DesignsChangedError) throw new ConflictError(DESIGNS_CHANGED);
    throw error;
  });
  await createTenantDb(pool)
    .forOrg(orgId)
    .auditLog.record({
      projectId: project.id,
      actorType: 'user',
      actorId: userId,
      action: 'document.published',
      target: document.docId,
      metadata: {
        versionId: latestVersion.id,
        contentHash: result.contentHash,
        ...(result.designs && { designs: result.designs.filter((design) => design.revision !== null).map(({ designId, revision }) => ({ designId, revision })) }),
        ...(request.via && { via: request.via }),
      },
      ip: request.ip,
      userAgent: request.userAgent,
    });
  return result;
}
