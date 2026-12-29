/**
 * `.../media` (SDD-156, PRD-046 R16.3; WO-1091): which media features the server offers. Today none: each
 * comes back disabled with the reason the media port gives.
 */
import { can } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { MediaProvider } from '../agent/media-provider.js';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ForbiddenError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const MEDIA_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/media';

export function registerMediaRoutes(app: FastifyInstance, { auth, pool, env, media }: { auth: Auth; pool: Pool; env: ServerEnv; media: MediaProvider }): void {
  app.get<{ Params: { orgSlug: string; projectSlug: string } }>(MEDIA_ROUTE, { config: { access: { kind: 'session' as const } } }, async (req) => {
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, req.params.orgSlug, session.user.id);
    const { subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, session.user.id);
    if (!can(subject, 'view')) throw new ForbiddenError();
    return { capabilities: media.capabilities() };
  });
}
