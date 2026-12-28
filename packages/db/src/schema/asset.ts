/**
 * Files a person attaches to a conversation (SDD-155; WO-1060), bounded and under tenant isolation. An image
 * also has the path a design of the conversation names it with.
 */
import { foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { agentConversations } from './agent.js';
import { organization, user } from './auth.js';
import { bytea } from './custom-types.js';

export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: text('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').notNull(),
    name: text('name').notNull(),
    mediaType: text('media_type').notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    /** `assets/<name>.<ext>`, images only. */
    path: text('path'),
    content: bytea('content').notNull(),
    /** What the model may read of a document; `null` if none could be taken out. */
    extractedText: text('extracted_text'),
    uploadedBy: text('uploaded_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    unique('attachments_conversation_path_key').on(table.conversationId, table.path),
    foreignKey({ columns: [table.conversationId, table.orgId], foreignColumns: [agentConversations.id, agentConversations.orgId], name: 'attachments_conversation_org_fk' }).onDelete('cascade'),
    index('attachments_org_id_idx').on(table.orgId),
    index('attachments_conversation_idx').on(table.conversationId, table.createdAt),
  ],
);
