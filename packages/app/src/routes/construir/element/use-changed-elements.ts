/** The elements to outline after a change of a shared style, per screen of the design (SDD-162, state 13). */
import type { DesignFile } from '@prdm/contracts';
import { getDesign, getDesignFile } from '../../../api/design.js';
import { useLoad } from '../use-load.js';
import { changedElements } from './changed-elements.js';

export interface StyleChange {
  readonly designId: string;
  readonly revision: number;
  readonly screens: readonly string[];
  readonly variables: readonly string[];
}

/** As many stylesheets as the floating bar reads. */
const SHEETS_MAX = 6;

export function useChangedElements(orgSlug: string, projectSlug: string, change: StyleChange | null): Readonly<Record<string, readonly string[]>> {
  const key = change && change.variables.length > 0 ? `${change.designId}:${change.revision}:${change.variables.join()}` : null;
  const found = useLoad(key, async () => {
    const { designId, screens, variables } = change!;
    const { files } = await getDesign(orgSlug, projectSlug, designId);
    const read = async (path: string) => (await getDesignFile(orgSlug, projectSlug, designId, path)).content;
    const sheets = await Promise.all(files.filter((file: DesignFile) => file.path.endsWith('.css')).slice(0, SHEETS_MAX).map((file) => read(file.path)));
    return Object.fromEntries(await Promise.all(screens.map(async (path) => [path, changedElements(await read(path), sheets, variables)] as const)));
  });
  return key !== null && found.dataKey === key ? (found.data ?? {}) : {};
}
