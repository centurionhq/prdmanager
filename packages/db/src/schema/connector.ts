/**
 * A project's data connectors (SDD-156, PRD-046 R18.4; WO-1101). `secret` is ciphertext made by the server
 * with a key this database never sees. `cached_data` is what the source answered last.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth.js';
import { projects } from './projects.js';

export const projectConnectors = pgTable(
  'project_connectors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    secret: text('secret'),
    minIntervalSeconds: integer('min_interval_seconds').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    attemptedAt: timestamp('attempted_at', { withTimezone: true, mode: 'date' }),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true, mode: 'date' }),
    lastFailureAt: timestamp('last_failure_at', { withTimezone: true, mode: 'date' }),
    cachedData: jsonb('cached_data'),
  },
  (table) => [
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'project_connectors_project_org_fk' }),
    uniqueIndex('project_connectors_key_idx').on(table.projectId, table.key),
    index('project_connectors_org_id_idx').on(table.orgId),
    check('project_connectors_name_length', sql`char_length(${table.name}) BETWEEN 1 AND 80`),
    check('project_connectors_interval', sql`${table.minIntervalSeconds} BETWEEN 60 AND 86400`),
    check('project_connectors_cache_size', sql`octet_length(${table.cachedData}::text) <= 600000`),
  ],
);
