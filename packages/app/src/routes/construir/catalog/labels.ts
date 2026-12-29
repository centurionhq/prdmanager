/** How the catalog names what its cards say (canvas `Construir-Catalogo.dc.html`). */
import type { CatalogEntry, CatalogStatus, CatalogType } from '@prdm/contracts';

export const TYPE_LABELS: Record<CatalogType, string> = { skill: 'Skill', template: 'Plantilla', prompt: 'Prompt' };

export const STATUS_LABELS: Record<CatalogStatus, string> = {
  ready: 'Lista',
  needs_provider: 'Requiere proveedor externo',
  needs_code: 'Requiere ejecutar código',
  no_content: 'Ficha sin contenido',
};

export const keyOf = (entry: Pick<CatalogEntry, 'type' | 'id'>) => `${entry.type}/${entry.id}`;

/** Without accents and in lowercase, to compare what was typed with what a card says. */
export const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
