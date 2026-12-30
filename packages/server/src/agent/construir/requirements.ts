/**
 * What still blocks publishing a document (SDD-140, WO-904): the publication validation, run over the live
 * working copy rendered exactly as a version of it would be.
 */
import type { ConstruirRequirements } from '@prdm/contracts';
import { projectDoc } from '@prdm/collab';
import { createTenantDb } from '@prdm/db';
import { reconstructLiveYDoc } from '../../collab/reconstruct-ydoc.js';
import { renderWorkingCopy } from '../../collab/versions.js';
import { validateForPublish } from '../../documents/publish-validation.js';
import { buildProjectSettings } from '../../engine/pg-project-settings.js';
import { resolvePgProjectEngine } from '../../engine/resolve-pg-project-engine.js';
import { AgentToolError } from '../tools/context.js';
import type { ProjectScope } from './initiatives.js';

/** The document as a version of it would read right now: the live working copy when there is one. */
export async function renderCurrentDocument(scope: ProjectScope, docId: string) {
  const found = await createTenantDb(scope.pool).forOrg(scope.orgId).forProject(scope.project.id).documents.findByDocId(docId);
  if (!found) throw new AgentToolError('not_found', `${docId} does not exist in this project`);
  const { document, latestVersion } = found;
  if (document.kind === 'WO') throw new AgentToolError('not_publishable', 'work orders are generated, not published');

  const { ydoc, hasLiveHistory } = await reconstructLiveYDoc(scope.pool, scope.orgId, document.id);
  const renderedMarkdown = hasLiveHistory ? renderWorkingCopy(document, projectDoc(ydoc)).renderedMarkdown : latestVersion?.renderedMarkdown;
  if (renderedMarkdown === undefined) throw new AgentToolError('empty_document', 'this document has no content yet');
  return { document, kind: document.kind, latestVersion, renderedMarkdown };
}

export async function checkRequirements(scope: ProjectScope, docId: string): Promise<ConstruirRequirements> {
  const { document, kind, latestVersion, renderedMarkdown } = await renderCurrentDocument(scope, docId);

  const scan = await resolvePgProjectEngine(scope.pool, scope.graphDb, scope.orgId, scope.project).scan();
  const validation = validateForPublish(scan, {
    docId: document.docId,
    sourcePath: document.sourcePath,
    kind,
    renderedMarkdown,
    contentHash: latestVersion?.contentHash ?? '',
    grandfathered: buildProjectSettings(scope.project).lifecycle.grandfathered,
  });
  const issues = validation.parsed
    ? validation.outcome.issues.map(({ severity, code, message, field }) => ({ severity, code, message, ...(field ? { field } : {}) }))
    : [{ severity: 'error' as const, code: 'invalid_content', message: validation.error }];
  return { docId: document.docId, publishable: !issues.some((issue) => issue.severity === 'error'), issues };
}
