/**
 * The designs that illustrate some documents of one project (SDD-168 D3, D7): those approved with their
 * published version, and those associated with them since, which have no approved version. Only the designs
 * still associated count.
 */
import { designKindSchema } from '@prdm/contracts';
import { createTenantDb, type DesignPinRecord, type DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { SCREEN_PATH } from './approval.js';
import { renderDesignIndex, type IndexedDesign } from './context-index.js';

export interface DesignSourceScope {
  pool: Pool;
  orgId: string;
  projectId: string;
}

/** In the order of `docIds`; a design appears once, approved if any of those documents approved it. */
export async function designsOfDocuments({ pool, orgId, projectId }: DesignSourceScope, docIds: readonly string[]): Promise<IndexedDesign[]> {
  const repos = createTenantDb(pool).forOrg(orgId);
  const documents = [];
  for (const docId of docIds) {
    const found = await repos.forProject(projectId).documents.findByDocId(docId);
    if (found) documents.push(found.document);
  }
  if (documents.length === 0) return [];
  const pins = await repos.designs.currentPins({ projectId, documentIds: documents.map((document) => document.id) });
  const designs = await repos.designs.list({ projectId });
  const byId = new Map(designs.map((design) => [design.id, design]));

  const chosen = new Map<string, { design: DesignRecord; docId: string; pin: DesignPinRecord | null }>();
  for (const document of documents) {
    for (const pin of pins.filter((entry) => entry.documentId === document.id)) {
      const design = byId.get(pin.designId);
      // Taken off the document, its approval stays on record and is no longer shown (decided 2026-12-29).
      if (design?.documentId === document.id && !chosen.has(design.id)) chosen.set(design.id, { design, docId: document.docId, pin });
    }
  }
  for (const document of documents) {
    for (const design of designs) {
      // One with nothing written yet has nothing to read.
      if (design.documentId === document.id && design.revision > 0 && !chosen.has(design.id)) chosen.set(design.id, { design, docId: document.docId, pin: null });
    }
  }

  const indexed: IndexedDesign[] = [];
  for (const { design, docId, pin } of chosen.values()) {
    const files = pin ? ((await repos.designs.findRevision(design.id, pin.revision))?.files ?? []) : await repos.designs.listFiles(design.id);
    indexed.push({
      designId: design.id,
      title: design.title,
      kind: designKindSchema.parse(design.kind),
      documentId: docId,
      section: pin ? pin.sectionAnchor : design.sectionAnchor,
      currentRevision: design.revision,
      approvedRevision: pin?.revision ?? null,
      designSystem: pin?.designSystemId ? { id: pin.designSystemId, version: pin.designSystemVersion } : null,
      screens: files.filter((file) => SCREEN_PATH.test(file.path)).map(({ path, bytes }) => ({ path, bytes })),
    });
  }
  return indexed;
}

/** The block for the context of an order that descends from `docIds`; `null` when there is no design. */
export async function designIndexFor(scope: DesignSourceScope, docIds: readonly string[], orderText: string): Promise<string | null> {
  return renderDesignIndex(await designsOfDocuments(scope, docIds), orderText);
}

const FOR_A_BLUEPRINT = [
  '## Approved screens of what this document architects',
  'In each task that builds interface, cite the screen it builds as `Pantalla: <design>/<path>`, with the title of the design (or its id) and the path listed below. Cite only screens listed here.',
].join('\n');

/** For a turn that writes an SDD or ADR (SDD-168 D10): the approved screens of what it architects; `null` when there is none. */
export async function approvedScreensFor(scope: DesignSourceScope, docIds: readonly string[], documentText: string): Promise<string | null> {
  const approved = (await designsOfDocuments(scope, docIds)).filter((design) => design.approvedRevision !== null);
  return renderDesignIndex(approved, documentText, FOR_A_BLUEPRINT);
}
