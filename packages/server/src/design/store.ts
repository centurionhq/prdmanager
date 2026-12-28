/**
 * The design store (SDD-141, WO-920): every change to a design's files goes through here. It validates the
 * path and the content, holds the limits of a design, refuses a write made against a version that is no
 * longer the current one, and records a revision for each change (PRD-046 R6.8, R12.1).
 */
import { DESIGN_LIMITS, isDesignPath, type DesignRevisionOrigin } from '@prdm/contracts';
import { createTenantDb, type DesignFileMeta, type DesignFileRecord, type LockedDesign } from '@prdm/db';
import type { Pool } from 'pg';
import { assignElementIds } from './element-ids.js';
import { DesignTooComplexError } from './parse.js';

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
  | 'revision_not_found';

export class DesignStoreError extends Error {
  constructor(
    public readonly code: DesignStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DesignStoreError';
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

export interface DesignStore {
  /** `expectedVersion: null` creates the file; a number replaces exactly that version. */
  writeFile(designId: string, input: { path: string; content: string; expectedVersion: number | null }, author: DesignAuthor): Promise<DesignWrite>;
  appendFile(designId: string, input: { path: string; content: string; expectedVersion?: number }, author: DesignAuthor): Promise<DesignWrite>;
  patchFile(designId: string, input: DesignPatch & { expectedVersion?: number }, author: DesignAuthor): Promise<DesignWrite>;
  deleteFile(designId: string, input: { path: string; expectedVersion?: number }, author: DesignAuthor): Promise<{ revision: number }>;
  /** Puts the files back as revision `number` had them, as a new revision (R12.2). */
  restoreRevision(designId: string, number: number, author: { createdBy: string; expectedRevision?: number }): Promise<{ revision: number }>;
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

async function save(design: LockedDesign, path: string, written: string, author: DesignAuthor): Promise<DesignWrite> {
  assertContent(written);
  const content = await withElementIds(design, path, written);
  await assertFits(design, path, content);
  await assertHistoryFits(design, Buffer.byteLength(content, 'utf8'));
  const file = await design.putFile({ path, content, createdBy: author.createdBy });
  return { file, revision: await revise(design, author) };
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

export function createDesignStore(pool: Pool, orgId: string): DesignStore {
  const designs = createTenantDb(pool).forOrg(orgId).designs;
  const locked = async <T>(designId: string, work: (design: LockedDesign) => Promise<T>): Promise<T> => {
    const result = await designs.withLockedDesign(designId, async (design) => ({ value: await work(design) }));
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
    restoreRevision: async (designId, number, { createdBy, expectedRevision }) => {
      const target = await designs.findRevision(designId, number);
      if (!target) throw new DesignStoreError('revision_not_found', `no revision ${number}`);
      // A file version's content never changes, so it can be read outside the lock.
      const contents = new Map<string, string>();
      for (const file of target.files) contents.set(file.path, (await designs.readFileVersion(designId, file.path, file.version))!);
      return locked(designId, async (design) => {
        if (expectedRevision !== undefined && design.design.revision !== expectedRevision) {
          throw new DesignStoreError('version_conflict', `the design is now at revision ${design.design.revision}, not ${expectedRevision}`);
        }
        const changed: [string, string][] = [];
        for (const [path, content] of contents) if ((await design.readFile(path))?.content !== content) changed.push([path, content]);
        await assertHistoryFits(design, changed.reduce((sum, [, content]) => sum + Buffer.byteLength(content, 'utf8'), 0));
        for (const file of await design.listFiles()) if (!contents.has(file.path)) await design.deleteFile(file.path);
        for (const [path, content] of changed) await design.putFile({ path, content, createdBy });
        return { revision: await revise(design, { createdBy, origin: 'restore', summary: `restored revision ${number}` }) };
      });
    },
  };
}
