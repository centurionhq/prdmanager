/** WO-979 — research over a real project: its own tools find the source and the quote is checked against it. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { runResearch } from '../../src/agent/research/run-research.js';
import { calls, seedApprovedBusinessCase, useConstruirServer } from '../helpers/construir.js';

describe('construir research (WO-979)', () => {
  const server = useConstruirServer();

  test('reads the evidence and keeps the claim its source supports', async () => {
    const llm = createFakeLlmClient([
      calls({ name: 'search_evidence', args: { query: 'atrasan órdenes' } }),
      calls({ name: 'record_evidence', args: { records: [{ claim: 'Nadie se entera', sourceId: 'FB-901', quote: 'Nadie se entera.', confidence: 'medium' }] } }),
    ]);
    const { org, project } = await server.setup(llm);
    await seedApprovedBusinessCase(server.pg, { orgId: org.id, projectId: project.id });
    const record = (await createTenantDb(server.pg.appPool).forOrg(org.id).projects.findBySlug(project.slug))!;

    const result = await runResearch({
      llmClient: llm,
      question: '¿Se avisan los atrasos?',
      toolCtx: {
        pool: server.pg.appPool,
        graphDb: server.graphDb,
        orgId: org.id,
        project: record,
        conversationId: 'none',
        requestedBy: 'none',
        loadDocument: async () => null,
        loadSubject: async () => ({ orgRole: 'owner' }),
      },
    });

    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('FB-901');
    expect(result).toMatchObject({ status: 'done', records: [{ sourceId: 'FB-901' }] });
  });
});
