/**
 * The design system a project designs with (SDD-141; WO-939). The systems themselves ship with the server;
 * only the choice is stored.
 */
import { foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth.js';
import { projects } from './projects.js';

export const projectDesignSystems = pgTable(
  'project_design_systems',
  {
    projectId: uuid('project_id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    systemId: text('system_id').notNull(),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'project_design_systems_project_org_fk' }),
    index('project_design_systems_org_id_idx').on(table.orgId),
  ],
);

/** A design system a project owns (SDD-153; WO-1001). `version` is the head: what the next write expects. */
export const designSystems = pgTable(
  'design_systems',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(),
    origin: jsonb('origin').notNull(),
    version: integer('version').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    unique('design_systems_id_org_project_uq').on(table.id, table.orgId, table.projectId),
    foreignKey({ columns: [table.projectId, table.orgId], foreignColumns: [projects.id, projects.orgId], name: 'design_systems_project_org_fk' }),
    index('design_systems_org_project_idx').on(table.orgId, table.projectId, table.name),
  ],
);

/** Never rewritten: the only thing added to a version afterwards is who approved it. */
export const designSystemVersions = pgTable(
  'design_system_versions',
  {
    systemId: uuid('system_id').notNull(),
    version: integer('version').notNull(),
    orgId: text('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    document: jsonb('document').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    approvedBy: text('approved_by').references(() => user.id),
    approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    primaryKey({ columns: [table.systemId, table.version], name: 'design_system_versions_pkey' }),
    foreignKey({ columns: [table.systemId, table.orgId, table.projectId], foreignColumns: [designSystems.id, designSystems.orgId, designSystems.projectId], name: 'design_system_versions_system_fk' }).onDelete('cascade'),
  ],
);
