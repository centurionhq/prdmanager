/**
 * Mounts better-auth on `/api/auth/*` behind the SDD-006 allowlist (WO-093): everything not in
 * `AUTH_ALLOWED_PATHS` 404s with the shared error envelope before ever reaching `auth.handler`.
 */
import { errorEnvelope } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { ServerEnv } from '../env.js';
import {
  isRateLimitedAuthPath,
  isSessionPasswordPath,
  resolveAuthRateLimitAccountKey,
  type AuthRateLimiters,
} from '../rate-limit/auth-rate-limits.js';
import { isAllowedAuthPath } from './allowlist.js';
import { readSession, type Auth } from './build-auth.js';
import { createHostGuardHook } from './host-guard.js';
import { sendFetchResponse, toFetchRequest } from './to-fetch-request.js';

export const AUTH_PREFIX = '/api/auth';

export interface RegisterAuthOptions {
  auth: Auth;
  env: ServerEnv;
  rateLimiters: AuthRateLimiters;
}

function stripAuthPrefix(url: string): string {
  const withoutPrefix = url.startsWith(AUTH_PREFIX) ? url.slice(AUTH_PREFIX.length) : url;
  const pathname = withoutPrefix.split('?')[0];
  return pathname && pathname.length > 0 ? pathname : '/';
}

/** Registered directly on `app` (like `registerHealthRoute`), not as an encapsulated Fastify
 * plugin: `/api/auth/*` needs no isolated context, and a plain route stays synchronously ready. */
export function registerAuth(app: FastifyInstance, opts: RegisterAuthOptions): void {
  const { auth, env, rateLimiters } = opts;

  app.all(
    `${AUTH_PREFIX}/*`,
    // WO-110: better-auth manages its own per-endpoint auth internally (the allowlist above is the
    // only gate this server adds), so the whole catch-all is `public` from this registry's point of view.
    { onRequest: createHostGuardHook(env), config: { access: { public: true } } },
    async (req, reply) => {
      const pathname = stripAuthPrefix(req.url);
      if (!isAllowedAuthPath(pathname, req.method)) {
        reply.code(404).send(errorEnvelope('not_found', 'route not found'));
        return;
      }

      if (isRateLimitedAuthPath(pathname)) {
        const accountKey = isSessionPasswordPath(pathname)
          ? (await readSession(auth, toFetchRequest(req, env.publicUrl).headers))?.user.id
          : resolveAuthRateLimitAccountKey(pathname, req);
        const result = await rateLimiters[pathname].check(req, accountKey);
        if (!result.allowed) {
          reply.header('retry-after', String(result.retryAfterSeconds));
          reply.code(429).send(errorEnvelope('rate_limited', 'rate limited'));
          return;
        }
      }

      const request = toFetchRequest(req, env.publicUrl);
      const response = await auth.handler(request);
      await sendFetchResponse(response, reply);
    },
  );
}
