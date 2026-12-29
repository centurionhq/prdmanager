/**
 * A project's own skills and templates (SDD-154, PRD-046 R15.5; WO-1036): text, with who wrote it and who
 * approved or rejected the version there is now. A change is a new version and waits for approval again.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth.js';
import { projects } from './projects.js';

export const userContent = pgTable(
  'user_content',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    type: text('type', { enum: ['skill', 'template'] }).notNull(),
    name: text('name').notNull(),
    whenToUse: text('when_to_use').notNull(),
    kinds: jsonb('kinds').$type<string[]>().notNull(),
    /** `path → text`. */
    files: jsonb('files').$type<Record<string, string>>().notNull(),
    status: text('status', { enum: ['pending', 'approved', 'rejected'] }).notNull().default('pending'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    reviewedBy: text('reviewed_by').references(() => user.id),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'date' }),
    reason: text('reason'),
  },
  (table) => [
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'user_content_project_org_fk' }),
    uniqueIndex('user_content_name_idx').on(table.projectId, table.type, table.name),
    index('user_content_org_id_idx').on(table.orgId),
    check('user_content_type', sql`${table.type} IN ('skill', 'template')`),
    check('user_content_status', sql`${table.status} IN ('pending', 'approved', 'rejected')`),
    check('user_content_name_length', sql`char_length(${table.name}) BETWEEN 1 AND 100`),
    check('user_content_when_length', sql`char_length(${table.whenToUse}) BETWEEN 1 AND 300`),
    check('user_content_files_size', sql`octet_length(${table.files}::text) <= 600000`),
    check('user_content_review', sql`(${table.status} = 'pending') = (${table.reviewedBy} IS NULL)`),
  ],
);
