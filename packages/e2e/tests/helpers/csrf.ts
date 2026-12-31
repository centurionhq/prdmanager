/**
 * The CSRF handshake of a mutating `/api/app/*` request: the double-submit cookie of
 * `GET /api/app/csrf-token`, the matching `x-csrf-token` header and a trusted `Origin`.
 */
import type { injectThrough } from './stack.js';

export interface App {
  inject: ReturnType<typeof injectThrough>;
}

/** The headers of a mutating call, with the session's cookie beside the CSRF one. */
export async function mutationHeaders(app: App, host: { host: string }, origin: string, sessionCookie?: string): Promise<{ host: string; origin: string; cookie: string; 'x-csrf-token': string }> {
  const res = await app.inject({ method: 'GET', url: '/api/app/csrf-token', headers: { ...host, origin } });
  const setCookie = res.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(';')[0]!;
  const { token } = res.json<{ token: string }>();
  return { ...host, origin, cookie: sessionCookie ? `${sessionCookie}; ${cookie}` : cookie, 'x-csrf-token': token };
}
