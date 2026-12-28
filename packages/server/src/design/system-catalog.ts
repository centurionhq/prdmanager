/**
 * What the server knows of the design systems it ships (SDD-141; WO-939). The content lives in
 * `@prdm/design-content`; this is the port the API and the agent read it through.
 */
import type { DesignSystemDocument } from '@prdm/contracts';

export interface DesignSystemEntry {
  id: string;
  name: string;
  category: string;
  theme: string;
  /** `#rrggbb` colours that stand for it in a picker. */
  swatches: string[];
  /** Its rules, tokens and index of components: what goes in the prompt. */
  guide: string;
  /** Markup by component name. */
  components: ReadonlyMap<string, string>;
  /** Its tokens as shipped, for its sample preview. */
  tokensCss?: string;
  /** What a project's copy of it starts from. */
  document?: DesignSystemDocument;
}

export interface DesignSystemCatalog {
  list(): Promise<readonly DesignSystemEntry[]>;
}

/** The one a project that has not chosen designs with. */
export const DEFAULT_DESIGN_SYSTEM_ID = 'centurion';

/** The project's system: its choice while the server still ships it, or else the default one. */
export async function activeDesignSystem(catalog: DesignSystemCatalog, chosen: string | null): Promise<DesignSystemEntry | null> {
  const entries = await catalog.list();
  return entries.find((entry) => entry.id === chosen) ?? entries.find((entry) => entry.id === DEFAULT_DESIGN_SYSTEM_ID) ?? null;
}
