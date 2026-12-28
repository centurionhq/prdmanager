/**
 * What a project asked the agent to remember (SDD-154, PRD-046 R15; WO-1048): short texts, with who saved
 * them and when. Saved and deleted, never rewritten.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth.js';
import { projects } from './projects.js';

/** It enters the prompt of every turn (F5-28), so it stays short. */
export const PREFERENCE_MAX_LENGTH = 500;

export const projectPreferences = pgTable(
  'project_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    text: text('text').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'project_preferences_project_org_fk' }),
    index('project_preferences_project_idx').on(table.projectId, table.createdAt),
    index('project_preferences_org_id_idx').on(table.orgId),
    check('project_preferences_text_length', sql`char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(PREFERENCE_MAX_LENGTH))}`),
  ],
);
