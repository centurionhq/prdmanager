/** How the catalog names what its cards say (canvas `Construir-Catalogo.dc.html`). */
import type { CatalogEntry, CatalogStatus, CatalogType } from '@prdm/contracts';
import { catalogMessages } from './catalog.messages.js';

export const typeLabel = (type: CatalogType): string => catalogMessages().types[type];

export const statusLabel = (status: CatalogStatus): string => catalogMessages().statuses[status];

export const toolName = (tool: string): string => catalogMessages().tool[tool] ?? tool;

export const keyOf = (entry: Pick<CatalogEntry, 'type' | 'id'>) => `${entry.type}/${entry.id}`;

/** Without accents and in lowercase, to compare what was typed with what a card says. */
export const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
