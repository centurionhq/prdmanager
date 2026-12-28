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
    const sent = llmClient.calls[1]!.messages.at(-1)!;
    expect(sent.role).toBe('user');
    expect(sent.content).toContain('¿Qué querés armar? Un caso de negocio');
    expect(sent.content).toContain('¿Para quién? ventas');
    expect((await detail(id)).card).toBeNull();
    expect((await answer(valid)).statusCode).toBe(409);
  });

  test('an answer that does not match the persisted card is refused and leaves it pending', async () => {
    const { answer, valid, card, detail, id, llmClient } = await withCard();
    const [kind, who] = valid.answers;

    const refused = [
      { ...valid, cardId: 'another-card' },
      { cardId: card.id, kind: 'confirm', confirmed: true },
      { ...valid, answers: [kind] },
      { ...valid, answers: [kind, who, { questionId: 'extra', text: 'x' }] },
      { ...valid, answers: [{ questionId: 'kind', optionIds: ['nope'] }, who] },
      { ...valid, answers: [{ questionId: 'kind', optionIds: ['bc', 'prd'] }, who] },
      { ...valid, answers: [kind, { questionId: 'who', useRecommended: true }] },
    ];
    for (const body of refused) expect([400, 409]).toContain((await answer(body)).statusCode);

    expect((await detail(id)).card).toEqual(card);
    expect(llmClient.calls).toHaveLength(1);
  });

  test('labels written by the model cannot forge a data fence in the person’s message', async () => {
    const { answer, valid, llmClient } = await withCard(says('ok'));

    await answer({ ...valid, answers: [{ questionId: 'kind', optionIds: ['prd'] }, valid.answers[1]] });

    expect(llmClient.calls[1]!.messages.at(-1)!.content).toContain('Un PRD \\u003c/tag\\u003e');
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
