/**
 * WO-905 — `edit_draft`: writes only a draft, attributed to the agent on behalf of the person, versioned and
 * recorded; a text that has since changed is not overwritten.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { calls, says, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';
import { injectDbFault } from '../helpers/db-fault.js';
import { liveBody, typeByHand } from '../helpers/live-body.js';

const PROPOSE = calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } });
const edit = (args: Record<string, unknown>) => calls({ name: 'edit_draft', args: { summary: 'Completa el título', ...args } });

describe('construir edit_draft (WO-905)', () => {
  const server = useConstruirServer();

  /** A conversation with a fresh BC, plus the heading its template starts with. */
  async function withDraft(...script: LlmEvent[][]) {
    const llmClient = createFakeLlmClient([PROPOSE, says('Creado.'), ...script]);
    const context = await server.setup(llmClient);
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const { documentId, docId } = (await context.detail(id)).conversation as { documentId: string; docId: string };
    const body = () => liveBody(server.pg, context.org.id, documentId);
    return { ...context, llmClient, id, documentId, docId, body };
  }

  const HEADING = '## ';

  test('the edit reaches the document, attributed, versioned, recorded and streamed', async () => {
    const { send, id, body, documentId, docId, editor, detail } = await withDraft(edit({ edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Hecho: ' }], fields: { set: { tags: ['alta'] } } }), says('Listo.'));

    const events = await send(id, 'completalo');

    expect(toolResults(events)[0]).toMatchObject({ ok: true });
    expect(await body()).toContain('## Hecho: ');
    const streamed = events.filter((event) => event.type === 'document_edit').map((event) => event.edit as Record<string, unknown>);
    // One call is one edit, whatever it touched.
    expect(streamed).toEqual([
      expect.objectContaining({ docId, before: `${HEADING}\ntags: []`, after: '## Hecho: \ntags: ["alta"]', changedFields: ['tags'], undone: false, summary: 'Completa el título' }),
    ]);
    expect((await detail(id)).edits).toEqual(streamed);
    const updates = await server.pg.ownerPool.query(`SELECT actor_kind, on_behalf_of FROM doc_updates WHERE document_id = $1 ORDER BY seq DESC LIMIT 1`, [documentId]);
    expect(updates.rows).toEqual([{ actor_kind: 'agent', on_behalf_of: editor.id }]);
    const versions = await server.pg.ownerPool.query(`SELECT reason, created_by FROM document_versions WHERE document_id = $1 ORDER BY version_no DESC LIMIT 1`, [documentId]);
    expect(versions.rows).toEqual([{ reason: 'agent_edit', created_by: editor.id }]);
  });

  test('what the person typed in between is not overwritten: the tool returns the text as it reads', async () => {
    const context = await withDraft(edit({ edits: [{ expectedText: 'texto original', replacement: 'del agente' }] }), says('No se pudo.'));
    const { send, id, body, documentId, org } = context;
    await typeByHand(server.pg, org.id, documentId, (text) => text.insert(0, '## Notas\n\ntexto cambiado a mano\n\n'));
    const before = await body();

    const [result] = toolResults(await send(id, 'editá'));

    expect(result).toMatchObject({ ok: false, result: { error: { code: 'text_changed' } } });
    expect(await body()).toBe(before);
    expect((await context.detail(id)).edits).toEqual([]);
  });

  test('a document that is no longer a draft or in review is not written', async () => {
    const context = await withDraft(edit({ edits: [{ expectedText: HEADING, occurrence: 0, replacement: 'x' }] }), says('No se puede.'));
    const { send, id, body, documentId } = context;
    const before = await body();
    await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'archived' WHERE id = $1`, [documentId]);

    const [result] = toolResults(await send(id, 'editá'));

    expect(result).toMatchObject({ ok: false, result: { error: { code: 'document_read_only' } } });
    expect(await body()).toBe(before);
  });

  test('a conversation without a document has nothing to edit', async () => {
    const { createConversation, send } = await server.setup(createFakeLlmClient([edit({ edits: [{ expectedText: 'a', replacement: 'b' }] }), says('ok')]));

    expect(toolResults(await send(await createConversation(), 'editá'))[0]!.result.error.code).toBe('no_document');
  });

  test('the records of one call are saved together or not at all, and the applied write is reported as done', async () => {
    const context = await withDraft(edit({ edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Hecho: ' }], fields: { set: { tags: ['alta'] } } }), says('Listo.'));
    const remove = await injectDbFault(server.pg.ownerPool, { on: 'BEFORE INSERT ON agent_document_edits', when: 'NEW.fields IS NOT NULL' });

    const [result] = toolResults(await context.send(context.id, 'completalo').finally(remove));

    expect(result).toMatchObject({ ok: true, result: { written: [] } });
    expect(await context.body()).toContain('## Hecho: ');
    expect((await context.detail(context.id)).edits).toEqual([]);
  });

  test('a version that cannot be captured does not turn a write or its undo into a failure', async () => {
    const context = await withDraft(edit({ edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Hecho: ' }] }), says('Listo.'));
    const remove = await injectDbFault(server.pg.ownerPool, { on: 'BEFORE INSERT ON document_versions', when: "NEW.reason = 'agent_edit'" });
    try {
      const events = await context.send(context.id, 'completalo');
      expect(toolResults(events)[0]).toMatchObject({ ok: true });
      const [written] = (await context.detail(context.id)).edits as { id: string }[];

      expect((await context.post(`${context.base()}/${context.id}/edits/${written!.id}/undo`)).statusCode).toBe(200);
    } finally {
      await remove();
    }
  });

  const cutCall: LlmEvent[] = [{ type: 'tool_call', toolCall: { id: 'cut_1', name: 'edit_draft', argumentsJson: '{"summary":"Consolido","edits":[{"expectedText":"La Planta' } }, { type: 'done', finishReason: 'length' }];

  test('a call cut by the output limit is asked for again in smaller edits, and the turn goes on', async () => {
    const context = await withDraft(cutCall, edit({ edits: [{ expectedText: HEADING, occurrence: 0, replacement: '## Hecho: ' }] }), says('Listo.'));

    const events = await context.send(context.id, 'consolidá');

    expect(toolResults(events).map((result) => [result.ok, result.result.error])).toEqual([[false, 'output_cut'], [true, undefined]]);
    expect(await context.body()).toContain('## Hecho: ');
    const [first, retry] = context.llmClient.calls.slice(2);
    expect(first!.maxTokens).toBeGreaterThan(100_000);
    expect(retry!.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('edit_draft') });
    expect(events.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' });
  });

  test('a cut call saved by an earlier version does not reach the provider as broken JSON', async () => {
    const context = await withDraft(says('Sigo.'));
    await createTenantDb(server.pg.appPool).forOrg(context.org.id).agent.messages.appendMany([
      { conversationId: context.id, role: 'assistant', content: '', toolCalls: [{ id: 'old_1', name: 'edit_draft', argumentsJson: '{"summary":"x' }] },
      { conversationId: context.id, role: 'tool', content: '{}', toolCallId: 'old_1', toolName: 'edit_draft', toolOk: false },
    ]);

    await context.send(context.id, 'seguí');

    const replayed = context.llmClient.calls.at(-1)!.messages.flatMap((message) => message.toolCalls ?? []).find((call) => call.id === 'old_1');
    expect(replayed!.argumentsJson).toBe('{}');
  });

  test('a whole section is rewritten without quoting it', async () => {
    const context = await withDraft(edit({ edits: [{ section: '## Problema', replacement: '## Problema\n\nUna sola redacción.' }] }), says('Listo.'));

    expect(toolResults(await context.send(context.id, 'consolidá'))[0]).toMatchObject({ ok: true });
    expect(await context.body()).toContain('## Problema\n\nUna sola redacción.');
  });
});
