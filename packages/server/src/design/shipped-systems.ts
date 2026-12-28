/** The design systems `@prdm/design-content` ships, as the server's catalog (SDD-141; WO-939). */
import { loadDesignSystems, promptLayer, type DesignSystem } from '@prdm/design-content';
import { colorsIn } from './lint.js';
import type { DesignSystemCatalog, DesignSystemEntry } from './system-catalog.js';

/** How many colours stand for a system in the picker. */
const SWATCHES = 6;

const toHex = (rgb: string): string => `#${rgb.split(',').map((channel) => Number(channel).toString(16).padStart(2, '0')).join('')}`;

function toEntry(system: DesignSystem): DesignSystemEntry {
  return {
    id: system.id,
    name: system.name,
    category: system.document?.category ?? '',
    theme: '',
    // `colorsIn` names each colour as `r,g,b`.
    swatches: colorsIn(system.tokens).slice(0, SWATCHES).map(toHex),
    guide: promptLayer(system),
    components: new Map(system.components.map((component) => [component.name, component.markup])),
    tokensCss: system.tokens,
    ...(system.document && { document: system.document }),
  };
}

export function createShippedDesignSystems(load: () => Promise<DesignSystem[]> = loadDesignSystems): DesignSystemCatalog {
  let entries: Promise<DesignSystemEntry[]> | undefined;
  return { list: () => (entries ??= load().then((systems) => systems.map(toEntry))) };
}
