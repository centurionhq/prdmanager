/**
 * Design storage (SDD-141; WO-919), tenant-scoped like every other repository. Writes go through
 * {@link DesignsRepository.withLockedDesign}: one transaction that holds the design's row, so the limits and
 * versions a caller checks are still true when it writes. What is allowed to be written is the store's job
 * (`packages/server/src/design/store.ts`), not this module's.
 */
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, max, sql, type SQL } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { PgDatabase } from './pool.js';
import { agentConversations } from './schema/agent.js';
import { user } from './schema/auth.js';
import { designComments, designElementLocks, designFiles, designFileVersions, designPins, designProjects, designRevisions } from './schema/design.js';
import { documents, documentVersions } from './schema/documents.js';
import { agentJobs } from './schema/jobs.js';
import { withTenantTx } from './tenant.js';

export type DesignRecord = typeof designProjects.$inferSelect;
export type DesignFileRecord = typeof designFiles.$inferSelect;
export type DesignRevisionRecord = typeof designRevisions.$inferSelect;
export type DesignLockRecord = typeof designElementLocks.$inferSelect;
export type DesignLockWithAuthor = DesignLockRecord & { lockedByName: string };
export interface NewDesignLock {
  path: string;
  elementId: string;
  lockedBy: string;
}
export type DesignFileMeta = Pick<DesignFileRecord, 'path' | 'version' | 'bytes'>;

export interface CreateDesignInput {
  projectId: string;
  conversationId?: string | null;
  documentId?: string | null;
  sectionAnchor?: string | null;
  title: string;
  kind: DesignRecord['kind'];
  createdBy: string;
}

export interface NewDesignRevision {
  origin: DesignRevisionRecord['origin'];
  summary: string;
  createdBy: string;
  restoredFrom?: number | null;
  redoTo?: number | null;
  historyStep?: DesignRevisionRecord['historyStep'];
}

export interface ListDesignsFilter {
  projectId: string;
  conversationId?: string;
  documentId?: string;
}

export type DesignPinRecord = typeof designPins.$inferSelect;
export type DesignRevisionFile = DesignFileMeta & { content: string };

export interface CurrentPinsFilter {
  projectId: string;
  /** Row ids of documents. */
  documentIds?: string[];
  designId?: string;
}

/** A current pin, with what a person reads beside it. */
export type CurrentDesignPin = DesignPinRecord & { pinnedByName: string; documentVersionNo: number };

/** A design of a document and what pinning it now would take. */
export interface PinnableDesign {
  design: DesignRecord;
  /** The last finished revision; `null` when there is none. */
  revision: number | null;
  generating: boolean;
  /** The files of that revision. */
  files: DesignFileMeta[];
}

export interface PinDocumentDesignsInput {
  orgId: string;
  projectId: string;
  documentId: string;
  documentVersionId: string;
  /** The design system the designs are seen with now; `null` when there is none. */
  designSystem: { id: string; version: number | null; tokensCss: string } | null;
  pinnedBy: string;
  /** Only that one; without it, every design of the document. */
  designId?: string;
  expected?: ExpectedPins;
}

export interface PinnedDesign {
  designId: string;
  title: string;
  /** `null` when there was nothing finished to pin yet. */
  revision: number | null;
  /** It was being generated: what is pinned is what it had before that started. */
  generating: boolean;
}

/** How a design was changed by hand (WO-968). */
export interface DesignEditCounts {
  designId: string;
  title: string;
  manualEdits: number;
  undos: number;
  redos: number;
}

export interface LockedDesign {
  design: DesignRecord;
  /** Whether the design comes from a conversation of that person. Asked here, on the transaction's own
   * connection: asking the pool for another one while the design is held can deadlock it. */
  isConversationOwner(userId: string): Promise<boolean>;
  listFiles(): Promise<DesignFileMeta[]>;
  readFile(path: string): Promise<DesignFileRecord | null>;
  /** What every version of every file of the design adds up to, the deleted ones too. */
  versionBytes(): Promise<number>;
  /** Creates or replaces a file under a version it has never had, even if it was deleted before. */
  putFile(input: { path: string; content: string; createdBy: string }): Promise<DesignFileMeta>;
  deleteFile(path: string): Promise<boolean>;
  findRevision(number: number): Promise<DesignRevisionRecord | null>;
  readFileVersion(path: string, version: number): Promise<string | null>;
  /** Records the files as they are now and advances the design to that revision. */
  addRevision(input: NewDesignRevision): Promise<DesignRevisionRecord>;
  listLocks(): Promise<DesignLockWithAuthor[]>;
  /** An element already locked keeps its first author. */
  addLock(input: NewDesignLock): Promise<void>;
  /** `false` when it was not locked. */
  removeLock(path: string, elementId: string): Promise<boolean>;
}

export interface DesignsRepository {
  create(input: CreateDesignInput): Promise<DesignRecord>;
  findById(id: string): Promise<DesignRecord | null>;
  /** Takes it off the board of its conversation and off its document; nothing of it is deleted (WO-966, WO-1199). */
  release(id: string): Promise<void>;
  /** Gives the document to the designs of a conversation that have none yet (WO-1199). */
  adoptConversationDesigns(input: { projectId: string; conversationId: string; documentId: string }): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  /** Which document and section it illustrates; `null` for none. The caller checked the document is of its project. */
  setDocument(id: string, documentId: string | null, sectionAnchor: string | null): Promise<DesignRecord | null>;
  list(filter: ListDesignsFilter): Promise<DesignRecord[]>;
  listFiles(designId: string): Promise<DesignFileMeta[]>;
  readFile(designId: string, path: string): Promise<DesignFileRecord | null>;
  /** The content a file had under a version, whether or not the file still exists. */
  readFileVersion(designId: string, path: string, version: number): Promise<string | null>;
  listRevisions(designId: string): Promise<DesignRevisionRecord[]>;
  findRevision(designId: string, number: number): Promise<DesignRevisionRecord | null>;
  listLocks(designId: string): Promise<DesignLockWithAuthor[]>;
  /** A file as revision `number` had it, however it changed since; `null` when that revision did not hold it. */
  readRevisionFile(designId: string, number: number, path: string): Promise<DesignRevisionFile | null>;
  /** What rules now: the newest pin per document and design within each document's published version. */
  currentPins(filter: CurrentPinsFilter): Promise<CurrentDesignPin[]>;
  /** What publishing or approving would pin now, oldest design first (WO-1211). */
  pinnable(input: { projectId: string; documentId: string }): Promise<PinnableDesign[]>;
  /** The newest pin that approved that revision of the design, in whatever version of its document. */
  pinOfRevision(designId: string, revision: number): Promise<DesignPinRecord | null>;
  /** Pins them again over the version of the document that is published now (WO-1202). */
  approveDocumentDesigns(input: Omit<PinDocumentDesignsInput, 'orgId' | 'documentVersionId'>): Promise<PinnedDesign[] | 'not_published'>;
  /** Every design of the project, oldest first. */
  editCounts(projectId: string): Promise<DesignEditCounts[]>;
  /** `null` when the design does not exist for this organization. */
  withLockedDesign<T>(designId: string, work: (locked: LockedDesign) => Promise<T>): Promise<T | null>;
}

const metaColumns = { path: designFiles.path, version: designFiles.version, bytes: designFiles.bytes };

function selectFiles(tx: PgDatabase, designId: string): Promise<DesignFileMeta[]> {
  return tx.select(metaColumns).from(designFiles).where(eq(designFiles.designId, designId)).orderBy(sql`${designFiles.path} COLLATE "C"`);
}

async function selectFile(tx: PgDatabase, designId: string, path: string): Promise<DesignFileRecord | null> {
  const [row] = await tx.select().from(designFiles).where(and(eq(designFiles.designId, designId), eq(designFiles.path, path)));
  return row ?? null;
}

async function selectFileVersion(tx: PgDatabase, designId: string, path: string, version: number): Promise<string | null> {
  const [row] = await tx
    .select({ content: designFileVersions.content })
    .from(designFileVersions)
    .where(and(eq(designFileVersions.designId, designId), eq(designFileVersions.path, path), eq(designFileVersions.version, version)));
  return row?.content ?? null;
}

async function selectRevision(tx: PgDatabase, designId: string, number: number): Promise<DesignRevisionRecord | null> {
  const [row] = await tx.select().from(designRevisions).where(and(eq(designRevisions.designId, designId), eq(designRevisions.number, number)));
  return row ?? null;
}

async function selectRevisionFile(tx: PgDatabase, designId: string, number: number, path: string): Promise<DesignRevisionFile | null> {
  const file = (await selectRevision(tx, designId, number))?.files.find((entry) => entry.path === path);
  if (!file) return null;
  const content = await selectFileVersion(tx, designId, path, file.version);
  return content === null ? null : { path, version: file.version, bytes: file.bytes, content };
}

/** The last revision that no generation still running wrote; `null` when there is none. */
async function finishedRevision(tx: PgDatabase, design: DesignRecord): Promise<{ revision: number | null; generating: boolean }> {
  const [job] = await tx
    .select({ startedAt: agentJobs.startedAt })
    .from(agentJobs)
    .where(and(eq(agentJobs.designId, design.id), eq(agentJobs.kind, 'design'), eq(agentJobs.status, 'running')))
    .orderBy(asc(agentJobs.startedAt))
    .limit(1);
  if (!job?.startedAt) return { revision: design.revision || null, generating: false };
  const [row] = await tx
    .select({ number: max(designRevisions.number) })
    .from(designRevisions)
    // Compared in the database, where the two times keep their microseconds.
    .where(and(eq(designRevisions.designId, design.id), sql`${designRevisions.createdAt} < (select min(j.started_at) from agent_jobs j where j.design_id = ${design.id} and j.kind = 'design' and j.status = 'running')`));
  return { revision: row?.number ?? null, generating: true };
}

/** What a person was shown before confirming: pinning anything else is refused, and nothing is written. */
export interface ExpectedPins {
  designs: readonly { designId: string; revision: number }[];
  /** A publication pins every design of the document, so none may be there beyond the listed; an approval, only those. */
  exact: boolean;
  /** {@link designSystemStamp} of the design system the designs were seen with. */
  designSystem: string;
}

export class DesignsChangedError extends Error {
  constructor() {
    super('the designs changed since they were shown');
    this.name = 'DesignsChangedError';
  }
}

export const designSystemStamp = (system: PinDocumentDesignsInput['designSystem']): string =>
  createHash('sha256').update(JSON.stringify(system ? [system.id, system.version, system.tokensCss] : null)).digest('hex');

function selectDocumentDesigns(tx: PgDatabase, { projectId, documentId, designId }: { projectId: string; documentId: string; designId?: string }) {
  return tx
    .select()
    .from(designProjects)
    .where(and(eq(designProjects.projectId, projectId), eq(designProjects.documentId, documentId), designId ? eq(designProjects.id, designId) : undefined))
    .orderBy(asc(designProjects.createdAt), asc(designProjects.id));
}

/**
 * Pins the designs of a document (SDD-168 D2), on the transaction the caller publishes or approves in: what
 * it rolls back is not pinned, and no second connection is asked for.
 */
export async function pinDocumentDesigns(tx: PgDatabase, input: PinDocumentDesignsInput): Promise<PinnedDesign[]> {
  const { expected } = input;
  if (expected && designSystemStamp(input.designSystem) !== expected.designSystem) throw new DesignsChangedError();
  const listed = new Map(expected?.designs.map(({ designId, revision }) => [designId, revision]));
  // Locked so that no design moves on between being compared and being pinned.
  const found = expected ? await selectDocumentDesigns(tx, input).for('no key update') : await selectDocumentDesigns(tx, input);
  const designs = expected && !expected.exact ? found.filter((design) => listed.has(design.id)) : found;
  const pinned: PinnedDesign[] = [];
  for (const design of designs) {
    const { revision, generating } = await finishedRevision(tx, design);
    if (revision === null && !generating) continue;
    pinned.push({ designId: design.id, title: design.title, revision, generating });
    if (revision === null) continue;
    await tx.insert(designPins).values({
      orgId: input.orgId,
      projectId: input.projectId,
      documentId: input.documentId,
      documentVersionId: input.documentVersionId,
      designId: design.id,
      revision,
      sectionAnchor: design.sectionAnchor,
      designSystemId: input.designSystem?.id ?? null,
      designSystemVersion: input.designSystem?.version ?? null,
      tokensCss: input.designSystem?.tokensCss ?? '',
      pinnedBy: input.pinnedBy,
    });
  }
  if (expected) {
    const fixed = pinned.filter((design) => design.revision !== null);
    if (fixed.length !== listed.size || fixed.some((design) => listed.get(design.designId) !== design.revision)) throw new DesignsChangedError();
  }
  return pinned;
}

async function selectCurrentPins(tx: PgDatabase, { projectId, documentIds, designId }: CurrentPinsFilter): Promise<CurrentDesignPin[]> {
  if (documentIds && documentIds.length === 0) return [];
  const rows = await tx
    .selectDistinctOn([designPins.documentId, designPins.designId], { pin: designPins, pinnedByName: user.name, documentVersionNo: documentVersions.versionNo })
    .from(designPins)
    .innerJoin(documents, and(eq(documents.id, designPins.documentId), eq(documents.publishedVersionId, designPins.documentVersionId)))
    .innerJoin(documentVersions, eq(documentVersions.id, designPins.documentVersionId))
    .innerJoin(user, eq(user.id, designPins.pinnedBy))
    .where(and(eq(designPins.projectId, projectId), documentIds ? inArray(designPins.documentId, documentIds) : undefined, designId ? eq(designPins.designId, designId) : undefined))
    .orderBy(designPins.documentId, designPins.designId, desc(designPins.seq));
  return rows.map(({ pin, pinnedByName, documentVersionNo }) => ({ ...pin, pinnedByName, documentVersionNo }));
}

async function selectLocks(tx: PgDatabase, designId: string): Promise<DesignLockWithAuthor[]> {
  const rows = await tx
    .select({ lock: designElementLocks, lockedByName: user.name })
    .from(designElementLocks)
    .innerJoin(user, eq(user.id, designElementLocks.lockedBy))
    .where(eq(designElementLocks.designId, designId))
    .orderBy(asc(designElementLocks.lockedAt), asc(designElementLocks.id));
  return rows.map(({ lock, lockedByName }) => ({ ...lock, lockedByName }));
}

async function putFile(tx: PgDatabase, design: DesignRecord, input: { path: string; content: string; createdBy: string }): Promise<DesignFileMeta> {
  const [last] = await tx
    .select({ version: max(designFileVersions.version) })
    .from(designFileVersions)
    .where(and(eq(designFileVersions.designId, design.id), eq(designFileVersions.path, input.path)));
  const file = { path: input.path, version: (last?.version ?? 0) + 1, bytes: Buffer.byteLength(input.content, 'utf8') };
  const row = { orgId: design.orgId, designId: design.id, content: input.content, ...file };
  await tx.insert(designFileVersions).values({ ...row, createdBy: input.createdBy });
  await tx
    .insert(designFiles)
    .values(row)
    .onConflictDoUpdate({ target: [designFiles.designId, designFiles.path], set: { content: row.content, version: row.version, bytes: row.bytes, updatedAt: new Date() } });
  await tx.update(designProjects).set({ updatedAt: new Date() }).where(eq(designProjects.id, design.id));
  return file;
}

async function addRevision(tx: PgDatabase, design: DesignRecord, input: NewDesignRevision): Promise<DesignRevisionRecord> {
  const [advanced] = await tx
    .update(designProjects)
    .set({ revision: sql`${designProjects.revision} + 1`, updatedAt: new Date() })
    .where(eq(designProjects.id, design.id))
    .returning({ revision: designProjects.revision });
  const [row] = await tx
    .insert(designRevisions)
    .values({ orgId: design.orgId, designId: design.id, number: advanced!.revision, files: await selectFiles(tx, design.id), ...input })
    .returning();
  return row!;
}

function lockedDesign(tx: PgDatabase, design: DesignRecord): LockedDesign {
  return {
    design,
    isConversationOwner: async (userId) => {
      if (design.conversationId === null) return false;
      const [conversation] = await tx.select({ ownerId: agentConversations.ownerId }).from(agentConversations).where(eq(agentConversations.id, design.conversationId));
      return conversation?.ownerId === userId;
    },
    listFiles: () => selectFiles(tx, design.id),
    readFile: (path) => selectFile(tx, design.id, path),
    versionBytes: async () => {
      // `bigint` comes back as text: the sum of an integer column can pass what `int` holds.
      const [row] = await tx
        .select({ value: sql<string>`coalesce(sum(${designFileVersions.bytes}), 0)` })
        .from(designFileVersions)
        .where(eq(designFileVersions.designId, design.id));
      return Number(row!.value);
    },
    putFile: (input) => putFile(tx, design, input),
    deleteFile: async (path) => {
      const deleted = await tx
        .delete(designFiles)
        .where(and(eq(designFiles.designId, design.id), eq(designFiles.path, path)))
        .returning({ id: designFiles.id });
      return deleted.length > 0;
    },
    findRevision: (number) => selectRevision(tx, design.id, number),
    readFileVersion: (path, version) => selectFileVersion(tx, design.id, path, version),
    addRevision: (input) => addRevision(tx, design, input),
    listLocks: () => selectLocks(tx, design.id),
    addLock: async (input) => {
      await tx.insert(designElementLocks).values({ orgId: design.orgId, designId: design.id, ...input }).onConflictDoNothing();
    },
    removeLock: async (path, elementId) => {
      const deleted = await tx
        .delete(designElementLocks)
        .where(and(eq(designElementLocks.designId, design.id), eq(designElementLocks.path, path), eq(designElementLocks.elementId, elementId)))
        .returning({ id: designElementLocks.id });
      return deleted.length > 0;
    },
  };
}

export function buildDesignsRepository(pool: Pool, orgId: string): DesignsRepository {
  const inTenant = <T>(work: (tx: PgDatabase) => Promise<T>) => withTenantTx(pool, orgId, work);
  return {
    create: (input) => inTenant(async (tx) => (await tx.insert(designProjects).values({ orgId, ...input }).returning())[0]!),
    findById: (id) => inTenant(async (tx) => (await tx.select().from(designProjects).where(eq(designProjects.id, id)))[0] ?? null),
    release: (id) => inTenant(async (tx) => void (await tx.update(designProjects).set({ conversationId: null, documentId: null, updatedAt: new Date() }).where(eq(designProjects.id, id)))),
    adoptConversationDesigns: ({ projectId, conversationId, documentId }) =>
      inTenant(
        async (tx) =>
          void (await tx
            .update(designProjects)
            .set({ documentId, updatedAt: new Date() })
            .where(and(eq(designProjects.projectId, projectId), eq(designProjects.conversationId, conversationId), isNull(designProjects.documentId)))),
      ),
    rename: (id, title) => inTenant(async (tx) => void (await tx.update(designProjects).set({ title, updatedAt: new Date() }).where(eq(designProjects.id, id)))),
    setDocument: (id, documentId, sectionAnchor) =>
      inTenant(async (tx) => (await tx.update(designProjects).set({ documentId, sectionAnchor, updatedAt: new Date() }).where(eq(designProjects.id, id)).returning())[0] ?? null),
    list: ({ projectId, conversationId, documentId }) =>
      inTenant((tx) =>
        tx
          .select()
          .from(designProjects)
          .where(
            and(
              eq(designProjects.projectId, projectId),
              conversationId ? eq(designProjects.conversationId, conversationId) : undefined,
              documentId ? eq(designProjects.documentId, documentId) : undefined,
            ),
          )
          .orderBy(asc(designProjects.createdAt), asc(designProjects.id)),
      ),
    listFiles: (designId) => inTenant((tx) => selectFiles(tx, designId)),
    readFile: (designId, path) => inTenant((tx) => selectFile(tx, designId, path)),
    readFileVersion: (designId, path, version) => inTenant((tx) => selectFileVersion(tx, designId, path, version)),
    listRevisions: (designId) => inTenant((tx) => tx.select().from(designRevisions).where(eq(designRevisions.designId, designId)).orderBy(desc(designRevisions.number))),
    findRevision: (designId, number) => inTenant((tx) => selectRevision(tx, designId, number)),
    listLocks: (designId) => inTenant((tx) => selectLocks(tx, designId)),
    readRevisionFile: (designId, number, path) => inTenant((tx) => selectRevisionFile(tx, designId, number, path)),
    currentPins: (filter) => inTenant((tx) => selectCurrentPins(tx, filter)),
    pinnable: (input) =>
      inTenant(async (tx) => {
        const pinnable: PinnableDesign[] = [];
        for (const design of await selectDocumentDesigns(tx, input)) {
          const { revision, generating } = await finishedRevision(tx, design);
          const files = revision === null ? [] : ((await selectRevision(tx, design.id, revision))?.files ?? []);
          pinnable.push({ design, revision, generating, files });
        }
        return pinnable;
      }),
    pinOfRevision: (designId, revision) =>
      inTenant(async (tx) => {
        const [row] = await tx
          .select()
          .from(designPins)
          .where(and(eq(designPins.designId, designId), eq(designPins.revision, revision)))
          .orderBy(desc(designPins.seq))
          .limit(1);
        return row ?? null;
      }),
    approveDocumentDesigns: (input) =>
      inTenant(async (tx) => {
        // Locked: a publication of the same document waits for this, and this for it. `no key`: a design write
        // checks its document (`key share`) while this waits for the design, and must not be stopped by it.
        const [document] = await tx
          .select({ state: documents.workflowState, versionId: documents.publishedVersionId })
          .from(documents)
          .where(and(eq(documents.id, input.documentId), eq(documents.projectId, input.projectId)))
          .for('no key update');
        if (document?.state !== 'published' || !document.versionId) return 'not_published';
        return pinDocumentDesigns(tx, { ...input, orgId, documentVersionId: document.versionId });
      }),
    editCounts: (projectId) =>
      inTenant((tx) => {
        const counted = (condition: SQL) => sql<number>`count(*) filter (where ${condition})::int`;
        return tx
          .select({
            designId: designProjects.id,
            title: designProjects.title,
            manualEdits: counted(sql`${designRevisions.origin} = 'manual'`),
            undos: counted(sql`${designRevisions.historyStep} = 'undo'`),
            redos: counted(sql`${designRevisions.historyStep} = 'redo'`),
          })
          .from(designProjects)
          .leftJoin(designRevisions, eq(designRevisions.designId, designProjects.id))
          .where(eq(designProjects.projectId, projectId))
          .groupBy(designProjects.id)
          .orderBy(asc(designProjects.createdAt), asc(designProjects.id));
      }),
    withLockedDesign: (designId, work) =>
      inTenant(async (tx) => {
        const [design] = await tx.select().from(designProjects).where(eq(designProjects.id, designId)).for('update');
        return design ? work(lockedDesign(tx, design)) : null;
      }),
  };
}

export type DesignCommentRecord = typeof designComments.$inferSelect;
export type DesignCommentWithAuthor = DesignCommentRecord & { authorName: string };

export interface NewDesignComment {
  designId: string;
  path: string;
  anchor: unknown;
  snapshot: unknown;
  body: string;
  createdBy: string;
}

export interface DesignCommentsRepository {
  create(input: NewDesignComment): Promise<DesignCommentRecord>;
  /** Oldest first. */
  list(designId: string): Promise<DesignCommentWithAuthor[]>;
  /** `null` when the design has no such comment for this organization. */
  setStatus(designId: string, id: string, status: DesignCommentRecord['status'], userId: string): Promise<DesignCommentRecord | null>;
}

export function buildDesignCommentsRepository(pool: Pool, orgId: string): DesignCommentsRepository {
  const inTenant = <T>(work: (tx: PgDatabase) => Promise<T>) => withTenantTx(pool, orgId, work);
  return {
    create: (input) => inTenant(async (tx) => (await tx.insert(designComments).values({ orgId, ...input }).returning())[0]!),
    list: (designId) =>
      inTenant(async (tx) => {
        const rows = await tx
          .select({ comment: designComments, authorName: user.name })
          .from(designComments)
          .innerJoin(user, eq(user.id, designComments.createdBy))
          .where(eq(designComments.designId, designId))
          .orderBy(asc(designComments.createdAt), asc(designComments.id));
        return rows.map(({ comment, authorName }) => ({ ...comment, authorName }));
      }),
    setStatus: (designId, id, status, userId) =>
      inTenant(async (tx) => {
        const resolved = status === 'resolved';
        const [row] = await tx
          .update(designComments)
          .set({ status, resolvedBy: resolved ? userId : null, resolvedAt: resolved ? new Date() : null })
          .where(and(eq(designComments.designId, designId), eq(designComments.id, id)))
          .returning();
        return row ?? null;
      }),
  };
}
