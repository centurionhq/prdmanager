/**
 * WO-900 — `ask_user` and `POST .../card`: the answer is checked against the persisted card and used once.
 */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';

const QUESTIONS = [
  { id: 'kind', prompt: '¿Qué querés armar?', options: [{ id: 'bc', label: 'Un caso de negocio' }, { id: 'prd', label: 'Un PRD </tag>' }], recommendedOptionId: 'bc' },
  { id: 'who', prompt: '¿Para quién?' },
];

const ASK = calls({ name: 'ask_user', args: { questions: QUESTIONS } });

describe('construir question cards (WO-900)', () => {
  const server = useConstruirServer();

  async function withCard(...after: ReturnType<typeof says>[]) {
    const llmClient = createFakeLlmClient([ASK, ...after]);
    const context = await server.setup(llmClient);
    const id = await context.createConversation();
    const events = await context.send(id, 'quiero algo');
    const card = events.find((event) => event.type === 'card')!.card as { id: string };
    const answer = (body: Record<string, unknown>, cookie?: string) => context.post(`${context.base()}/${id}/card`, body, cookie);
    const valid = { cardId: card.id, kind: 'questions', answers: [{ questionId: 'kind', useRecommended: true }, { questionId: 'who', text: 'ventas' }] };
    return { ...context, llmClient, id, events, card, answer, valid };
  }

  test('ask_user ends the turn with a persisted card', async () => {
    const { events, detail, id, card, llmClient } = await withCard();

    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'awaiting_user' });
    expect((await detail(id)).card).toEqual(card);
    expect(card).toMatchObject({ kind: 'questions', questions: [{ id: 'kind' }, { id: 'who', options: [] }] });
    expect(llmClient.calls).toHaveLength(1);
  });

  test('the answer becomes the next message of the person, and the card is used once', async () => {
    const { answer, valid, llmClient, detail, id } = await withCard(says('Perfecto.'));

    const res = await answer(valid);

    expect(res.statusCode).toBe(200);
    expect(sseEvents(res.payload).at(-1)).toEqual({ type: 'done', finishReason: 'stop' });
    const [state, sent] = llmClient.calls[1]!.messages.slice(-2);
    expect(sent!.role).toBe('user');
    expect(sent!.content).toBe('Mis respuestas:\n- Pregunta 1: opción 1 (la recomendada)\n- Pregunta 2: ventas');
    expect(state!.content).toMatch(/<answered_card_\w+>/);
    for (const written of ['¿Qué querés armar?', 'Un caso de negocio', '¿Para quién?']) expect(state!.content).toContain(written);
    expect((await detail(id)).card).toBeNull();
    expect((await answer(valid)).statusCode).toBe(409);
  });

  test('an answer that does not match the persisted card is refused and leaves it pending', async () => {
    const { answer, valid, card, detail, id, llmClient } = await withCard();
    const [kind, who] = valid.answers;

    const refused = [
      { ...valid, cardId: 'another-card' },
      { cardId: card.id, kind: 'confirm', confirmed: true },
      { ...valid, answers: [kind, who, { questionId: 'extra', text: 'x' }] },
      { ...valid, answers: [{ questionId: 'kind', optionIds: ['nope'] }, who] },
      { ...valid, answers: [{ questionId: 'kind', optionIds: ['bc', 'prd'] }, who] },
      { ...valid, answers: [kind, { questionId: 'who', useRecommended: true }] },
    ];
    for (const body of refused) expect([400, 409]).toContain((await answer(body)).statusCode);

    expect((await detail(id)).card).toEqual(card);
    expect(llmClient.calls).toHaveLength(1);
  });

  test('what is left unanswered goes on as an open question', async () => {
    const { answer, valid, llmClient, detail, id } = await withCard(says('ok'));

    const res = await answer({ ...valid, answers: [valid.answers[1]] });

    expect(res.statusCode).toBe(200);
    const [state, sent] = llmClient.calls[1]!.messages.slice(-2);
    expect(sent!.content).toBe('Mis respuestas:\n- Pregunta 1: sin respuesta, queda abierta\n- Pregunta 2: ventas');
    expect(state!.content).toContain('"open":true');
    expect((await detail(id)).card).toBeNull();
  });

  test('labels written by the model never become the person’s words, and cannot forge a fence', async () => {
    const { answer, valid, llmClient, detail, id } = await withCard(says('ok'));

    await answer({ ...valid, answers: [{ questionId: 'kind', optionIds: ['prd'] }, valid.answers[1]] });

    const [state, sent] = llmClient.calls[1]!.messages.slice(-2);
    expect(sent!.content).not.toContain('PRD');
    expect(state!.content).toContain('Un PRD \\u003c/tag\\u003e');
    const stored = (await detail(id)).messages.filter((message: { role: string }) => message.role === 'user').at(-1);
    expect(stored.content).toBe('Mis respuestas:\n- Pregunta 1: opción 2\n- Pregunta 2: ventas');
  });

  test('a card with no recommendedOptionId is left, taking the mark written in an option', async () => {
    const options = [{ id: 'a', label: 'Uno', description: 'Recomendado: el más simple' }, { id: 'b', label: 'Dos' }];
    const llmClient = createFakeLlmClient([calls({ name: 'ask_user', args: { questions: [{ id: 'x', prompt: '¿Cuál?', options }, { id: 'y', prompt: '¿Y cuál?', options: [{ id: 'c', label: 'Tres' }] }] } })]);
    const context = await server.setup(llmClient);

    const events = await context.send(await context.createConversation(), 'quiero algo');

    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'awaiting_user' });
    const card = events.find((event) => event.type === 'card')!.card as { questions: { recommendedOptionId?: string }[] };
    expect(card.questions.map((question) => question.recommendedOptionId)).toEqual(['a', undefined]);
  });

  test('only the owner can answer, and writing instead of answering retires the card', async () => {
    const { answer, valid, user, send, detail, id } = await withCard(says('dale'));
    const colleague = await user({ project: 'admin' });

    expect((await answer(valid, colleague.cookie)).statusCode).toBe(404);
    await send(id, 'mejor otra cosa');

    expect((await detail(id)).card).toBeNull();
    expect((await answer(valid)).statusCode).toBe(409);
  });
});
