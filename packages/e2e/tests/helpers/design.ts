/** Designs and conversations put there directly; their files are written by the server's own store. */
import { seedCommand } from './bin.js';
import { testPgConfig, type PgTestDb } from './db.js';

interface Scope {
  orgId: string;
  projectId: string;
}

async function insert(db: PgTestDb, sql: string, values: unknown[]): Promise<string> {
  const { rows } = await db.ownerPool.query<{ id: string }>(`${sql} RETURNING id::text AS id`, values);
  return rows[0]!.id;
}

export async function createConversation(db: PgTestDb, { orgId, projectId }: Scope, ownerId: string, title: string): Promise<string> {
  return insert(db, `INSERT INTO agent_conversations (org_id, project_id, owner_id, origin, title) VALUES ($1, $2, $3, 'construir', $4)`, [orgId, projectId, ownerId, title]);
}

export async function attachDocument(db: PgTestDb, conversationId: string, documentId: string): Promise<void> {
  await db.ownerPool.query(
    `UPDATE agent_conversations SET document_id = $2, updated_at = now(),
       document_attached_seq = (SELECT coalesce(max(seq), 0) FROM agent_messages WHERE conversation_id = $1)
     WHERE id = $1`,
    [conversationId, documentId],
  );
}

export async function createDesign(
  db: PgTestDb,
  { orgId, projectId }: Scope,
  design: { title: string; kind: string; createdBy: string; conversationId?: string },
): Promise<string> {
  return insert(db, `INSERT INTO design_projects (org_id, project_id, conversation_id, title, kind, created_by) VALUES ($1, $2, $3, $4, $5, $6)`, [
    orgId,
    projectId,
    design.conversationId ?? null,
    design.title,
    design.kind,
    design.createdBy,
  ]);
}

export async function linkDocument(db: PgTestDb, designId: string, documentId: string): Promise<void> {
  await db.ownerPool.query('UPDATE design_projects SET document_id = $2, updated_at = now() WHERE id = $1', [designId, documentId]);
}

export function writeDesignFile(
  orgId: string,
  design: string,
  file: { path: string; content: string; expectedVersion: number | null },
  author: { createdBy: string; origin: 'agent' | 'manual'; summary: string },
): void {
  seedCommand({ op: 'writeFile', database: testPgConfig().appUrl, org: orgId, design, ...file, ...author });
}
