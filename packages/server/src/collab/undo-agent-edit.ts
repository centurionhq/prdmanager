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

function revertText(doc: Y.Doc, edit: AgentDocumentEditRecord): boolean {
  if (edit.anchorStart === null || edit.anchorEnd === null || edit.textBefore === null || edit.textAfter === null) return false;
  const from = indexOfAnchor(doc, edit.anchorStart);
  if (from === null) return false;
  const text = doc.getText(BODY_ROOT);
  const to = from + edit.textAfter.length;
  if (edit.textAfter !== '' && (indexOfAnchor(doc, edit.anchorEnd) !== to || text.toString().slice(from, to) !== edit.textAfter)) return false;
  text.delete(from, edit.textAfter.length);
  text.insert(from, edit.textBefore);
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
