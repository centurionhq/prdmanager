/**
 * WO-899 — Construir's conversations without a document: list, create, read and stream, with permissions,
 * privacy per owner and per project.
 */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { says, useConstruirServer } from '../helpers/construir.js';

describe('construir conversations (WO-899)', () => {
  const server = useConstruirServer();

  test('a conversation starts with no document, streams a turn and is restored', async () => {
    const llmClient = createFakeLlmClient([says('Contame qué querés construir.'), says('Seguimos.')]);
    const { createConversation, send, detail, get, base } = await server.setup(llmClient);
    const id = await createConversation();

    const events = await send(id, 'quiero un caso de negocio', { preferredKind: 'BC' });
    await send(id, 'dale');

    expect(events.map((event) => event.type)).toEqual(['message_start', 'token', 'done']);
    expect(llmClient.calls[1]!.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user', 'user']);
    expect(llmClient.calls[0]!.messages.some((message) => message.content.includes('BC'))).toBe(true);
    const restored = await detail(id);
    expect(restored.conversation).toMatchObject({ id, documentId: null, docId: null, title: 'quiero un caso de negocio' });
    expect(restored.messages.map((message: { role: string; content: string }) => [message.role, message.content])).toEqual([
      ['user', 'quiero un caso de negocio'],
      ['assistant', 'Contame qué querés construir.'],
      ['user', 'dale'],
      ['assistant', 'Seguimos.'],
    ]);
    expect(restored).toMatchObject({ plan: null, card: null });
    expect((await get(base())).json().conversations).toEqual([expect.objectContaining({ id })]);
  });

  test('a conversation is visible only to its owner and only under its own project', async () => {
    const { createConversation, user, get, post, base, otherProject } = await server.setup(createFakeLlmClient([]));
    const id = await createConversation();
    const colleague = await user({ project: 'admin' });

    expect((await get(`${base()}/${id}`, colleague.cookie)).statusCode).toBe(404);
    expect((await post(`${base()}/${id}/messages`, { message: 'hola' }, colleague.cookie)).statusCode).toBe(404);
    expect((await get(base(), colleague.cookie)).json().conversations).toEqual([]);
    expect((await get(`${base(otherProject.slug)}/${id}`)).statusCode).toBe(404);
    expect((await post(`${base(otherProject.slug)}/${id}/messages`, { message: 'hola' })).statusCode).toBe(404);
    expect((await get(base(otherProject.slug))).json().conversations).toEqual([]);
    expect((await get(`${base()}/not-a-uuid`)).statusCode).toBe(404);
  });

  test('someone who cannot edit documents or use the agent can neither read nor create', async () => {
    const { user, get, post, base, org } = await server.setup(createFakeLlmClient([]));
    for (const role of ['viewer', 'developer'] as const) {
      const outsider = await user({ project: role });
      expect((await get(base(), outsider.cookie)).statusCode).toBe(403);
      expect((await post(base(), {}, outsider.cookie)).statusCode).toBe(403);
    }
    const { rows } = await server.pg.ownerPool.query(`SELECT count(*)::int AS count FROM agent_conversations WHERE org_id = $1`, [org.id]);
    expect(rows).toEqual([{ count: 0 }]);
  });
});
