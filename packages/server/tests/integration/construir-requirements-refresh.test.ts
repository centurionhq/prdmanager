/** WO-988 — the requirements can be read again at any time, so they are never older than the document. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';

describe('construir requirements refresh (WO-988)', () => {
  const server = useConstruirServer();

  async function drafted() {
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
        says('Creado.'),
        calls({ name: 'edit_draft', args: { summary: 'Quita', edits: [{ expectedText: '## Problema', replacement: '## Otra cosa' }] } }),
        says('Listo.'),
      ]),
    );
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const read = async (cookie?: string) => context.get(`${context.base()}/${id}/requirements`, cookie);
    const messages = async () => (await read()).json().requirements.issues.map((issue: { message: string }) => issue.message).join(' ');
    return { ...context, id, read, messages };
  }

  test('reflects the agent’s edit and its undo', async () => {
    const { id, send, post, base, messages } = await drafted();
    expect(await messages()).not.toContain('## Problema');
    const edit = (await send(id, 'editá')).find((event) => event.type === 'document_edit')!.edit as { id: string };
    expect(await messages()).toContain('## Problema');

    expect((await post(`${base()}/${id}/edits/${edit.id}/undo`)).statusCode).toBe(200);

    expect(await messages()).not.toContain('## Problema');
  });

  test('is only the owner’s, and 404 before there is a document', async () => {
    const { read, user, createConversation, get, base } = await drafted();
    const colleague = await user({ project: 'admin' });
    expect((await read(colleague.cookie)).statusCode).toBe(404);
    const empty = await createConversation();
    expect((await get(`${base()}/${empty}/requirements`)).statusCode).toBe(404);
  });
});
