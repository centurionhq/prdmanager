/** The catalog of a project (SDD-154): what ships, and what of its own an admin approved. */
import type { CatalogDetail, DesignKind } from '@prdm/contracts';
import type { OrgRepositories } from '@prdm/db';
import type { ShippedCatalog } from './shipped.js';

export async function projectCards(shipped: ShippedCatalog, repos: OrgRepositories, projectId: string): Promise<CatalogDetail[]> {
  const own = (await repos.userContent.list(projectId))
    .filter((content) => content.status === 'approved')
    .map(
      (content): CatalogDetail => ({
        entry: { id: content.id, type: content.type, name: content.name, when: content.whenToUse, kinds: content.kinds as DesignKind[], tools: [], status: 'ready', reason: null, origin: 'user' },
        note: `Propia del proyecto, de ${content.createdByName}, aprobada por un administrador.`,
        attribution: null,
      }),
    );
  return [...own, ...(await shipped.cards())];
}
