/**
 * Where each change of the agent shows in the document (WO-913): the sections that hold text it wrote. An edit
 * carries what was there and what it left, not where, so the text itself is looked for.
 */
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import type { Section } from './sections.js';

export interface LocatedEdits {
  readonly bySection: ReadonlyMap<Section, readonly ConstruirDocumentEdit[]>;
  /** Changes with no section to mark: deletions, frontmatter fields, or text rewritten since. */
  readonly rest: readonly ConstruirDocumentEdit[];
}

/** Below this a line says nothing about where it came from. */
const MIN_FRAGMENT = 3;

function writtenLines({ before, after }: ConstruirDocumentEdit): string[] {
  const was = new Set(before.split('\n').map((line) => line.trim()));
  return after
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= MIN_FRAGMENT && !line.startsWith('#') && !was.has(line));
}

export function locateEdits(sections: readonly Section[], edits: readonly ConstruirDocumentEdit[]): LocatedEdits {
  const bySection = new Map<Section, ConstruirDocumentEdit[]>();
  const rest: ConstruirDocumentEdit[] = [];
  for (const edit of edits) {
    if (edit.undone) continue;
    const lines = writtenLines(edit);
    const touched = sections.filter((section) => lines.some((line) => section.content.includes(line)));
    for (const section of touched) bySection.set(section, [...(bySection.get(section) ?? []), edit]);
    if (touched.length === 0) rest.push(edit);
  }
  return { bySection, rest };
}
