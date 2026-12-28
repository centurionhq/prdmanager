/**
 * WO-898 — the SSE turn runner the editor panel and Construir share: what neither route family's own tests
 * can see, because it is about the runner being one and the same.
 */
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createAgentTurnRunner, type PreparedTurn } from '../../src/agent/run-turn.js';
import { ConflictError } from '../../src/errors.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

describe('the agent turn runner (WO-898)', () => {
  let pg: PgTestDb;

  beforeAll(async () => {
    pg = await openTestPg();
  });

  afterEach(async () => {
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await pg.close();
  });

  async function runTurn(llmClient: ReturnType<typeof createFakeLlmClient>, prepare: (conversationId: string) => Promise<PreparedTurn>) {
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const user = await createUserFixture(pg);
    const conversation = await pg.ownerPool.query<{ id: string }>(`INSERT INTO agent_conversations (org_id, project_id, owner_id) VALUES ($1, $2, $3) RETURNING id`, [org.id, project.id, user.id]);
    const conversationId = conversation.rows[0]!.id;
    const runner = createAgentTurnRunner({ pool: pg.appPool, env: buildTestServerEnv(), llmClient });
    const app = Fastify({ logger: false });
    app.post('/turn', (req, reply) => runner.run({ req, reply, orgId: org.id, userId: user.id, prepare: () => prepare(conversationId) }));
    const res = await app.inject({ method: 'POST', url: '/turn' });
    await app.close();
    const usage = await pg.ownerPool.query(`SELECT total_tokens FROM llm_usage WHERE org_id = $1`, [org.id]);
    const messages = await pg.ownerPool.query(`SELECT role, content FROM agent_messages WHERE org_id = $1 ORDER BY seq`, [org.id]);
    return { res, usage: usage.rows, messages: messages.rows };
  }

  test('a turn that cannot be prepared gives its reservation back and never calls the model', async () => {
    const llmClient = createFakeLlmClient([]);
    const { res, usage, messages } = await runTurn(llmClient, async () => {
      throw new ConflictError('that card is no longer pending');
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(usage).toEqual([{ total_tokens: 0 }]);
    expect(messages).toEqual([]);
    expect(llmClient.calls).toEqual([]);
  });

  test('the turn context precedes the message and is not persisted; queued events follow the loop', async () => {
    const llmClient = createFakeLlmClient([[{ type: 'token', text: 'ok' }, { type: 'done', finishReason: 'stop' }]]);
    let queued = [{ type: 'plan' }];
    const { res, messages } = await runTurn(llmClient, async (conversationId) => ({
      conversationId,
      systemPrompt: 'stable',
      turnContext: 'today is Monday',
      userMessage: 'hi',
      tools: [],
      toolCtx: {} as PreparedTurn['toolCtx'],
      openingEvents: [{ type: 'requirements' }],
      drainEvents: () => queued.splice(0),
    }));

    expect(llmClient.calls[0]!.messages.map((message) => message.content)).toEqual(['stable', 'today is Monday', 'hi']);
    expect(res.payload.indexOf('event: requirements')).toBeLessThan(res.payload.indexOf('event: message_start'));
    expect(res.payload).toContain('event: plan');
    expect(messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'ok' },
    ]);
  });
});
