/** WO-906 — undo is an inverse edit: nothing typed by hand is ever lost. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';
import { liveBody, typeByHand } from '../helpers/live-body.js';

const HEADING = '## ';

describe('construir undo (WO-906)', () => {
  const server = useConstruirServer();

  /** A BC the agent has just written into twice: its first heading, and a tag. */
  async function written() {
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
        says('Creado.'),
        calls({ name: 'edit_draft', args: { summary: 'Marca el título', edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Del agente: ' }], fields: { set: { tags: ['alta'] } } } }),
        says('Listo.'),
      ]),
    );
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const documentId = (await context.detail(id)).conversation.documentId as string;
    const [text, fields] = (await context.send(id, 'editá')).filter((event) => event.type === 'document_edit').map((event) => (event.edit as { id: string }).id);
    const body = () => liveBody(server.pg, context.org.id, documentId);
    // The live copy is only seeded from the template when it is first opened, so "before" is read back.
    const original = (await body()).replace('## Del agente: ', HEADING);
    const undo = (editId: string, cookie?: string) => context.post(`${context.base()}/${id}/edits/${editId}/undo`, {}, cookie);
    return { ...context, id, documentId, original, textEdit: text!, fieldEdit: fields!, body, undo };
  }

  test('undoing restores what was there and keeps what the person wrote elsewhere', async () => {
    const { undo, textEdit, fieldEdit, body, original, documentId, org, editor, detail, id } = await written();
    await typeByHand(server.pg, org.id, documentId, (text) => {
      text.insert(0, 'Escrito a mano antes.\n\n');
      text.insert(text.length, '\nEscrito a mano después.\n');
    });

    const res = await undo(textEdit);

    expect(res.statusCode).toBe(200);
    expect(res.json().edit).toMatchObject({ id: textEdit, undone: true });
    expect(await body()).toBe(`Escrito a mano antes.\n\n${original}\nEscrito a mano después.\n`);
    expect((await undo(fieldEdit)).statusCode).toBe(200);
    expect((await detail(id)).edits.map((edit: { undone: boolean }) => edit.undone)).toEqual([true, true]);
    const updates = await server.pg.ownerPool.query(`SELECT actor_kind, user_id FROM doc_updates WHERE document_id = $1 ORDER BY seq DESC LIMIT 1`, [documentId]);
    expect(updates.rows).toEqual([{ actor_kind: 'user', user_id: editor.id }]);
    expect((await undo(textEdit)).statusCode).toBe(409);
  });

  test('if someone changed the agent’s text, the undo is a conflict and touches nothing', async () => {
    const { undo, textEdit, body, documentId, org, detail, id } = await written();
    await typeByHand(server.pg, org.id, documentId, (text) => text.insert(text.toString().indexOf('Del agente') + 4, 'XX'));
    const before = await body();

    const res = await undo(textEdit);

    expect(res.statusCode).toBe(409);
    expect(await body()).toBe(before);
    expect((await detail(id)).edits[0].undone).toBe(false);
  });

  test('only the conversation’s owner undoes, and only while the document is still editable', async () => {
    const { undo, textEdit, user, documentId, body } = await written();
    const colleague = await user({ project: 'admin' });
    const before = await body();

    expect((await undo(textEdit, colleague.cookie)).statusCode).toBe(404);
    expect((await undo(colleague.id)).statusCode).toBe(404);
    await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'archived' WHERE id = $1`, [documentId]);

    expect((await undo(textEdit)).statusCode).toBe(409);
    expect(await body()).toBe(before);
  });
});

describe('construir undo rate limit', () => {
  const server = useConstruirServer({ rpmPerUser: 4 });

  test('undo counts against the same per-user limit as the rest of Construir', async () => {
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
        says('Creado.'),
        calls({ name: 'edit_draft', args: { summary: 'Marca el título', edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Del agente: ' }] } }),
        says('Listo.'),
      ]),
    );
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });
    const edit = (await context.send(id, 'editá')).find((event) => event.type === 'document_edit')!.edit as { id: string };
    const undo = () => context.post(`${context.base()}/${id}/edits/${edit.id}/undo`, {});

    expect((await undo()).statusCode).toBe(200);
    const limited = await undo();

    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });
});
