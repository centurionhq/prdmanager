/**
 * A copy of a design (PRD-046 R12.4, WO-963): the files of one version as a new design of the conversation, with
 * no document and no history of its own. Undoing it only takes it off the board; nothing is deleted.
 */
import type { DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import type { ConstruirAccess } from '../api/construir-access.js';
import { ConflictError } from '../errors.js';
import { createDesignStore } from './store.js';

/** How the one revision of a copy says where it comes from: what makes it one. */
const ORIGIN_PREFIX = 'Copiado de «';

export async function copyDesign(pool: Pool, access: ConstruirAccess, conversationId: string, source: DesignRecord, { version, title }: { version: number; title: string }): Promise<DesignRecord> {
  const { designs } = access.tenantDb;
  const revision = await designs.findRevision(source.id, version);
  if (!revision) throw new ConflictError('Esa versión del diseño ya no está.');
  const files: { path: string; content: string }[] = [];
  for (const file of revision.files) files.push({ path: file.path, content: (await designs.readFileVersion(source.id, file.path, file.version))! });
  const copy = await designs.create({ projectId: access.project.id, conversationId, documentId: null, sectionAnchor: null, title, kind: source.kind, createdBy: access.userId });
  try {
    await createDesignStore(pool, access.org.id).replaceFiles(copy.id, files, { createdBy: access.userId, origin: 'agent', summary: `${ORIGIN_PREFIX}${source.title}», versión ${version}` });
  } catch (error: unknown) {
    await designs.release(copy.id);
    throw error;
  }
  return copy;
}

/** Takes a copy off the board while it is still as it was made. */
export async function discardCopy(access: ConstruirAccess, design: DesignRecord): Promise<void> {
  const first = design.revision === 1 && design.documentId === null ? await access.tenantDb.designs.findRevision(design.id, 1) : null;
  if (!first?.summary.startsWith(ORIGIN_PREFIX)) throw new ConflictError('Sólo se puede deshacer una copia que no cambió.');
  await access.tenantDb.designs.release(design.id);
}
