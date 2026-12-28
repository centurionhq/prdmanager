/** WO-978 — the evaluation's driver against the real routes, with a fake model. */
import { describe, expect, test } from 'vitest';
import { createHttpDriver, runEvaluation } from '../../scripts/eval-construir.mjs';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, useConstruirServer } from '../helpers/construir.js';

describe('eval-construir over HTTP (WO-978)', () => {
  const server = useConstruirServer();

  test('signs in, talks, confirms the card and measures the turns', async () => {
    const llm = createFakeLlmClient([calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }), says('Creado.'), calls({ name: 'check_requirements' }), says('Falta.')]);
    const { app, org, project, user } = await server.setup(llm);
    const account = await user({ project: 'editor' });
    let publicUrl = '';
    const fetchImpl = async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      const target = new URL(url);
      publicUrl = target.origin;
      const res = await app.inject({ method: (init.method ?? 'GET') as 'GET', url: target.pathname, headers: { ...init.headers, host: target.host }, ...(init.body ? { payload: init.body } : {}) });
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) for (const item of [value].flat()) headers.append(name, String(item));
      return new Response(res.payload, { status: res.statusCode, headers });
    };
    const driver = createHttpDriver({ baseUrl: server.publicUrl, email: account.email, password: 'correct-horse-battery-staple', orgSlug: org.slug, projectSlug: project.slug, fetchImpl });

    const report = await runEvaluation(driver, [{ id: 'bc', turns: ['quiero un BC', '¿qué falta?'], confirm: true, expect: { proposes: 'BC', tools: ['check_requirements'] } }]);

    expect(publicUrl).toBe(new URL(server.publicUrl).origin);
    expect(report.cases[0]).toMatchObject({ passed: true, failures: [], requirements: { publishable: false }, metrics: { toolCalls: 2, toolErrors: 0 } });
  });
});
