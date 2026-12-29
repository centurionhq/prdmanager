/**
 * The templates of the catalog (SDD-154 F5-09): finished examples a design can start from. Each is a folder
 * with `template.json` and its `index.html`, both written into the package by `scripts/import-templates.mjs`.
 */
import { join } from 'node:path';
import { designKindSchema, type DesignKind } from '@prdm/contracts';
import { CONTENT_ROOT, readFolders } from './catalog.js';

export interface Template {
  id: string;
  name: string;
  when: string;
  kinds: DesignKind[];
  html: string;
}

export async function loadTemplates(root: string = CONTENT_ROOT): Promise<Template[]> {
  return (await readFolders(join(root, 'templates'))).map(([id, files]) => {
    const { 'template.json': manifest, 'index.html': html } = files;
    if (!manifest || !html) throw new Error(`template ${id}: it needs template.json and index.html`);
    const { name, when, kinds } = JSON.parse(manifest) as { name?: unknown; when?: unknown; kinds?: unknown };
    if (typeof name !== 'string' || typeof when !== 'string' || !Array.isArray(kinds) || kinds.length === 0) throw new Error(`template ${id}: template.json needs name, when and kinds`);
    return { id, name, when, kinds: kinds.map((kind) => designKindSchema.parse(kind)), html };
  });
}
