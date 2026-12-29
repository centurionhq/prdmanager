/** WO-906 — undo is an inverse edit: nothing typed by hand is ever lost. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';
import { injectDbFault } from '../helpers/db-fault.js';
import { liveBody, typeByHand } from '../helpers/live-body.js';

const HEADING = '## ';

describe('construir undo (WO-906)', () => {
  const server = useConstruirServer();

  /** A BC the agent has just written into in two calls: its first heading, and a tag. */
  async function written() {
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
        says('Creado.'),
        calls(
          { name: 'edit_draft', args: { summary: 'Marca el título', edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Del agente: ' }] } },
          { name: 'edit_draft', args: { summary: 'Etiqueta', fields: { set: { tags: ['alta'] } } } },
        ),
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

  test('what the person types right after the agent’s text does not block the undo', async () => {
    const { undo, textEdit, body, original, documentId, org } = await written();
    await typeByHand(server.pg, org.id, documentId, (text) => text.insert(text.toString().indexOf('Del agente: ') + 'Del agente: '.length, 'Mío. '));

    expect((await undo(textEdit)).statusCode).toBe(200);
    expect(await body()).toBe(original.replace(HEADING, `${HEADING}Mío. `));
  });

  const PROSE = '## Notas\n\nPrimera frase. Frase que sobra. Última frase.\n\nOtro párrafo.\n';

  /** A BC with prose the person typed, from which the agent then deletes. */
  async function deleted(...expected: string[]) {
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
        says('Creado.'),
        calls({ name: 'edit_draft', args: { summary: 'Quita', edits: expected.map((expectedText) => ({ expectedText, replacement: '' })) } }),
        says('Listo.'),
      ]),
    );
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const documentId = (await context.detail(id)).conversation.documentId as string;
    await typeByHand(server.pg, context.org.id, documentId, (text) => text.insert(0, PROSE));
    const body = () => liveBody(server.pg, context.org.id, documentId);
    const original = await body();
    const editIds = (await context.send(id, 'sacá eso')).filter((event) => event.type === 'document_edit').map((event) => (event.edit as { id: string }).id);
    const undo = (editId: string) => context.post(`${context.base()}/${id}/edits/${editId}/undo`);
    const type = (mutate: Parameters<typeof typeByHand>[3]) => typeByHand(server.pg, context.org.id, documentId, mutate);
    return { ...context, id, body, original, editIds, undo, type };
  }

  test('a deletion is undone while what surrounded it is still there, whatever changed elsewhere', async () => {
    const { undo, editIds, body, original, type } = await deleted('Frase que sobra. ');
    await type((text) => text.insert(0, 'Al principio.\n\n'));

    expect((await undo(editIds[0]!)).statusCode).toBe(200);
    expect(await body()).toBe(`Al principio.\n\n${original}`);
  });

  test.each([
    ['before', 'Primera frase. ', 'Algo distinto. '],
    ['after', 'Última frase.', 'Otro final.'],
  ])('a deletion is not undone once the text %s it was rewritten', async (_side, was, now) => {
    const { undo, editIds, body, type } = await deleted('Frase que sobra. ');
    await type((text) => {
      const at = text.toString().indexOf(was);
      text.delete(at, was.length);
      text.insert(at, now);
    });
    const before = await body();

    expect((await undo(editIds[0]!)).statusCode).toBe(409);
    expect(await body()).toBe(before);
  });

  test('the changes of one call are one edit, and one undo takes them all back', async () => {
    const { undo, editIds, body, original, detail, id } = await deleted('Primera frase. ', 'Última frase.');

    expect(editIds).toHaveLength(1);
    expect((await detail(id)).edits).toMatchObject([{ id: editIds[0], summary: 'Quita', undone: false }]);
    const res = await undo(editIds[0]!);

    expect(res.json().edit).toMatchObject({ id: editIds[0], undone: true });
    expect(await body()).toBe(original);
    expect((await detail(id)).edits).toMatchObject([{ id: editIds[0], undone: true }]);
    expect((await undo(editIds[0]!)).statusCode).toBe(409);
  });

  test('if one change of a call was rewritten, none of the call is undone', async () => {
    const { undo, editIds, body, type, detail, id } = await deleted('Primera frase. ', 'Última frase.');
    await type((text) => {
      const at = text.toString().indexOf('Otro párrafo');
      const left = text.toString().lastIndexOf('Frase que sobra. ', at) + 'Frase que sobra. '.length;
      text.insert(left, 'Final a mano.');
    });
    const before = await body();

    expect((await undo(editIds[0]!)).statusCode).toBe(409);
    expect(await body()).toBe(before);
    expect((await detail(id)).edits).toMatchObject([{ undone: false }]);
  });

  test('a document that stops being editable while the undo is on its way is not written', async () => {
    const { undo, textEdit, body, detail, id } = await written();
    const before = await body();
    // Archives the document right after the undo is claimed, past the check made on arrival.
    const remove = await injectDbFault(server.pg.ownerPool, {
      on: 'AFTER UPDATE ON agent_document_edits',
      when: 'NEW.undone_at IS NOT NULL',
      body: "UPDATE documents SET workflow_state = 'archived' WHERE id = NEW.document_id; RETURN NEW;",
    });

    const res = await undo(textEdit).finally(remove);

    expect(res.statusCode).toBe(409);
    expect(await body()).toBe(before);
    expect((await detail(id)).edits[0].undone).toBe(false);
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
