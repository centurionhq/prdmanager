/** An edit of the agent as the API shows it (SDD-140). */
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import type { AgentDocumentEditRecord } from '@prdm/db';

type FieldSides = Record<string, { before?: unknown; after?: unknown }>;

function sideOf(fields: FieldSides, side: 'before' | 'after'): string {
  return Object.entries(fields)
    .map(([key, change]) => `${key}: ${change[side] === undefined ? '' : JSON.stringify(change[side])}`)
    .join('\n');
}

export function toDocumentEdit(record: AgentDocumentEditRecord, docId: string): ConstruirDocumentEdit {
  const fields = record.fields as FieldSides | null;
  return {
    id: record.id,
    docId,
    summary: record.summary ?? '',
    before: fields ? sideOf(fields, 'before') : (record.textBefore ?? ''),
    after: fields ? sideOf(fields, 'after') : (record.textAfter ?? ''),
    ...(fields ? { changedFields: Object.keys(fields) } : {}),
    undone: record.undoneAt !== null,
  };
}
