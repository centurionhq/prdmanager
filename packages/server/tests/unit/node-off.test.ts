import { createPool } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { LIVEDOC_ROUTES, PORTED_ROUTES } from '../../src/node-off.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

describe('PRDM_NODE_OFF=ported', () => {
  test('answers 501 for what the gateway serves, leaves the rest, and lists only real routes', async () => {
    // The routes of the agent exist only with a model.
    const env = { ...buildTestServerEnv(), nodeOff: true };
    // Neither opens a socket: nothing here gets as far as the database or a mail.
    const pool = createPool({ connectionString: env.databaseUrl });
    const lines: string[] = [];
    // The routes of the agent exist only with a model.
    const app = buildServer({ env, pool, llmClient: {} as never, mailer: { send: async () => {} } as never, pluginRepoDir: '/nowhere', logger: { level: 'info', stream: { write: (line: string) => lines.push(line) } } });
    await app.ready();

    const registered = new Set(app.routeAccessRegistry.routes.map(({ method, path }) => `${method} ${path.replace(/:[^/]+/g, ':')}`));
    expect([...PORTED_ROUTES, ...LIVEDOC_ROUTES].filter((route) => !registered.has(route))).toEqual([]);

    const status = async (method: 'GET' | 'POST' | 'HEAD', url: string) => (await app.inject({ method, url })).statusCode;
    expect(await status('GET', '/api/app/organizations?token=s3cret')).toBe(501);
    expect(await status('HEAD', '/api/app/organizations/acme/projects/web/graph/tree')).toBe(501);
    expect(await status('POST', '/api/auth/sign-in/email')).toBe(501);
    expect(await status('GET', '/api/health')).toBe(200);
    expect(await status('GET', '/api/app/csrf-token')).toBe(200);
    expect(await status('POST', '/api/v1/projects/abc/code-reports')).not.toBe(501);

    const ours = lines.filter((line) => line.includes('[node-off]'));
    expect(ours.join('')).toContain('[node-off] GET /api/app/organizations 501');
    expect(ours.join('')).toContain('[node-off] served by Node: GET /api/health 200');
    expect(ours.join('')).not.toContain('s3cret');
    await app.close();
    await pool.end();
  });

  test('switches off the routes of the live document only when the gateway serves them', async () => {
    const blame = '/api/app/organizations/acme/projects/web/documents/PRD-001/blame';
    for (const gatewayLiveDoc of [false, true]) {
      const env = { ...buildTestServerEnv(), nodeOff: true, gatewayLiveDoc };
      const pool = createPool({ connectionString: env.databaseUrl });
      const app = buildServer({ env, pool, mailer: { send: async () => {} } as never, pluginRepoDir: '/nowhere', logger: false });
      await app.ready();
      // Served by Node, it refuses for lack of a session.
      expect((await app.inject({ method: 'GET', url: blame })).statusCode).toBe(gatewayLiveDoc ? 501 : 401);
      await app.close();
      await pool.end();
    }
  });
});
