/**
 * Who may do what on Construir's routes (SDD-140): every one of them needs both `use_agent` and
 * `edit_document` on the project, and a conversation is only ever found by its owner, under its own project.
 * "Not yours", "another project's", "the editor panel's" and "does not exist" are the same 404.
 */
import { can, CONSTRUIR_TURN_HEADER, construirTurnIdSchema } from '@prdm/contracts';
import { createTenantDb, type AgentConversationRecord } from '@prdm/db';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ForbiddenError, NotFoundError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

const CONSTRUIR_PROJECT_PREFIX = '/api/app/organizations/:orgSlug/projects/:projectSlug/construir';
export const CONSTRUIR_ROUTE_PREFIX = `${CONSTRUIR_PROJECT_PREFIX}/conversations`;
export const CONSTRUIR_PREFERENCES_ROUTE = `${CONSTRUIR_PROJECT_PREFIX}/preferences`;
export const CONSTRUIR_METRICS_ROUTE = `${CONSTRUIR_PROJECT_PREFIX}/metrics`;

export interface ConstruirRouteParams {
  orgSlug: string;
  projectSlug: string;
}

export interface ConversationRouteParams extends ConstruirRouteParams {
  conversationId: string;
}

export async function requireConstruirAccess(deps: { auth: Auth; pool: Pool; env: ServerEnv }, req: FastifyRequest, params: ConstruirRouteParams) {
  const { auth, pool, env } = deps;
  const session = await requireAppSession(auth, req, env.publicUrl);
  const userId = session.user.id;
  const org = await requireMemberOrg(pool, params.orgSlug, userId);

  /** Re-read on each call: a role change or removal mid-turn takes effect on the very next tool call. */
  const loadSubject = async () => {
    const freshOrg = await requireMemberOrg(pool, params.orgSlug, userId);
    return (await resolveVisibleProject(pool, freshOrg, params.projectSlug, userId)).subject;
  };

  const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, userId);
  if (!can(subject, 'use_agent') || !can(subject, 'edit_document')) throw new ForbiddenError();

  const tenantDb = createTenantDb(pool).forOrg(org.id);
  return { session, userId, org, project, subject, loadSubject, tenantDb, documents: tenantDb.forProject(project.id).documents };
}

export type ConstruirAccess = Awaited<ReturnType<typeof requireConstruirAccess>>;

export function turnIdOf(req: FastifyRequest): string | undefined {
  return construirTurnIdSchema.safeParse(req.headers[CONSTRUIR_TURN_HEADER]).data;
}

export async function requireOwnConversation(access: ConstruirAccess, conversationId: string): Promise<AgentConversationRecord> {
  if (!z.uuid().safeParse(conversationId).success) throw new NotFoundError();
  const conversation = await access.tenantDb.agent.conversations.findById(conversationId);
  if (!conversation || conversation.ownerId !== access.userId || conversation.projectId !== access.project.id || conversation.origin !== 'construir') throw new NotFoundError();
  return conversation;
}
