/**
 * The design store (SDD-141, WO-920): every change to a design's files goes through here. It validates the
 * path and the content, holds the limits of a design, refuses a write made against a version that is no
 * longer the current one, and records a revision for each change (PRD-046 R6.8, R12.1). No change that
 * would touch a locked element is kept (SDD-163, WO-1172): it is refused whole.
 */
import { DESIGN_LIMITS, isDesignPath, type DeckEditRequest, type DesignEditRequest, type DesignRevisionOrigin } from '@prdm/contracts';
import { createTenantDb, type DesignFileMeta, type DesignFileRecord, type DesignRevisionRecord, type LockedDesign } from '@prdm/db';
import type { Pool } from 'pg';
import { assignElementIds } from './element-ids.js';
import { holdLocks, repeatedLocks, type LockedElement } from './lock-guard.js';
import { embeddedReferences } from './sanitize.js';
import { DesignTooComplexError } from './parse.js';
import { applyDeckOperation, type DeckChange } from './slide-operations.js';
import { applySourcePatch } from './source-patches.js';
import { validateDesign } from './validate.js';

export type DesignStoreErrorCode =
  | 'not_found'
  | 'invalid_path'
  | 'invalid_content'
  | 'file_exists'
  | 'file_not_found'
  | 'version_conflict'
  | 'file_too_large'
  | 'too_many_files'
  | 'design_too_large'
  | 'text_not_found'
  | 'text_ambiguous'
  | 'revision_not_found'
  | 'element_locked'
  | 'edit_rejected'
  | 'nothing_to_undo'
  | 'nothing_to_redo';

export class DesignStoreError extends Error {
  constructor(
    public readonly code: DesignStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DesignStoreError';
  }
}

const LOCKED_NAMED = 5;

/** A write that would change or remove what a person locked. Nothing of it is kept. */
export class ElementLockedError extends DesignStoreError {
  constructor(public readonly elements: readonly LockedElement[]) {
    const named = elements.slice(0, LOCKED_NAMED).map(({ tag, elementId, path }) => `<${tag}> "${elementId}" in ${path}`);
    const rest = elements.length > LOCKED_NAMED ? ` and ${elements.length - LOCKED_NAMED} more` : '';
    super('element_locked', `locked by a person, so nothing was changed: ${named.join(', ')}${rest}`);
    this.name = 'ElementLockedError';
  }
}

/** Who is changing the design and why; it is what the revision records. */
export interface DesignAuthor {
  createdBy: string;
  origin: DesignRevisionOrigin;
  summary: string;
}

export interface DesignWrite {
  file: DesignFileMeta;
  /** The number of the revision this write made. */
  revision: number;
}

export interface DesignPatch {
  path: string;
  expectedText: string;
  replacement: string;
  /** Which one, from 0, when the text appears more than once. */
  occurrence?: number;
}

export interface DesignStep {
  createdBy: string;
  expectedRevision: number;
}

/** Exact pieces of one screen's source changed by the agent (WO-955). */
export interface DesignSourceEdit {
  path: string;
  expectedVersion: number;
  changes: readonly Omit<DesignPatch, 'path'>[];
}

/** New contents for files the design already has. */
export interface DesignFilesEdit {
  expectedRevision: number;
  files: readonly { path: string; content: string }[];
}

export interface DesignStore {
  /** `expectedVersion: null` creates the file; a number replaces exactly that version. */
  writeFile(designId: string, input: { path: string; content: string; expectedVersion: number | null }, author: DesignAuthor): Promise<DesignWrite>;
  appendFile(designId: string, input: { path: string; content: string; expectedVersion?: number }, author: DesignAuthor): Promise<DesignWrite>;
  patchFile(designId: string, input: DesignPatch & { expectedVersion?: number }, author: DesignAuthor): Promise<DesignWrite>;
  deleteFile(designId: string, input: { path: string; expectedVersion?: number }, author: DesignAuthor): Promise<{ revision: number }>;
  /** Patches of one screen as one revision, refused if they bring in what a design may not hold. */
  editSource(designId: string, input: DesignSourceEdit, author: DesignAuthor): Promise<DesignWrite>;
  /** Puts the files back as revision `number` had them, as a new revision (R12.2). */
  restoreRevision(designId: string, number: number, author: { createdBy: string; expectedRevision?: number }): Promise<{ revision: number }>;
  /** Operations over one screen, all of them or none, as one revision: `manual` for a person (R9.5), unless an author with an origin is given (SDD-161). */
  editFile(designId: string, input: DesignEditRequest, author: DesignAuthor | { createdBy: string }): Promise<DesignWrite>;
  /** Moves, duplicates or deletes one slide of a deck, as one revision (SDD-154 F5-22). */
  editSlides(designId: string, input: DeckEditRequest, author: DesignAuthor | { createdBy: string }): Promise<{ revision: number; slide: DeckChange['slide'] }>;
  /** Changes several files as one revision, all of them or none. */
  editFiles(designId: string, input: DesignFilesEdit, author: DesignAuthor): Promise<{ revision: number; files: DesignFileMeta[] }>;
  /** Leaves the design with exactly these files, as one revision: what another design holds is brought in (WO-966). */
  replaceFiles(designId: string, files: readonly { path: string; content: string }[], author: DesignAuthor): Promise<{ revision: number }>;
  /** Puts back the files as they were before the last change that has not been undone, as a new revision. */
  undo(designId: string, step: DesignStep): Promise<{ revision: number }>;
  redo(designId: string, step: DesignStep): Promise<{ revision: number }>;
}

const SUMMARY_MAX_LENGTH = 500;

function assertPath(path: string): void {
  if (!isDesignPath(path)) throw new DesignStoreError('invalid_path', 'a relative path of letters, digits, "_", "-" and ".", ending in html, css, svg, md, json or txt');
}

/** Postgres cannot hold a NUL, and a lone surrogate would not survive the round trip as written. */
function assertContent(content: string): void {
  if (content.includes('\0') || /\p{Surrogate}/u.test(content)) throw new DesignStoreError('invalid_content', 'the content must be well-formed text without NUL characters');
}

async function currentFile(design: LockedDesign, path: string, expectedVersion: number | undefined): Promise<DesignFileRecord> {
  const file = await design.readFile(path);
  if (!file) throw new DesignStoreError('file_not_found', `no file at ${path}`);
  if (expectedVersion !== undefined && file.version !== expectedVersion) {
    throw new DesignStoreError('version_conflict', `${path} is now at version ${file.version}, not ${expectedVersion}; read it again`);
  }
  return file;
}

/** Deleting stays possible: it adds no version. */
async function assertHistoryFits(design: LockedDesign, added: number): Promise<void> {
  if ((await design.versionBytes()) + added > DESIGN_LIMITS.maxVersionBytes) {
    throw new DesignStoreError('design_too_large', `the history of this design is full: its versions hold at most ${DESIGN_LIMITS.maxVersionBytes} bytes; make another design`);
  }
}

async function assertFits(design: LockedDesign, path: string, content: string): Promise<void> {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > DESIGN_LIMITS.maxFileBytes) throw new DesignStoreError('file_too_large', `a file holds at most ${DESIGN_LIMITS.maxFileBytes} bytes`);
  const files = await design.listFiles();
  const others = files.filter((file) => file.path !== path);
  if (others.length >= DESIGN_LIMITS.maxFiles) throw new DesignStoreError('too_many_files', `a design holds at most ${DESIGN_LIMITS.maxFiles} files`);
  const total = others.reduce((sum, file) => sum + file.bytes, bytes);
  if (total > DESIGN_LIMITS.maxTotalBytes) throw new DesignStoreError('design_too_large', `a design holds at most ${DESIGN_LIMITS.maxTotalBytes} bytes in all`);
}

async function revise(design: LockedDesign, author: DesignAuthor): Promise<number> {
  const revision = await design.addRevision({ origin: author.origin, createdBy: author.createdBy, summary: author.summary.slice(0, SUMMARY_MAX_LENGTH) });
  return revision.number;
}

/** A screen gets the ids that editing and comments point at (R9.6), keeping the ones it had. */
async function withElementIds(design: LockedDesign, path: string, content: string): Promise<string> {
  // Refused before it is parsed: the limit is also what bounds the parse.
  if (!path.endsWith('.html') || Buffer.byteLength(content, 'utf8') > DESIGN_LIMITS.maxFileBytes) return content;
  try {
    return assignElementIds(content, { previous: (await design.readFile(path))?.content }).html;
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) throw new DesignStoreError('invalid_content', `${path} is nested or repeated too much to be shown`);
    throw error;
  }
}

/** What the store would refuse of a new design's files, asked before the design exists. */
export function assertStorable(files: readonly { path: string; content: string }[]): void {
  if (files.length > DESIGN_LIMITS.maxFiles) throw new DesignStoreError('too_many_files', `a design holds at most ${DESIGN_LIMITS.maxFiles} files`);
  let total = 0;
  for (const { path, content } of files) {
    assertPath(path);
    assertContent(content);
    const written = Buffer.byteLength(content, 'utf8');
    // Twice over: before it is parsed, and with the element ids it is stored with.
    const tooLarge = () => new DesignStoreError('file_too_large', `a file holds at most ${DESIGN_LIMITS.maxFileBytes} bytes`);
    if (written > DESIGN_LIMITS.maxFileBytes) throw tooLarge();
    let bytes = written;
    if (path.endsWith('.html')) {
      try {
        bytes = Buffer.byteLength(assignElementIds(content, {}).html, 'utf8');
      } catch (error: unknown) {
        if (error instanceof DesignTooComplexError) throw new DesignStoreError('invalid_content', `${path} is nested or repeated too much to be shown`);
        throw error;
      }
      if (bytes > DESIGN_LIMITS.maxFileBytes) throw tooLarge();
    }
    total += bytes;
  }
  if (total > DESIGN_LIMITS.maxTotalBytes) throw new DesignStoreError('design_too_large', `a design holds at most ${DESIGN_LIMITS.maxTotalBytes} bytes in all`);
}

/** A screen names an attached image only if its owner put the name there (security review M1). */
async function assertImagesAreTheirs(design: LockedDesign, path: string, content: string, userId: string): Promise<void> {
  // The parsed references decide, not the source text: `assets&#47;x.png` names the same image.
  if (!path.endsWith('.html')) return;
  const named = (html: string) => [...embeddedReferences(html, path)].filter((reference) => reference.startsWith('assets/'));
  const known = new Set(named((await design.readFile(path))?.content ?? ''));
  if (named(content).every((reference) => known.has(reference)) || (await design.isConversationOwner(userId))) return;
  throw new DesignStoreError('invalid_content', `${path} names an attached image; only the person who attached it may add it to a screen`);
}

async function save(design: LockedDesign, path: string, written: string, author: DesignAuthor): Promise<DesignWrite> {
  assertContent(written);
  // Checked over what was written, before ids are handed out again.
  const repeated = await repeatedLocks(design, path, written);
  if (repeated.length > 0) throw new ElementLockedError(repeated);
  const content = await withElementIds(design, path, written);
  await assertImagesAreTheirs(design, path, content, author.createdBy);
  await assertFits(design, path, content);
  await assertHistoryFits(design, Buffer.byteLength(content, 'utf8'));
  const file = await design.putFile({ path, content, createdBy: author.createdBy });
  return { file, revision: await revise(design, author) };
}

/** The limits hold over how the design ends up, not over each file on the way. */
async function saveAll(design: LockedDesign, files: DesignFilesEdit['files'], author: DesignAuthor): Promise<{ revision: number; files: DesignFileMeta[] }> {
  const present = await design.listFiles();
  const total = new Map(present.map((file) => [file.path, file.bytes]));
  const contents: { path: string; content: string }[] = [];
  for (const { path, content: written } of files) {
    if (!total.has(path)) throw new DesignStoreError('file_not_found', `no file at ${path}`);
    assertContent(written);
    const content = await withElementIds(design, path, written);
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > DESIGN_LIMITS.maxFileBytes) throw new DesignStoreError('file_too_large', `a file holds at most ${DESIGN_LIMITS.maxFileBytes} bytes`);
    await assertImagesAreTheirs(design, path, content, author.createdBy);
    total.set(path, bytes);
    contents.push({ path, content });
  }
  if ([...total.values()].reduce((sum, bytes) => sum + bytes, 0) > DESIGN_LIMITS.maxTotalBytes) {
    throw new DesignStoreError('design_too_large', `a design holds at most ${DESIGN_LIMITS.maxTotalBytes} bytes in all`);
  }
  await assertHistoryFits(design, contents.reduce((sum, { content }) => sum + Buffer.byteLength(content, 'utf8'), 0));
  const saved: DesignFileMeta[] = [];
  for (const file of contents) saved.push(await design.putFile({ ...file, createdBy: author.createdBy }));
  return { revision: await revise(design, author), files: saved };
}

function patched(content: string, { path, expectedText, replacement, occurrence }: DesignPatch): string {
  const starts: number[] = [];
  for (let at = content.indexOf(expectedText); at !== -1 && expectedText.length > 0; at = content.indexOf(expectedText, at + expectedText.length)) starts.push(at);
  if (starts.length === 0 || (occurrence !== undefined && occurrence >= starts.length)) {
    throw new DesignStoreError('text_not_found', `that text is not in ${path}; read it again`);
  }
  if (starts.length > 1 && occurrence === undefined) {
    throw new DesignStoreError('text_ambiguous', `that text appears ${starts.length} times in ${path}; quote more of it or say which occurrence`);
  }
  const start = starts[occurrence ?? 0]!;
  return content.slice(0, start) + replacement + content.slice(start + expectedText.length);
}

/** Each operation parses the whole screen again, so their product is what one request costs. */
const MAX_EDIT_WORK = 4_000_000;

/** An edit by hand may not bring in what delivering a design refuses, such as an address outside it. */
async function assertNothingNewIsWrong(design: LockedDesign, path: string, content: string): Promise<void> {
  // The other files are only names a reference may point at; their own content is not read nor parsed.
  const others = (await design.listFiles()).filter((file) => file.path !== path).map((file) => ({ path: file.path, content: '' }));
  const issuesOf = (edited: string) => validateDesign([{ path, content: edited }, ...others], { max: Infinity }).filter((issue) => issue.path === path);
  const known = issuesOf((await design.readFile(path))!.content).map((issue) => `${issue.code} ${issue.message}`);
  for (const issue of issuesOf(content)) {
    const at = known.indexOf(`${issue.code} ${issue.message}`);
    if (at === -1) throw new DesignStoreError('edit_rejected', issue.message);
    known.splice(at, 1);
  }
}

/** Leaves the design with the files that revision had. */
async function putBack(design: LockedDesign, target: DesignRevisionRecord, createdBy: string): Promise<void> {
  const kept = new Set(target.files.map((file) => file.path));
  const changed: { path: string; content: string }[] = [];
  for (const { path, version } of target.files) {
    const content = (await design.readFileVersion(path, version))!;
    if ((await design.readFile(path))?.content !== content) changed.push({ path, content });
  }
  await assertHistoryFits(design, changed.reduce((sum, { content }) => sum + Buffer.byteLength(content, 'utf8'), 0));
  for (const file of await design.listFiles()) if (!kept.has(file.path)) await design.deleteFile(file.path);
  for (const file of changed) await design.putFile({ ...file, createdBy });
}

function assertRevision(design: LockedDesign, expected: number | undefined): void {
  if (expected !== undefined && design.design.revision !== expected) {
    throw new DesignStoreError('version_conflict', `the design is now at revision ${design.design.revision}, not ${expected}`);
  }
}

/** A revision made by undo or redo stands for the one it put back, so the walk never goes over its own steps. */
const stateOf = (revision: DesignRevisionRecord): number => revision.restoredFrom ?? revision.number;

async function step(design: LockedDesign, direction: 'undo' | 'redo', createdBy: string): Promise<number> {
  const current = await design.findRevision(design.design.revision);
  let target: DesignRevisionRecord | null = null;
  if (current && direction === 'undo' && stateOf(current) > 1) target = await design.findRevision(stateOf(current) - 1);
  if (current && direction === 'redo' && current.redoTo !== null) target = await design.findRevision(current.redoTo);
  if (!current || !target) throw new DesignStoreError(`nothing_to_${direction}`, `there is nothing to ${direction}`);
  await putBack(design, target, createdBy);
  const revision = await design.addRevision({
    origin: 'restore',
    summary: `${direction} to revision ${stateOf(target)}`,
    createdBy,
    restoredFrom: stateOf(target),
    redoTo: direction === 'undo' ? current.number : target.redoTo,
    historyStep: direction,
  });
  return revision.number;
}

export function createDesignStore(pool: Pool, orgId: string): DesignStore {
  const repos = createTenantDb(pool).forOrg(orgId);
  const designs = repos.designs;
  const locked = async <T>(designId: string, work: (design: LockedDesign) => Promise<T>): Promise<T> => {
    // Every write of the store comes through here: what is locked is checked over what the write left, and
    // throwing undoes the whole transaction.
    const result = await designs.withLockedDesign(designId, async (design) => {
      const touched = await holdLocks(design);
      const value = await work(design);
      const elements = await touched();
      if (elements.length > 0) throw new ElementLockedError(elements);
      return { value };
    });
    if (!result) throw new DesignStoreError('not_found', 'no such design');
    return result.value;
  };

  return {
    writeFile: async (designId, { path, content, expectedVersion }, author) => {
      assertPath(path);
      return locked(designId, async (design) => {
        if (expectedVersion === null) {
          if (await design.readFile(path)) throw new DesignStoreError('file_exists', `${path} already exists; patch it or replace it by its version`);
        } else {
          await currentFile(design, path, expectedVersion);
        }
        return save(design, path, content, author);
      });
    },
    appendFile: async (designId, { path, content, expectedVersion }, author) => {
      assertPath(path);
      return locked(designId, async (design) => save(design, path, (await currentFile(design, path, expectedVersion)).content + content, author));
    },
    patchFile: async (designId, { expectedVersion, ...patch }, author) => {
      assertPath(patch.path);
      return locked(designId, async (design) => save(design, patch.path, patched((await currentFile(design, patch.path, expectedVersion)).content, patch), author));
    },
    deleteFile: async (designId, { path, expectedVersion }, author) => {
      assertPath(path);
      return locked(designId, async (design) => {
        await currentFile(design, path, expectedVersion);
        await design.deleteFile(path);
        return { revision: await revise(design, author) };
      });
    },
    editSource: async (designId, { path, expectedVersion, changes }, author) => {
      assertPath(path);
      return locked(designId, async (design) => {
        const current = (await currentFile(design, path, expectedVersion)).content;
        const content = changes.reduce((source, change) => patched(source, { ...change, path }), current);
        assertContent(content);
        // Before it is parsed: the limit is also what bounds the parse.
        await assertFits(design, path, content);
        await assertNothingNewIsWrong(design, path, content);
        return save(design, path, content, author);
      });
    },
    restoreRevision: async (designId, number, { createdBy, expectedRevision }) => {
      const target = await designs.findRevision(designId, number);
      if (!target) throw new DesignStoreError('revision_not_found', `no revision ${number}`);
      return locked(designId, async (design) => {
        assertRevision(design, expectedRevision);
        await putBack(design, target, createdBy);
        return { revision: await revise(design, { createdBy, origin: 'restore', summary: `restored revision ${number}` }) };
      });
    },
    editFile: async (designId, { path, expectedVersion, operations }, author) => {
      assertPath(path);
      return locked(designId, async (design) => {
        const current = (await currentFile(design, path, expectedVersion)).content;
        if (current.length * operations.length > MAX_EDIT_WORK) throw new DesignStoreError('edit_rejected', 'too many operations at once for a screen of this size');
        const content = operations.reduce(applySourcePatch, current);
        await assertNothingNewIsWrong(design, path, content);
        // Without an origin it is a person's own edit (SDD-142); the agent says it is its own and what was asked (SDD-161).
        const summary = `manual edit: ${[...new Set(operations.map((operation) => operation.kind))].join(', ')}`;
        return save(design, path, content, 'origin' in author ? author : { createdBy: author.createdBy, origin: 'manual', summary });
      });
    },
    editSlides: async (designId, { expectedRevision, operation }, author) =>
      locked(designId, async (design) => {
        assertRevision(design, expectedRevision);
        if (design.design.kind !== 'deck') throw new DesignStoreError('edit_rejected', 'only a deck has slides');
        const current = (await design.readFile('index.html'))?.content;
        if (current === undefined) throw new DesignStoreError('file_not_found', 'no file at index.html');
        const { source, slide } = applyDeckOperation(current, operation);
        if (source === current) return { revision: design.design.revision, slide };
        const summary = `manual edit: slide ${operation.kind}`;
        const { revision } = await save(design, 'index.html', source, 'origin' in author ? author : { createdBy: author.createdBy, origin: 'manual', summary });
        return { revision, slide };
      }),
    editFiles: async (designId, { expectedRevision, files }, author) => {
      for (const { path } of files) assertPath(path);
      if (files.length === 0 || new Set(files.map((file) => file.path)).size !== files.length) throw new DesignStoreError('invalid_content', 'name each file to change once');
      return locked(designId, async (design) => {
        assertRevision(design, expectedRevision);
        return saveAll(design, files, author);
      });
    },
    replaceFiles: async (designId, files, author) => {
      assertStorable(files);
      return locked(designId, async (design) => {
        const changed: { path: string; content: string }[] = [];
        for (const file of files) if ((await design.readFile(file.path))?.content !== file.content) changed.push(file);
        await assertHistoryFits(design, changed.reduce((sum, { content }) => sum + Buffer.byteLength(content, 'utf8'), 0));
        const kept = new Set(files.map((file) => file.path));
        for (const file of await design.listFiles()) if (!kept.has(file.path)) await design.deleteFile(file.path);
        for (const file of changed) await design.putFile({ ...file, createdBy: author.createdBy });
        return { revision: await revise(design, author) };
      });
    },
    undo: async (designId, { createdBy, expectedRevision }) =>
      locked(designId, async (design) => {
        assertRevision(design, expectedRevision);
        return { revision: await step(design, 'undo', createdBy) };
      }),
    redo: async (designId, { createdBy, expectedRevision }) =>
      locked(designId, async (design) => {
        assertRevision(design, expectedRevision);
        return { revision: await step(design, 'redo', createdBy) };
      }),
  };
}
