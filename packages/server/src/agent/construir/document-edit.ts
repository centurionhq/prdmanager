/**
 * An edit of the agent as the API shows it (SDD-140, SDD-151): one per `edit_draft` call, however many rows
 * it took. The rows of a call are written in one transaction, so they share `created_at`.
 */
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import type { AgentDocumentEditRecord } from '@prdm/db';

type FieldSides = Record<string, { before?: unknown; after?: unknown }>;

function sideOf(fields: FieldSides, side: 'before' | 'after'): string {
  return Object.entries(fields)
    .map(([key, change]) => `${key}: ${change[side] === undefined ? '' : JSON.stringify(change[side])}`)
    .join('\n');
}

const callKey = (row: AgentDocumentEditRecord): string => `${row.documentId} ${row.createdAt.getTime()} ${row.summary}`;

/** Every row written by the same call as `of`, itself included. */
export function rowsOfCall(rows: readonly AgentDocumentEditRecord[], of: AgentDocumentEditRecord): AgentDocumentEditRecord[] {
  return rows.filter((row) => callKey(row) === callKey(of));
}

/** `rows` are those of one call. It goes by its lowest id, so the same call always answers to the same one. */
function toDocumentEdit(rows: readonly AgentDocumentEditRecord[], docId: string): ConstruirDocumentEdit {
  const ordered = [...rows].sort((a, b) => a.id.localeCompare(b.id));
  const texts = ordered.filter((row) => !row.fields);
  const fields = Object.assign({}, ...ordered.map((row) => row.fields as FieldSides | null)) as FieldSides;
  const changedFields = Object.keys(fields);
  const sides = (side: 'before' | 'after') => [
    ...texts.map((row) => (side === 'before' ? row.textBefore : row.textAfter) ?? ''),
    ...(changedFields.length > 0 ? [sideOf(fields, side)] : []),
  ];
  return {
    id: ordered[0]!.id,
    docId,
    summary: ordered[0]!.summary ?? '',
    before: sides('before').join('\n'),
    after: sides('after').join('\n'),
    ...(changedFields.length > 0 ? { changedFields } : {}),
    undone: ordered.every((row) => row.undoneAt !== null),
  };
}

/** The calls behind `rows`, in the order they come. */
export function toDocumentEdits(rows: readonly AgentDocumentEditRecord[], docIdOf: (documentId: string) => string): ConstruirDocumentEdit[] {
  const calls = new Map<string, AgentDocumentEditRecord[]>();
  for (const row of rows) calls.set(callKey(row), [...(calls.get(callKey(row)) ?? []), row]);
  return [...calls.values()].map((call) => toDocumentEdit(call, docIdOf(call[0]!.documentId)));
}
