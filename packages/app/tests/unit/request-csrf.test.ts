import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from '../../src/api/request.js';

afterEach(() => vi.unstubAllGlobals());

/** A server that, like the real one, makes a new secret for whoever asks before holding its cookie. */
function server() {
  let secret = 0;
  let cookie: string | null = null;
  const tokens = vi.fn();
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/app/csrf-token') {
      tokens();
      const mine = cookie ?? String((secret += 1));
      await Promise.resolve();
      cookie = mine;
      return new Response(JSON.stringify({ token: mine }), { status: 200 });
    }
    const ok = (init.headers as Record<string, string>)['x-csrf-token'] === cookie;
    return new Response(JSON.stringify(ok ? { ok } : { error: { code: 'forbidden', message: 'invalid csrf token' } }), { status: ok ? 200 : 403 });
  });
  return tokens;
}

describe('CSRF token of requests made at once (WO-1139)', () => {
  it('asks for one token while there is no cookie yet, so that none invalidates another', async () => {
    const tokens = server();
    const post = () => request('/api/app/organizations/a/projects/p/designs/d/preview', { method: 'POST', body: {} });
    await expect(Promise.all([post(), post(), post(), post()])).resolves.toHaveLength(4);
    expect(tokens).toHaveBeenCalledTimes(1);
    // A later request asks again: the token is not kept.
    await post();
    expect(tokens).toHaveBeenCalledTimes(2);
  });
});
