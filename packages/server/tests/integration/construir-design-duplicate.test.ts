/**
 * WO-963 — duplicating a design from the chat: a card with the name, and a copy with no document and no
 * history, that can be taken off the board again.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();
const screen = (title: string) => `<!doctype html>\n<html><head><title>x</title></head><body><h1 data-cn-id="title">${title}</h1></body></html>\n`;
const propose: FakeLlmScript = [calls({ name: 'propose_duplicate', args: {} }), says('Lo dupliqué.')];

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const store = createDesignStore(server.pg.appPool, context.org.id);
  const { id: designId } = await repos.designs.create({ projectId: context.project.id, conversationId, title: 'Panel de atrasos', kind: 'dashboard', createdBy: context.editor.id });
  const author = { createdBy: context.editor.id, origin: 'agent' as const, summary: 'generado' };
  await store.writeFile(designId, { path: 'index.html', content: screen('Uno'), expectedVersion: null }, author);
  await store.writeFile(designId, { path: 'detalle.html', content: screen('Detalle'), expectedVersion: null }, author);
  const card = async () => {
    const events = await context.send(conversationId, 'duplicá el panel');
    return { events, card: (events.find((event) => event.type === 'card') as unknown as { card: Record<string, unknown> }).card };
  };
  const answer = async (id: unknown, extra: Record<string, unknown> = {}) => {
    const res = await context.post(`${context.base()}/${conversationId}/card`, { cardId: id, kind: 'confirm', confirmed: true, ...extra });
    return { status: res.statusCode, events: sseEvents(res.payload) };
  };
  const board = () => repos.designs.list({ projectId: context.project.id, conversationId });
  const discard = (copyId: string, cookie?: string) => context.post(`${context.base()}/${conversationId}/designs/${copyId}/discard-copy`, {}, cookie);
  return { ...context, llm, repos, store, conversationId, designId, card, answer, board, discard };
}

describe('duplicating a design from the chat (WO-963)', () => {
  test('leaves a card with the name and creates nothing until it is confirmed', async () => {
    const { card, board, designId } = await setup(propose);

    const { card: left } = await card();

    expect(left).toMatchObject({ kind: 'confirm', action: 'duplicate_design', title: 'Panel de atrasos (copia)', designId, sourceTitle: 'Panel de atrasos', version: 2 });
    expect(await board()).toHaveLength(1);
  });

  test('the copy has the files of that version, the name left in the card, and no document', async () => {
    const { card, answer, board, repos, store, designId, editor } = await setup(propose);
    const { card: left } = await card();
    // Changed after the card: what is copied is the version the card named.
    const { version } = (await repos.designs.readFile(designId, 'index.html'))!;
    await store.writeFile(designId, { path: 'index.html', content: screen('Dos'), expectedVersion: version }, { createdBy: editor.id, origin: 'agent', summary: 'otro' });

    const { events } = await answer(left.id, { name: 'Panel de atrasos, compacto' });

    const [, copy] = await board();
    expect(copy).toMatchObject({ title: 'Panel de atrasos, compacto', kind: 'dashboard', documentId: null, sectionAnchor: null, revision: 1 });
    expect((await repos.designs.readFile(copy!.id, 'index.html'))!.content).toContain('>Uno<');
    expect((await repos.designs.listFiles(copy!.id)).map((file) => file.path)).toEqual(['detalle.html', 'index.html']);
    expect((await repos.designs.listRevisions(copy!.id))[0]).toMatchObject({ summary: 'Copiado de «Panel de atrasos», versión 2', createdBy: editor.id });
    expect(events.find((event) => event.type === 'design_copy')).toMatchObject({ designId: copy!.id, title: 'Panel de atrasos, compacto', sourceTitle: 'Panel de atrasos', version: 2 });
  });

  test('«Deshacer» takes the untouched copy off the board; a changed one and an original stay', async () => {
    const { card, answer, board, discard, repos, store, designId, editor } = await setup([...propose, ...propose]);
    await answer((await card()).card.id);
    const [, first] = await board();
    expect((await discard(first!.id)).statusCode).toBe(200);

    await answer((await card()).card.id);
    const [, second] = await board();
    const { version } = (await repos.designs.readFile(second!.id, 'index.html'))!;
    await store.writeFile(second!.id, { path: 'index.html', content: screen('Cambiada'), expectedVersion: version }, { createdBy: editor.id, origin: 'agent', summary: 'otro' });
    expect((await discard(second!.id)).statusCode).toBe(409);
    expect((await discard(designId)).statusCode).toBe(409);

    expect((await board()).map((design) => design.id)).toEqual([designId, second!.id]);
  });

  test('someone else cannot take the copy off', async () => {
    const { card, answer, board, discard, user } = await setup(propose);
    await answer((await card()).card.id);
    const [, copy] = await board();
    const other = await user({ project: 'editor' });

    expect((await discard(copy!.id, other.cookie)).statusCode).toBe(404);
    expect(await board()).toHaveLength(2);
  });

  test('a design that is not of this conversation cannot be proposed', async () => {
    const { send, conversationId } = await setup([calls({ name: 'propose_duplicate', args: { designId: '00000000-0000-4000-8000-000000000000' } }), says('No está.')]);

    const events = await send(conversationId, 'duplicá ese');

    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'unknown_design' } } }]);
    expect(events.filter((event) => event.type === 'card')).toEqual([]);
  });
});
