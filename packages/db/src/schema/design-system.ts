/**
 * The design system a project designs with (SDD-141; WO-939). The systems themselves ship with the server;
 * only the choice is stored.
 */
import { foreignKey, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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
