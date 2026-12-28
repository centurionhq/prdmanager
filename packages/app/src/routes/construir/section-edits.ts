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

/** A shorter line only counts when it is a whole line of the section, not a piece of one. */
const MIN_FRAGMENT = 12;

function writtenLines({ before, after }: ConstruirDocumentEdit): string[] {
  const was = new Set(before.split('\n').map((line) => line.trim()));
  return after
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !was.has(line));
}

const holds = (section: Section, written: string): boolean =>
  section.content.split('\n').some((line) => line.trim() === written || (written.length >= MIN_FRAGMENT && line.includes(written)));

export function locateEdits(sections: readonly Section[], edits: readonly ConstruirDocumentEdit[]): LocatedEdits {
  const bySection = new Map<Section, ConstruirDocumentEdit[]>();
  const rest: ConstruirDocumentEdit[] = [];
  for (const edit of edits) {
    if (edit.undone) continue;
    const lines = writtenLines(edit);
    // A line that several sections hold does not say which one was written.
    const places = lines.map((line) => sections.filter((section) => holds(section, line))).filter((found) => found.length === 1);
    const touched = sections.filter((section) => places.some(([place]) => place === section));
    for (const section of touched) bySection.set(section, [...(bySection.get(section) ?? []), edit]);
    if (touched.length === 0) rest.push(edit);
  }
  return { bySection, rest };
}
