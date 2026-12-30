/** WO-945 — the evaluation's driver against the real routes and runner, with a fake model. */
import { describe, expect, test } from 'vitest';
import { CASES, createDesignDriver, runEvaluation } from '../../scripts/eval-design.mjs';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDesignJobRunner } from '../../src/design/generate-job.js';
import { buildTestServerEnv } from '../helpers/test-env.js';
import { calls, says, useConstruirServer } from '../helpers/construir.js';
import { delivers } from '../helpers/design-job.js';

describe('eval-design over HTTP (WO-945)', () => {
  const server = useConstruirServer();

  test('proposes, confirms, waits for the job and reads what it wrote', async () => {
    const llm = createFakeLlmClient([calls({ name: 'propose_design', args: { title: 'Atrasos', designKind: 'dashboard', brief: 'Las órdenes atrasadas.' } }), says('En cola.')]);
    const { app, org, project, user } = await server.setup(llm);
    const account = await user({ project: 'editor' });
    const runner = createDesignJobRunner({ pool: server.pg.appPool, graphDb: server.graphDb, llmClient: createFakeLlmClient(delivers()), env: buildTestServerEnv(), pollMs: 10 });
    const fetchImpl = async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      const target = new URL(url);
      const res = await app.inject({ method: (init.method ?? 'GET') as 'GET', url: `${target.pathname}${target.search}`, headers: { ...init.headers, host: target.host }, ...(init.body ? { payload: init.body } : {}) });
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) for (const item of [value].flat()) headers.append(name, String(item));
      return new Response(res.payload, { status: res.statusCode, headers });
    };
    const driver = createDesignDriver({ baseUrl: server.publicUrl, email: account.email, password: 'correct-horse-battery-staple', orgSlug: org.slug, projectSlug: project.slug, fetchImpl });

    runner.start();
    const report = await runEvaluation(driver, CASES.filter((evalCase) => evalCase.id === 'tablero'), { pollMs: 20, timeoutMs: 20_000 });
    await runner.stop();

    expect(report.cases[0]).toMatchObject({ passed: true, failures: [], files: 1 });
  });
});
