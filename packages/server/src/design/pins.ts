/**
 * The approved version of a design (SDD-168): what a publication or an approval records beside the revision.
 * Read it before opening the transaction that pins: it takes connections of its own.
 */
import { DESIGN_PINNING_KINDS } from '@prdm/contracts';
import type { DesignSystemsRepository, PinDocumentDesignsInput } from '@prdm/db';
import { projectEntry } from './project-catalog.js';
import { activeDesignSystem, type DesignSystemCatalog } from './system-catalog.js';

/** The kinds whose publication approves their designs; an SDD or ADR pins nothing. */
const PINNED_KINDS: ReadonlySet<string> = new Set(DESIGN_PINNING_KINDS);

export const pinsDesigns = (kind: string): boolean => PINNED_KINDS.has(kind);

/** The design system the project's designs are seen with now, with the CSS of its tokens as they are. */
export async function pinnedDesignSystem(catalog: DesignSystemCatalog, systems: DesignSystemsRepository, projectId: string): Promise<PinDocumentDesignsInput['designSystem']> {
  const chosen = await systems.activeId(projectId);
  const shipped = await activeDesignSystem(catalog, chosen);
  if (chosen !== null && shipped?.id !== chosen) {
    const version = (await systems.find(projectId, chosen))?.approvedVersion;
    const own = version ? await projectEntry(systems, projectId, chosen, version) : null;
    if (version && own) return { id: own.id, version, tokensCss: own.tokensCss ?? '' };
  }
  return shipped && { id: shipped.id, version: null, tokensCss: shipped.tokensCss ?? '' };
}
