/** «Guardar como plantilla» (SDD-154 F5-17, PRD-046 R13.4): a sanitized copy of a design's first screen, pending. */
import type { DesignRecord, OrgRepositories } from '@prdm/db';
import { withoutNotes } from '../design/deck.js';
import { ConflictError } from '../errors.js';
import { saveUserContent } from './save-content.js';

export async function saveDesignAsTemplate(repos: OrgRepositories, design: DesignRecord, userId: string, { name, when }: { name: string; when?: string }) {
  const revision = design.revision > 0 ? await repos.designs.findRevision(design.id, design.revision) : null;
  if (!revision?.files.some((file) => file.path === 'index.html')) throw new ConflictError('Este diseño todavía no tiene una pantalla index.html.');
  const files: { path: string; content: string }[] = [];
  for (const file of revision.files) {
    if (file.path !== 'index.html' && !/\.(css|svg)$/.test(file.path)) continue;
    const content = await repos.designs.readFileVersion(design.id, file.path, file.version);
    // A deck's speaker notes are its author's, not the template's.
    if (content !== null) files.push({ path: file.path, content: design.kind === 'deck' && file.path === 'index.html' ? withoutNotes(content) : content });
  }
  return saveUserContent(repos, design.projectId, userId, { type: 'template', name, when: when ?? `Una copia de «${design.title}»`.slice(0, 300), kinds: [design.kind], files });
}
