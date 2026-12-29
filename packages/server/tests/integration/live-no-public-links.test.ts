/**
 * WO-1108 (SDD-156, PRD-046 R13.5): nothing is published outside the organization. No route answers for a
 * design or an export without a session or a token of the organization, the preview origin only answers a
 * signed link, and there is no action that publishes or deploys. This is a guard: a new public route has to
 * be added here on purpose.
 */
import type { AddressInfo } from 'node:net';
import { openTestPg, type PgTestDb } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { construirTools } from '../../src/agent/construir/turn.js';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { buildServer } from '../../src/build-server.js';
import { FakeMailer } from '../../src/mailer.js';
import { createPreviewServer } from '../../src/preview/listener.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

describe('nothing is published outside (WO-1108)', () => {
  let pg: PgTestDb;
  let app: ReturnType<typeof buildServer>;

  beforeAll(async () => {
    pg = await openTestPg();
    app = buildServer({ env: buildTestServerEnv(), pool: pg.appPool, mailer: new FakeMailer(), logger: false, llmClient: createFakeLlmClient([]) });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await pg.close();
  });

  const open = () => app.routeAccessRegistry.routes.filter((route) => 'public' in route.access).map((route) => route.path);

  test('no route without a session serves a design, an export or anything else of a project', () => {
    const paths = [...new Set(open())].sort();

    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => /design|export|document|conversation|attachment|connector|:project/i.test(path))).toEqual([]);
    expect(paths).toEqual([
      '/api/app/csrf-token',
      '/api/app/invitations/:id/accept',
      '/api/app/organizations/:orgSlug/access-requests',
      '/api/auth/*',
      '/api/health',
      '/api/health/turns',
    ]);
  });

  test('no route or agent tool publishes or deploys a design', () => {
    const routes = app.routeAccessRegistry.routes.map((route) => route.path);
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.filter((path) => /deploy|public-link|publish/i.test(path) && /design|export/i.test(path))).toEqual([]);

    const tools = construirTools({} as never, {} as never, {} as never, '', {} as never).map((tool) => tool.name);
    expect(tools.filter((name) => /publish|deploy|public/i.test(name))).toEqual([]);
  });

  test('the preview origin answers nothing that is not a signed link', async () => {
    const server = createPreviewServer({ pool: pg.appPool, secret: 's'.repeat(32), appOrigin: 'https://app.example.test' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (const path of ['/', '/d/', '/s/x', '/t/x', '/i/x', '/d/eyJ9.sig/index.html', '/exports/1', '/share/1']) {
        expect([path, (await fetch(base + path)).status]).toEqual([path, 404]);
      }
    } finally {
      server.close();
    }
  });
});
