/**
 * The compare-and-swap of `edit_draft` (ADR-012 D3): everything is checked against the very copy it is then
 * written to, and it is all or nothing. Pure over a `Y.Doc`; the caller decides what to persist.
 */
import { BODY_ROOT, FRONTMATTER_ROOT, projectDoc, type FrontmatterValue } from '@prdm/collab';
import { forbiddenFieldInjectionIssues, type FieldValue } from '@prdm/core';
import * as Y from 'yjs';
import { AgentToolError } from '../tools/context.js';
import { indexSections } from '../tools/sections.js';
import { findOccurrenceRange, rangesOverlap, type CharRange } from '../tools/text-ranges.js';

/** Either quotes text, or names a whole section by its heading line. */
export interface TextEdit {
  expectedText?: string;
  section?: string;
  occurrence?: number;
  replacement: string;
}

/** An edit once found: `expectedText` is what is there, quoted or not. */
type LocatedEdit = CharRange & { edit: { expectedText: string; replacement: string } };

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

/** The only fields the agent writes, per kind, all of them lists. Everything else is the lifecycle's, the
 * server's or a link a person decides (`justified_by`, `implements`, `architects`, `impacts_paths`). */
const AGENT_FIELDS: Readonly<Record<string, readonly string[]>> = { BC: ['tags'], PRD: ['tags', 'evolves_from'] };
const SECTION_MAX_CHARS = 4_000;
/** What a template leaves under a heading: comments and empty list items or checkboxes. */
const TEMPLATE_PLACEHOLDERS = /<!--[\s\S]*?-->|^[ \t]*(?:[-*+]|\d+\.)(?:[ \t]+\[[ xX]?\])?[ \t]*$/gm;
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

interface BodySection {
  heading: string;
  level: number;
  from: number;
  /** Where the next heading of the same or a higher level starts: subsections are part of the section. */
  to: number;
}

function bodySections(body: string): BodySection[] {
  const lines = body.split('\n');
  const offsets = lines.reduce<number[]>((all, line) => [...all, all.at(-1)! + line.length + 1], [0]);
  const headings = indexSections(lines)
    .filter((section) => section.heading.startsWith('#'))
    .map((section) => ({ heading: lines[section.fromLine - 1]!.trim(), level: section.heading.indexOf(' '), from: offsets[section.fromLine - 1]! }));
  return headings.map((section, index) => ({ ...section, to: headings.slice(index + 1).find((next) => next.level <= section.level)?.from ?? body.length }));
}

function sectionRange(body: string, edit: TextEdit): CharRange {
  const sections = bodySections(body);
  const named = sections.filter((section) => section.heading === edit.section!.trim());
  const found = named[edit.occurrence ?? 0];
  if (!found) throw new AgentToolError('no_such_section', `there is no section ${JSON.stringify(edit.section)}; nothing was written. The body’s sections are: ${sections.map((section) => section.heading).join(' | ')}`);
  if (edit.occurrence === undefined && named.length > 1) throw new AgentToolError('ambiguous_section', `${JSON.stringify(edit.section)} appears more than once; say which occurrence`);
  // What separates it from the next section stays, unless the section goes.
  return { from: found.from, to: edit.replacement === '' ? found.to : found.from + body.slice(found.from, found.to).trimEnd().length };
}

/**
 * Replacing a heading with itself plus content, over a section that has some, leaves two versions of it: what
 * a model does when it takes the document to be still empty.
 */
function assertNoSecondVersion(body: string, range: CharRange, quoted: string, replacement: string): void {
  const heading = quoted.trim();
  const written = replacement.trim();
  if (!written.startsWith(`${heading}\n`) || written.endsWith(heading)) return;
  const section = bodySections(body).find((candidate) => candidate.heading === heading && candidate.from <= range.from && range.from < candidate.from + heading.length + 1);
  if (!section) return;
  const text = body.slice(section.from, section.to).trimEnd();
  if (text.slice(heading.length).replace(TEMPLATE_PLACEHOLDERS, '').trim() === '') return;
  throw new AgentToolError('section_has_content', `${JSON.stringify(heading)} already has content and this would add a second version of it; nothing was written. To rewrite it use {"section": ${JSON.stringify(heading)}, "replacement": "the whole new section"}. It reads now:\n${text.slice(0, SECTION_MAX_CHARS)}`);
}

function quotedRange(body: string, edit: TextEdit): CharRange {
  const quoted = edit.expectedText ?? '';
  if (quoted.trim() === '') throw new AgentToolError('blank_expected_text', 'expectedText must quote visible text of the body');
  const occurrence = edit.occurrence ?? 0;
  const range = findOccurrenceRange(body, quoted, occurrence);
  if (!range) throw new AgentToolError('text_changed', `expectedText ${JSON.stringify(quoted)} (occurrence ${occurrence}) is not in the body; nothing was written. ${currentSection(body, quoted)}`);
  if (edit.occurrence === undefined && findOccurrenceRange(body, quoted, 1)) throw new AgentToolError('ambiguous_text', `expectedText ${JSON.stringify(quoted)} appears more than once; quote more of it or say which occurrence`);
  assertNoSecondVersion(body, range, quoted, edit.replacement);
  return range;
}

function locate(body: string, edits: readonly TextEdit[]): LocatedEdit[] {
  const located: LocatedEdit[] = [];
  for (const edit of edits) {
    const range = edit.section === undefined ? quotedRange(body, edit) : sectionRange(body, edit);
    if (located.some((other) => rangesOverlap(other, range))) throw new AgentToolError('overlapping_edits', 'two edits target overlapping text');
    located.push({ ...range, edit: { expectedText: body.slice(range.from, range.to), replacement: edit.replacement } });
  }
  return located.sort((a, b) => a.from - b.from);
}

function checkFields(current: Record<string, FieldValue>, changes: FieldChanges, kind: string): AppliedFields | null {
  const set = changes.set ?? {};
  const unset = changes.unset ?? [];
  const keys = [...Object.keys(set), ...unset];
  if (keys.length === 0) return null;

  const allowed = AGENT_FIELDS[kind] ?? [];
  const refused = keys.filter((key) => !allowed.includes(key));
  if (refused.length > 0) throw new AgentToolError('forbidden_fields', `${refused.join(', ')} cannot be changed by the agent; in a ${kind} it may only change: ${allowed.join(', ') || 'nothing'}`);
  const notList = Object.entries(set).find(([, value]) => !Array.isArray(value));
  if (notList) throw new AgentToolError('field_type_mismatch', `"${notList[0]}" is a list: send a JSON array of strings`);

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
function recordedSpan(body: string, located: readonly LocatedEdit[], index: number) {
  const { from, to, edit } = located[index]!;
  const context = edit.replacement === '' ? DELETION_CONTEXT_CHARS : 0;
  const left = Math.max(from - context, located[index - 1]?.to ?? 0);
  const right = Math.min(to + context, located[index + 1]?.from ?? body.length);
  const [prefix, suffix] = [body.slice(left, from), body.slice(to, right)];
  return { lead: prefix.length, textBefore: prefix + edit.expectedText + suffix, textAfter: prefix + edit.replacement + suffix };
}

/** Throws before touching `doc` when anything does not hold. */
export function applyDraftEdit(doc: Y.Doc, edits: readonly TextEdit[], changes: FieldChanges, kind: string): AppliedDraftEdit {
  const projection = projectDoc(doc);
  const located = locate(projection.body, edits);
  const fields = checkFields(projection.fields as Record<string, FieldValue>, changes, kind);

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
