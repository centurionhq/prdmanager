/**
 * WO-1051 (SDD-154, PRD-046 R17): forking an own conversation from one of its messages: tool calls keep their
 * results, no card is pending, nothing is consumed, and nobody else's conversation can be forked.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONVERSATION_FORKS_PER_DAY, createTenantDb, MIGRATIONS_FOLDER } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, useConstruirServer } from '../helpers/construir.js';

type Message = { id: string; role: string; content: string; toolCallId: string | null; toolCalls: { id: string }[] | null };

describe('forking a construir conversation (WO-1051)', () => {
  const server = useConstruirServer();

  const PLAN = { tasks: [{ id: 't1', title: 'Entender', status: 'in_progress' }] };

  /** A conversation with one plain turn and one that calls two tools at once. */
  async function conversationWithTools() {
    const llmClient = createFakeLlmClient([
      says('Primera respuesta.'),
      calls({ name: 'set_plan', args: PLAN }, { name: 'get_project_status' }),
      says('Listo.'),
      says('Sigo en la bifurcación.'),
    ]);
    const ctx = await server.setup(llmClient);
    const id = await ctx.createConversation();
    await ctx.send(id, 'primer pedido');
    await ctx.send(id, 'segundo pedido');
    const messages = (await ctx.detail(id)).messages as Message[];
    const fork = (messageId: string, conversationId = id, cookie?: string, url = ctx.base()) => ctx.post(`${url}/${conversationId}/fork`, { messageId }, cookie);
    return { ...ctx, llmClient, id, messages, fork };
  }

  const transcript = (messages: Message[]) => messages.map((message) => [message.role, message.content, message.toolCallId]);

  async function usage(): Promise<unknown[]> {
    return (await server.pg.ownerPool.query(`SELECT total_tokens, request_count FROM llm_usage UNION ALL SELECT total_tokens, request_count FROM llm_global_usage`)).rows;
  }

  test('copies the conversation up to the message, leaves the original alone and consumes nothing', async () => {
    const { id, messages, fork, detail, llmClient, get, base } = await conversationWithTools();
    const before = await usage();

    const res = await fork(messages[1]!.id);

    expect(res.statusCode).toBe(200);
    const forked = res.json().conversation;
    expect(forked.id).not.toBe(id);
    expect(forked).toMatchObject({ title: 'primer pedido', forkedFromId: id, documentId: null });
    const copy = await detail(forked.id);
    expect(transcript(copy.messages)).toEqual(transcript(messages.slice(0, 2)));
    expect(copy).toMatchObject({ card: null, plan: null, edits: [] });
    expect(transcript((await detail(id)).messages)).toEqual(transcript(messages));
    expect(await usage()).toEqual(before);
    expect(llmClient.calls).toHaveLength(3);
    const listed = (await get(base())).json().conversations as { id: string; forkedFromId: string | null }[];
    expect(listed.map((conversation) => [conversation.id, conversation.forkedFromId])).toEqual([[forked.id, id], [id, null]]);
  });

  test.each([
    ['the assistant message that asks for the tools', 0],
    ['the first of its two results', 1],
    ['the second of its two results', 2],
  ])('a cut at %s keeps every call with its result', async (_name, offset) => {
    const { messages, fork, detail, send, llmClient } = await conversationWithTools();
    const asking = messages.findIndex((message) => message.toolCalls?.length);

    const res = await fork(messages[asking + offset]!.id);

    expect(res.statusCode).toBe(200);
    const forkedId = res.json().conversation.id;
    expect(transcript((await detail(forkedId)).messages)).toEqual(transcript(messages.slice(0, asking + 3)));
    // The copy is a history the model accepts: it can be continued.
    await send(forkedId, 'seguí por acá');
    const sent = llmClient.calls.at(-1)!.messages;
    const asked = sent.flatMap((message) => message.toolCalls?.map((call) => call.id) ?? []);
    expect(sent.filter((message) => message.role === 'tool').map((message) => message.toolCallId)).toEqual(asked);
  });

  test('a turn that was cut between a call and its result is left out of the copy', async () => {
    const { messages, fork, detail } = await conversationWithTools();
    const asking = messages.findIndex((message) => message.toolCalls?.length);
    // As a turn interrupted half way would have left it: the second result never written.
    await server.pg.ownerPool.query(`DELETE FROM agent_messages WHERE id = $1`, [messages[asking + 2]!.id]);

    const res = await fork(messages[asking + 1]!.id);

    expect(res.statusCode).toBe(200);
    expect(transcript((await detail(res.json().conversation.id)).messages)).toEqual(transcript(messages.slice(0, asking)));
  });

  test('a pending card stays in the original only', async () => {
    const { id, messages, fork, detail } = await conversationWithTools();
    const card = { id: 'card-1', kind: 'confirm' };
    await server.pg.ownerPool.query(`UPDATE agent_conversations SET card = $2 WHERE id = $1`, [id, JSON.stringify(card)]);

    const res = await fork(messages.at(-1)!.id);

    const forkedId = res.json().conversation.id;
    expect((await detail(forkedId)).card).toBeNull();
    expect((await server.pg.ownerPool.query(`SELECT card FROM agent_conversations WHERE id = $1`, [forkedId])).rows[0].card).toBeNull();
    expect((await server.pg.ownerPool.query(`SELECT card FROM agent_conversations WHERE id = $1`, [id])).rows[0].card).toEqual(card);
  });

  test('the document goes with the copy only if the conversation already had it at that point', async () => {
    const llmClient = createFakeLlmClient([says('Antes del documento.'), says('Con el documento.')]);
    const { createConversation, send, detail, post, base, org, project } = await server.setup(llmClient);
    const id = await createConversation();
    await send(id, 'antes');
    const documentId = (
      await server.pg.ownerPool.query(
        `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
         VALUES ($1, $2, 'PRD-901', 'PRD', 'Avisos', 'docs/prd/PRD-901.md', 'collab', 'draft') RETURNING id`,
        [org.id, project.id],
      )
    ).rows[0].id as string;
    // What confirming a draft card does.
    expect(await createTenantDb(server.pg.appPool).forOrg(org.id).agent.conversations.attachDocument(id, documentId)).not.toBeNull();
    await send(id, 'después');
    const messages = (await detail(id)).messages as Message[];
    const fork = async (from: string, messageId: string) => (await post(`${base()}/${from}/fork`, { messageId })).json().conversation;

    expect(await fork(id, messages[1]!.id)).toMatchObject({ documentId: null, docId: null });
    const whole = await fork(id, messages[3]!.id);
    expect(whole).toMatchObject({ documentId, docId: 'PRD-901' });
    // The same holds when the copy is forked again.
    const copied = (await detail(whole.id)).messages as Message[];
    expect(await fork(whole.id, copied[1]!.id)).toMatchObject({ documentId: null });
    expect(await fork(whole.id, copied[2]!.id)).toMatchObject({ documentId, docId: 'PRD-901' });
  });

  test("someone else's conversation, another project's, the editor panel's or an unknown message are all the same 404", async () => {
    const { id, messages, fork, user, createConversation, base, otherProject, pg } = await conversationWithTools().then((ctx) => ({ ...ctx, pg: server.pg }));
    const colleague = await user({ project: 'admin' });
    const messageId = messages[1]!.id;
    const count = async () => Number((await pg.ownerPool.query(`SELECT count(*) FROM agent_conversations`)).rows[0].count);

    expect((await fork(messageId, id, colleague.cookie)).statusCode).toBe(404);
    const own = await createConversation(colleague.cookie);
    // A message of someone else's conversation, asked from one's own.
    expect((await fork(messageId, own, colleague.cookie)).statusCode).toBe(404);
    expect((await fork(messageId, id, undefined, base(otherProject.slug))).statusCode).toBe(404);
    expect((await fork('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    await pg.ownerPool.query(`UPDATE agent_conversations SET origin = 'panel' WHERE id = $1`, [id]);
    expect((await fork(messageId)).statusCode).toBe(404);
    expect(await count()).toBe(2);
  });

  test('a person can fork only so many times a day', async () => {
    const { id, messages, fork, org, project, editor } = await conversationWithTools();
    // As many forks as a day allows, one of them already older than that.
    await server.pg.ownerPool.query(
      `INSERT INTO agent_conversations (org_id, project_id, owner_id, origin, forked_from_id, created_at)
       SELECT $1, $2, $3, 'construir', $4, now() - CASE WHEN n = 1 THEN interval '25 hours' ELSE interval '1 hour' END FROM generate_series(1, $5::int) AS n`,
      [org.id, project.id, editor.id, id, CONVERSATION_FORKS_PER_DAY],
    );

    expect((await fork(messages[1]!.id)).statusCode).toBe(200);
    expect((await fork(messages[1]!.id)).statusCode).toBe(429);
  });

  test('conversations from before the column take their document only from the confirmation on', async () => {
    const { id, messages, fork, org, project } = await conversationWithTools();
    const documentId = (
      await server.pg.ownerPool.query(
        `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
         VALUES ($1, $2, 'PRD-902', 'PRD', 'Avisos', 'docs/prd/PRD-902.md', 'collab', 'draft') RETURNING id`,
        [org.id, project.id],
      )
    ).rows[0].id as string;
    await server.pg.ownerPool.query(`UPDATE agent_conversations SET document_id = $2 WHERE id = $1`, [id, documentId]);
    const confirmation = messages.findIndex((message) => message.content === 'segundo pedido');
    await server.pg.ownerPool.query(`UPDATE agent_messages SET content = 'Confirmé: se creó el borrador PRD-902 (PRD).' WHERE id = $1`, [messages[confirmation]!.id]);
    const migration = readFileSync(join(MIGRATIONS_FOLDER, '0041_agent_conversation_fork.sql'), 'utf8');

    await server.pg.ownerPool.query(migration.split('--> statement-breakpoint').find((statement) => /^\s*(--.*\n\s*)*UPDATE/.test(statement))!);

    expect((await fork(messages[1]!.id)).json().conversation).toMatchObject({ documentId: null });
    expect((await fork(messages.at(-1)!.id)).json().conversation).toMatchObject({ documentId });
  });

  test('asks for a message, and for someone who can use the agent', async () => {
    const { id, post, base, fork, messages, user } = await conversationWithTools();
    const viewer = await user({ project: 'viewer' });

    expect((await post(`${base()}/${id}/fork`, {})).statusCode).toBe(400);
    expect((await post(`${base()}/${id}/fork`, { messageId: 'x' })).statusCode).toBe(400);
    expect((await fork(messages[0]!.id, id, viewer.cookie)).statusCode).toBe(403);
  });
});

describe('forking is rate limited like sending a message (WO-1051)', () => {
  const server = useConstruirServer({ rpmPerUser: 2 });

  test('answers 429 once the user spends the budget', async () => {
    const { createConversation, send, detail, post, base } = await server.setup(createFakeLlmClient([says('Hola.')]));
    const id = await createConversation();
    await send(id, 'hola');
    const messageId = (await detail(id)).messages[0].id;
    const fork = () => post(`${base()}/${id}/fork`, { messageId });

    expect((await fork()).statusCode).toBe(200);
    const limited = await fork();

    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });
});
