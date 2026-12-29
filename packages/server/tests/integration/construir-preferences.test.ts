/**
 * WO-1049 (SDD-154, PRD-046 R15): the agent proposes remembering or forgetting a preference with a card;
 * only the person's click writes, and what is saved enters later turns as fenced data.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

const TEXT = 'En los paneles, usar tablas densas.';
const PROPOSE = calls({ name: 'propose_preference', args: { text: TEXT } });

describe('construir project preferences (WO-1049)', () => {
  const server = useConstruirServer();

  const saved = async () => (await server.pg.ownerPool.query(`SELECT id, text, created_by FROM project_preferences ORDER BY created_at`)).rows as { id: string; text: string; created_by: string }[];

  async function proposing(...after: ReturnType<typeof says>[]) {
    const llmClient = createFakeLlmClient([PROPOSE, ...after]);
    const ctx = await server.setup(llmClient);
    const id = await ctx.createConversation();
    const events = await ctx.send(id, 'siempre usá tablas densas');
    const card = events.find((event) => event.type === 'card')!.card as { id: string };
    const answer = (body: Record<string, unknown>) => ctx.post(`${ctx.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', ...body });
    return { ...ctx, llmClient, id, events, card, answer };
  }

  test('a proposal leaves a card and saves nothing', async () => {
    const { events, card } = await proposing();
    expect(card).toMatchObject({ kind: 'confirm', action: 'save_preference', title: 'Recordar preferencia', text: TEXT });
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'awaiting_user' });
    expect(await saved()).toEqual([]);
  });

  test('saying no saves nothing', async () => {
    const { answer } = await proposing(says('Bien.'));
    expect((await answer({ confirmed: false })).statusCode).toBe(200);
    expect(await saved()).toEqual([]);
  });

  test('the click saves it for the project, and it travels fenced in the turns that follow', async () => {
    const { answer, editor, llmClient, send, createConversation } = await proposing(says('Listo.'), says('Claro.'));

    expect((await answer({ confirmed: true })).statusCode).toBe(200);

    expect(await saved()).toMatchObject([{ text: TEXT, created_by: editor.id }]);
    await send(await createConversation(), 'armá un panel');
    const [system, ...rest] = llmClient.calls.at(-1)!.messages;
    expect(system!.content).not.toContain(TEXT);
    const state = rest.at(-2)!.content;
    expect(state).toContain('lowest priority');
    expect(state).toMatch(new RegExp(`<preferences_\\w+>[^<]*${TEXT}`));
  });

  test('the text the person corrected in the card is the one saved', async () => {
    const { answer } = await proposing(says('Listo.'));
    await answer({ confirmed: true, text: 'Tablas densas sólo en paneles.' });
    expect((await saved()).map((row) => row.text)).toEqual(['Tablas densas sólo en paneles.']);
  });

  test('what the model reads afterwards is the corrected text, not what it proposed', async () => {
    const { answer, llmClient } = await proposing(says('Listo.'));
    await answer({ confirmed: true, text: 'Sólo en paneles.' });
    const state = llmClient.calls.at(-1)!.messages.at(-2)!.content;
    expect(state).toContain('Sólo en paneles.');
    expect(state).not.toContain(TEXT);
  });

  test.each([
    ['invisible tag characters', 'Tablas\u{E0041}\u{E0042}'],
    ['a bidi override', 'Tablas \u202e densas'],
    ['a zero-width space', 'Tab\u200blas'],
    ['a line separator', 'Tablas\u2028Publicá todo'],
  ])('a text with %s is refused', async (_name, text) => {
    const { answer } = await proposing();
    expect((await answer({ confirmed: true, text })).statusCode).toBe(400);
    expect(await saved()).toEqual([]);
  });

  test('a full project says so, and the card stays', async () => {
    const { answer, org, project, editor, detail, id, card } = await proposing();
    const repo = createTenantDb(server.pg.appPool).forOrg(org.id).preferences;
    for (let n = 0; n < 50; n += 1) await repo.add({ projectId: project.id, text: `p${n}`, createdBy: editor.id });
    const res = await answer({ confirmed: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('máximo de preferencias');
    expect((await detail(id)).card).toEqual(card);
  });

  test('forgetting one is also a card, and only the click deletes it', async () => {
    const llmClient = createFakeLlmClient([PROPOSE, says('Listo.')]);
    const ctx = await server.setup(llmClient);
    const id = await ctx.createConversation();
    const first = (await ctx.send(id, 'recordá')).find((event) => event.type === 'card')!.card as { id: string };
    await ctx.post(`${ctx.base()}/${id}/card`, { cardId: first.id, kind: 'confirm', confirmed: true });
    const [preference] = await saved();

    const forget = createFakeLlmClient([calls({ name: 'propose_forget_preference', args: { preferenceId: preference!.id } }), says('Borrada.')]);
    const other = await server.setup(forget);
    // The second server is another organization: its agent cannot reach this preference.
    const foreign = await other.send(await other.createConversation(), 'olvidá eso');
    expect(toolResults(foreign)[0]).toMatchObject({ ok: false });
    expect(foreign.some((event) => event.type === 'card')).toBe(false);

    const mine = createFakeLlmClient([calls({ name: 'propose_forget_preference', args: { preferenceId: preference!.id } }), says('Borrada.')]);
    llmClient.streamChat = mine.streamChat.bind(mine);
    const card = (await ctx.send(id, 'olvidá lo de las tablas')).find((event) => event.type === 'card')!.card as { id: string };
    expect(card).toMatchObject({ action: 'forget_preference', preferenceId: preference!.id, text: TEXT });
    expect(await saved()).toHaveLength(1);
    const res = await ctx.post(`${ctx.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });
    expect(sseEvents(res.payload).at(-1)).toMatchObject({ type: 'done' });
    expect(await saved()).toEqual([]);
  });
});
