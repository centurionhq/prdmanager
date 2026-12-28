/**
 * Exported files (SDD-155; WO-1059): what an export job produced, kept in Postgres until it expires, under the
 * same tenant isolation as everything else and capped per organization.
 */
import { foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth.js';
import { bytea } from './custom-types.js';
import { designProjects } from './design.js';
import { agentJobs } from './jobs.js';

export const designExports = pgTable(
  'design_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    jobId: uuid('job_id').notNull(),
    format: text('format').notNull(),
    fileName: text('file_name').notNull(),
    mediaType: text('media_type').notNull(),
    bytes: integer('bytes').notNull(),
    content: bytea('content').notNull(),
    /** What could not be converted, told to the person. */
    notes: jsonb('notes').$type<string[]>().notNull(),
    requestedBy: text('requested_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    unique('design_exports_job_id_key').on(table.jobId),
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'design_exports_design_org_fk' }),
    foreignKey({ columns: [table.jobId, table.orgId], foreignColumns: [agentJobs.id, agentJobs.orgId], name: 'design_exports_job_org_fk' }),
    index('design_exports_org_id_idx').on(table.orgId),
    index('design_exports_expires_idx').on(table.expiresAt),
  ],
);
