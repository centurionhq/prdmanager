/**
 * Undoes one edit of the agent as an inverse edit (ADR-012 D4): only if what the agent wrote is still there
 * untouched, found through its relative anchors wherever the person's own writing has moved it.
 */
import { BODY_ROOT, FRONTMATTER_ROOT, projectDoc, type FrontmatterValue } from '@prdm/collab';
import type { AgentDocumentEditRecord } from '@prdm/db';
import * as Y from 'yjs';

type FieldSides = Record<string, { before?: FrontmatterValue; after?: FrontmatterValue }>;

function indexOfAnchor(doc: Y.Doc, encoded: string): number | null {
  return Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Buffer.from(encoded, 'base64')), doc)?.index ?? null;
}

/** The lengths of what two strings share at their start and, past that, at their end. */
function commonEnds(a: string, b: string): [number, number] {
  const shortest = Math.min(a.length, b.length);
  let head = 0;
  while (head < shortest && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < shortest - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  return [head, tail];
}

function revertText(doc: Y.Doc, edit: AgentDocumentEditRecord): boolean {
  if (edit.anchorStart === null || edit.anchorEnd === null || edit.textBefore === null || edit.textAfter === null) return false;
  const from = indexOfAnchor(doc, edit.anchorStart);
  if (from === null) return false;
  const text = doc.getText(BODY_ROOT);
  const to = from + edit.textAfter.length;
  // With nothing around it to recognise, a deletion can only be undone on a body that is still empty.
  const isUntouched = edit.textAfter === '' ? text.length === 0 : indexOfAnchor(doc, edit.anchorEnd) === to && text.toString().slice(from, to) === edit.textAfter;
  if (!isUntouched) return false;
  // Only what differs is rewritten, so the surroundings keep the anchors of other edits.
  const [head, tail] = commonEnds(edit.textBefore, edit.textAfter);
  text.delete(from + head, edit.textAfter.length - head - tail);
  text.insert(from + head, edit.textBefore.slice(head, edit.textBefore.length - tail));
  return true;
}

function revertFields(doc: Y.Doc, changes: FieldSides): boolean {
  const current = projectDoc(doc).fields as Record<string, unknown>;
  if (Object.entries(changes).some(([key, { after }]) => JSON.stringify(current[key]) !== JSON.stringify(after))) return false;
  const frontmatter = doc.getMap<FrontmatterValue>(FRONTMATTER_ROOT);
  for (const [key, { before }] of Object.entries(changes)) {
    if (before === undefined) frontmatter.delete(key);
    else frontmatter.set(key, before);
  }
  return true;
}

/** `false`, with `doc` untouched, when someone else has since changed what the agent wrote. */
export function revertAgentEdit(doc: Y.Doc, edit: AgentDocumentEditRecord): boolean {
  const fields = edit.fields as FieldSides | null;
  return fields ? revertFields(doc, fields) : revertText(doc, edit);
}
