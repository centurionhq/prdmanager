/**
 * The compare-and-swap of `edit_draft` (ADR-012 D3): everything is checked against the very copy it is then
 * written to, and it is all or nothing. Pure over a `Y.Doc`; the caller decides what to persist.
 */
import { BODY_ROOT, FRONTMATTER_ROOT, projectDoc, type FrontmatterValue } from '@prdm/collab';
import { assertValidFieldKeys, forbiddenFieldInjectionIssues, type FieldValue } from '@prdm/core';
import * as Y from 'yjs';
import { AgentToolError } from '../tools/context.js';
import { indexSections } from '../tools/sections.js';
import { findOccurrenceRange, rangesOverlap, type CharRange } from '../tools/text-ranges.js';

export interface TextEdit {
  expectedText: string;
  occurrence?: number;
  replacement: string;
}

export interface FieldChanges {
  set?: Record<string, FrontmatterValue>;
  unset?: string[];
}

export interface AppliedText {
  anchorStart: string;
  anchorEnd: string;
  textBefore: string;
  textAfter: string;
}

/** A missing side means the field was not set. */
export type AppliedFields = Record<string, { before?: unknown; after?: unknown }>;

export interface AppliedDraftEdit {
  texts: AppliedText[];
  fields: AppliedFields | null;
}

/** Owned by the lifecycle and by the server: never written by the agent. */
const LIFECYCLE_FIELDS = new Set(['id', 'type', 'title', 'status', 'created_at']);
const LIST_FIELDS = new Set(['tags', 'implements', 'evolves_from', 'justified_by', 'informs', 'architects', 'provides_context_for', 'impacts_paths']);
const SECTION_MAX_CHARS = 4_000;
/** How much of each side a deletion keeps, so its undo can tell the place is still the same. */
const DELETION_CONTEXT_CHARS = 32;

/** What the model needs to retry: the section its quote most likely belongs to, as it reads now. */
function currentSection(body: string, quoted: string): string {
  const lines = body.split('\n');
  const sections = indexSections(lines);
  const textOf = (index: number) => lines.slice(sections[index]!.fromLine - 1, sections[index]!.toLine).join('\n');
  const candidates = quoted.split('\n').map((line) => line.trim()).filter((line) => line.length > 3).sort((a, b) => b.length - a.length);
  const found = candidates.flatMap((line) => sections.map((_, index) => index).filter((index) => textOf(index).includes(line)))[0];
  if (found === undefined) return `The body’s sections are: ${sections.map((section) => section.heading).join(' | ')}. Read the one you need with read_document.`;
  return `The section reads now:\n${textOf(found).slice(0, SECTION_MAX_CHARS)}`;
}

function locate(body: string, edits: readonly TextEdit[]): (CharRange & { edit: TextEdit })[] {
  const located: (CharRange & { edit: TextEdit })[] = [];
  for (const edit of edits) {
    if (edit.expectedText.trim() === '') throw new AgentToolError('blank_expected_text', 'expectedText must quote visible text of the body');
    const occurrence = edit.occurrence ?? 0;
    const range = findOccurrenceRange(body, edit.expectedText, occurrence);
    if (!range) throw new AgentToolError('text_changed', `expectedText ${JSON.stringify(edit.expectedText)} (occurrence ${occurrence}) is not in the body; nothing was written. ${currentSection(body, edit.expectedText)}`);
    if (edit.occurrence === undefined && findOccurrenceRange(body, edit.expectedText, 1)) throw new AgentToolError('ambiguous_text', `expectedText ${JSON.stringify(edit.expectedText)} appears more than once; quote more of it or say which occurrence`);
    if (located.some((other) => rangesOverlap(other, range))) throw new AgentToolError('overlapping_edits', 'two edits target overlapping text');
    located.push({ ...range, edit });
  }
  return located.sort((a, b) => a.from - b.from);
}

function checkFields(current: Record<string, FieldValue>, changes: FieldChanges): AppliedFields | null {
  const set = changes.set ?? {};
  const unset = changes.unset ?? [];
  const keys = [...Object.keys(set), ...unset];
  if (keys.length === 0) return null;

  const lifecycle = keys.filter((key) => LIFECYCLE_FIELDS.has(key));
  if (lifecycle.length > 0) throw new AgentToolError('forbidden_fields', `${lifecycle.join(', ')} cannot be changed by the agent`);
  try {
    assertValidFieldKeys(Object.fromEntries(keys.map((key) => [key, ''])));
  } catch (error: unknown) {
    throw new AgentToolError('invalid_field_key', error instanceof Error ? error.message : 'invalid field key');
  }
  const stringList = Object.entries(set).find(([key, value]) => LIST_FIELDS.has(key) && !Array.isArray(value));
  if (stringList) throw new AgentToolError('field_type_mismatch', `"${stringList[0]}" is a list: send a JSON array of strings`);

  const rendered: Record<string, FieldValue> = { ...current, ...(set as Record<string, FieldValue>) };
  for (const key of unset) delete rendered[key];
  const issues = forbiddenFieldInjectionIssues(rendered, current);
  if (issues.length > 0) throw new AgentToolError('forbidden_fields', issues.map((issue) => issue.message).join('; '));

  return Object.fromEntries(keys.map((key) => [key, { ...(key in current ? { before: current[key] } : {}), ...(key in rendered ? { after: rendered[key] } : {}) }]));
}

/** An anchor on exactly `[from, to)`: its end holds on to the last character inside, so that what is typed
 * right after it never becomes part of it. */
function anchorSpan(doc: Y.Doc, from: number, to: number): { anchorStart: string; anchorEnd: string } {
  const body = doc.getText(BODY_ROOT);
  const encode = (index: number, assoc: number) => Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(body, index, assoc))).toString('base64');
  return { anchorStart: encode(from, 0), anchorEnd: encode(to, -1) };
}

/**
 * What an edit is recorded as. A deletion leaves nothing to find again, so it records its surroundings too,
 * on both sides of the change; they stop at the neighbouring edits of the same call, so that undoing one
 * never depends on another.
 */
function recordedSpan(body: string, located: readonly (CharRange & { edit: TextEdit })[], index: number) {
  const { from, to, edit } = located[index]!;
  const context = edit.replacement === '' ? DELETION_CONTEXT_CHARS : 0;
  const left = Math.max(from - context, located[index - 1]?.to ?? 0);
  const right = Math.min(to + context, located[index + 1]?.from ?? body.length);
  const [prefix, suffix] = [body.slice(left, from), body.slice(to, right)];
  return { lead: prefix.length, textBefore: prefix + edit.expectedText + suffix, textAfter: prefix + edit.replacement + suffix };
}

/** Throws before touching `doc` when anything does not hold. */
export function applyDraftEdit(doc: Y.Doc, edits: readonly TextEdit[], changes: FieldChanges): AppliedDraftEdit {
  const projection = projectDoc(doc);
  const located = locate(projection.body, edits);
  const fields = checkFields(projection.fields as Record<string, FieldValue>, changes);

  const text = doc.getText(BODY_ROOT);
  // Back to front, so the earlier offsets still hold.
  for (const { from, to, edit } of [...located].reverse()) {
    text.delete(from, to - from);
    text.insert(from, edit.replacement);
  }
  const frontmatter = doc.getMap<FrontmatterValue>(FRONTMATTER_ROOT);
  for (const [key, value] of Object.entries(changes.set ?? {})) frontmatter.set(key, value);
  for (const key of changes.unset ?? []) frontmatter.delete(key);

  let shift = 0;
  const texts = located.map(({ from, to, edit }, index) => {
    const { lead, textBefore, textAfter } = recordedSpan(projection.body, located, index);
    const start = from + shift - lead;
    shift += edit.replacement.length - (to - from);
    return {
      ...anchorSpan(doc, start, start + textAfter.length),
      textBefore,
      textAfter,
    };
  });
  return { texts, fields };
}
