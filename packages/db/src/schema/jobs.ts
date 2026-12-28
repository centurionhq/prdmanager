/**
 * Background jobs (SDD-141, ADR-012 D7; WO-928): design generation runs as a row here, with its events,
 * inside the server process. The queue is one for the whole server, so picking the next job crosses
 * organizations and happens in the `claim_agent_job` function of the migration; everything else is
 * tenant-scoped like any other table.
 */
import { boolean, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth.js';
import { designProjects } from './design.js';

export const agentJobStatus = pgEnum('agent_job_status', ['queued', 'running', 'succeeded', 'failed', 'cancelled']);

export type AgentJobKind = 'design' | 'export';

export const agentJobs = pgTable(
  'agent_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    status: agentJobStatus('status').notNull().default('queued'),
    /** What runs it. Each kind has its own queue order and concurrency. */
    kind: text('kind').$type<AgentJobKind>().notNull().default('design'),
    /** What was asked; opaque here. */
    request: jsonb('request').notNull(),
    attempt: integer('attempt').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    errorCode: text('error_code'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    /** Who is running it, and until when that claim holds without being renewed. */
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true, mode: 'date' }),
    requestedBy: text('requested_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    unique('agent_jobs_id_org_id_key').on(table.id, table.orgId),
    foreignKey({ columns: [table.designId, table.orgId], foreignColumns: [designProjects.id, designProjects.orgId], name: 'agent_jobs_design_org_fk' }),
    index('agent_jobs_org_created_idx').on(table.orgId, table.createdAt),
    index('agent_jobs_design_id_idx').on(table.designId),
    index('agent_jobs_queue_idx').on(table.status, table.createdAt),
  ],
);

export const agentJobEvents = pgTable(
  'agent_job_events',
  {
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').notNull(),
    /** 1, 2, 3... within its job: what a stream resumes from. */
    seq: integer('seq').notNull(),
    data: jsonb('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.seq], name: 'agent_job_events_pkey' }),
    foreignKey({ columns: [table.jobId, table.orgId], foreignColumns: [agentJobs.id, agentJobs.orgId], name: 'agent_job_events_job_org_fk' }),
    index('agent_job_events_org_id_idx').on(table.orgId),
  ],
);
