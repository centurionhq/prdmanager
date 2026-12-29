/**
 * Design storage (SDD-141, ADR-012 D8; WO-919): a design, its current files, every content a file has had
 * and its revisions. Designs live in Postgres, not on disk, under the same tenant isolation as everything
 * else. File versions and revisions are append-only for the application.
 */
import { bigint, check, foreignKey, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { agentConversations } from './agent.js';
import { organization, user } from './auth.js';
import { documents, documentVersions } from './documents.js';
import { projects } from './projects.js';

export const designKind = pgEnum('design_kind', ['web_prototype', 'mobile_app', 'wireframe', 'dashboard', 'landing', 'document', 'deck', 'graphic', 'email']);
export const designRevisionOrigin = pgEnum('design_revision_origin', ['agent', 'manual', 'restore']);
export const designHistoryStep = pgEnum('design_history_step', ['undo', 'redo']);
export const designCommentStatus = pgEnum('design_comment_status', ['open', 'resolved']);

/** The same 1 MB the contracts declare, enforced again by the database. */
export const DESIGN_FILE_MAX_BYTES = 1024 * 1024;

export const designProjects = pgTable(
  'design_projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    conversationId: uuid('conversation_id'),
    documentId: uuid('document_id'),
    /** The section of the document the design illustrates (PRD-046 R4.5). */
    sectionAnchor: text('section_anchor'),
    title: text('title').notNull(),
    kind: designKind('kind').notNull(),
    /** The number of the last revision; 0 before the first. */
    revision: integer('revision').notNull().default(0),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    unique('design_projects_id_org_id_key').on(table.id, table.orgId),
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'design_projects_project_org_fk' }),
    foreignKey({ columns: [table.conversationId, table.orgId], foreignColumns: [agentConversations.id, agentConversations.orgId], name: 'design_projects_conversation_org_fk' }),
    foreignKey({ columns: [table.documentId, table.orgId], foreignColumns: [documents.id, documents.orgId], name: 'design_projects_document_org_fk' }),
    index('design_projects_org_id_idx').on(table.orgId),
    index('design_projects_project_idx').on(table.projectId, table.updatedAt),
    index('design_projects_conversation_id_idx').on(table.conversationId),
    index('design_projects_document_id_idx').on(table.documentId),
  ],
);

export const designFiles = pgTable(
  'design_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    path: text('path').notNull(),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    bytes: integer('bytes').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_files_design_org_fk' }),
    unique('design_files_design_path_key').on(table.designId, table.path),
    index('design_files_org_id_idx').on(table.orgId),
    check('design_files_size', sql`octet_length(${table.content}) <= ${sql.raw(String(DESIGN_FILE_MAX_BYTES))}`),
  ],
);

export const designFileVersions = pgTable(
  'design_file_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    path: text('path').notNull(),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    bytes: integer('bytes').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_file_versions_design_org_fk' }),
    unique('design_file_versions_design_path_version_key').on(table.designId, table.path, table.version),
    index('design_file_versions_org_id_idx').on(table.orgId),
  ],
);

export const designRevisions = pgTable(
  'design_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    number: integer('number').notNull(),
    origin: designRevisionOrigin('origin').notNull(),
    summary: text('summary').notNull(),
    /** `{path, version, bytes}[]`: every file as it was, by the version whose content `design_file_versions` keeps. */
    files: jsonb('files').$type<{ path: string; version: number; bytes: number }[]>().notNull(),
    /** Set by undo and redo alone: the revision whose files these are, where redo goes next, and which it was. */
    restoredFrom: integer('restored_from'),
    redoTo: integer('redo_to'),
    historyStep: designHistoryStep('history_step'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_revisions_design_org_fk' }),
    unique('design_revisions_design_number_key').on(table.designId, table.number),
    index('design_revisions_org_id_idx').on(table.orgId),
  ],
);

/** A comment on an element, a point or an area of a screen (WO-957). The application never deletes one (R11.3). */
export const designComments = pgTable(
  'design_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    path: text('path').notNull(),
    anchor: jsonb('anchor').notNull(),
    /** What was anchored to looked like when the comment was made; its current state is worked out from it. */
    snapshot: jsonb('snapshot').notNull(),
    body: text('body').notNull(),
    status: designCommentStatus('status').notNull().default('open'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    resolvedBy: text('resolved_by').references(() => user.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_comments_design_org_fk' }),
    index('design_comments_org_id_idx').on(table.orgId),
    index('design_comments_design_idx').on(table.designId, table.createdAt),
  ],
);

/**
 * An element a person locked (SDD-163, WO-1171). Kept apart from the source, so that no undo or rewrite
 * removes it; the application adds and removes locks and never rewrites one.
 */
export const designElementLocks = pgTable(
  'design_element_locks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    path: text('path').notNull(),
    elementId: text('element_id').notNull(),
    lockedBy: text('locked_by')
      .notNull()
      .references(() => user.id),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_element_locks_design_org_fk' }),
    unique('design_element_locks_design_path_element_key').on(table.designId, table.path, table.elementId),
    index('design_element_locks_org_id_idx').on(table.orgId),
  ],
);

/** What the database holds of a design system's CSS at most. */
export const DESIGN_PIN_TOKENS_MAX_BYTES = 512 * 1024;

/**
 * The revision of a design that was approved with a published version of its document (SDD-168 D1, WO-1197),
 * with the tokens it was seen with. Append-only: the newest row per document and design rules, within the
 * published version. No file is copied, `design_file_versions` already keeps them.
 */
export const designPins = pgTable(
  'design_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The order rows were added in: two of one transaction share their time. */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    documentId: uuid('document_id').notNull(),
    documentVersionId: uuid('document_version_id').notNull(),
    designId: uuid('design_id').notNull(),
    revision: integer('revision').notNull(),
    sectionAnchor: text('section_anchor'),
    /** A design system the server ships has no versions, and both are `null` when there was none. */
    designSystemId: text('design_system_id'),
    designSystemVersion: integer('design_system_version'),
    tokensCss: text('tokens_css').notNull(),
    pinnedBy: text('pinned_by')
      .notNull()
      .references(() => user.id),
    pinnedAt: timestamp('pinned_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'design_pins_project_org_fk' }),
    foreignKey({ columns: [table.documentId, table.orgId], foreignColumns: [documents.id, documents.orgId], name: 'design_pins_document_org_fk' }),
    foreignKey({ columns: [table.documentVersionId], foreignColumns: [documentVersions.id], name: 'design_pins_document_version_fk' }),
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_pins_design_org_fk' }),
    index('design_pins_org_id_idx').on(table.orgId),
    index('design_pins_document_idx').on(table.documentId, table.designId, table.seq),
    index('design_pins_design_idx').on(table.designId),
    check('design_pins_revision', sql`${table.revision} > 0`),
    check('design_pins_tokens_size', sql`octet_length(${table.tokensCss}) <= ${sql.raw(String(DESIGN_PIN_TOKENS_MAX_BYTES))}`),
  ],
);
