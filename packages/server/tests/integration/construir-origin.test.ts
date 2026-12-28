/**
 * WO-899/WO-905 — Construir and the editor panel keep separate conversations: the panel's writes only go
 * through an accepted proposal, so none of its conversations may reach `edit_draft`, and vice versa.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

describe('construir conversation origin (WO-899/WO-905)', () => {
  const server = useConstruirServer();

  async function withDocument(kind: 'PRD' | 'ADR', ...script: ReturnType<typeof says>[]) {
    const context = await server.setup(createFakeLlmClient(script));
    const created = await context.post(`${context.projectUrl()}/documents`, { kind, title: 'Un documento' });
    expect(created.statusCode).toBeLessThan(300);
    const docId = created.json().document.docId as string;
    const tenantDb = createTenantDb(server.pg.appPool).forOrg(context.org.id);
    const documentId = (await tenantDb.forProject(context.project.id).documents.findByDocId(docId))!.document.id;
    return { ...context, docId, documentId, conversations: tenantDb.agent.conversations };
  }

  test('a conversation of the editor panel does not exist for Construir', async () => {
    const { get, post, base, docId, projectUrl, conversations, documentId, editor } = await withDocument('PRD', says('Hola.'));
    sseEvents((await post(`${projectUrl()}/documents/${docId}/agent/messages`, { message: 'hola' })).payload);
    const panel = (await conversations.findForDocumentAndOwner(documentId, editor.id))!;
    const url = `${base()}/${panel.id}`;

    expect((await get(base())).json().conversations).toEqual([]);
    expect((await get(url)).statusCode).toBe(404);
    expect((await post(`${url}/messages`, { message: 'editá' })).statusCode).toBe(404);
    expect((await post(`${url}/card`, { cardId: 'x', kind: 'confirm', confirmed: true })).statusCode).toBe(404);
    expect((await post(`${url}/edits/${panel.id}/undo`)).statusCode).toBe(404);
  });

  test('the panel never picks up a Construir conversation about the same document', async () => {
    const { get, post, projectUrl, docId, createConversation, conversations, documentId } = await withDocument('PRD', says('Hola.'));
    const construir = await createConversation();
    await conversations.attachDocument(construir, documentId);
    const panelUrl = `${projectUrl()}/documents/${docId}/agent`;

    expect((await get(`${panelUrl}/conversation`)).json().conversationId).toBeNull();
    sseEvents((await post(`${panelUrl}/messages`, { message: 'hola' })).payload);

    const panel = (await get(`${panelUrl}/conversation`)).json();
    expect(panel.conversationId).not.toBe(construir);
    expect(panel.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant']);
  });

  test('edit_draft writes only a BC or a PRD', async () => {
    const { send, createConversation, conversations, documentId, detail } = await withDocument(
      'ADR',
      calls({ name: 'edit_draft', args: { summary: 'x', fields: { set: { tags: ['a'] } } } }),
      says('No se puede.'),
    );
    const id = await createConversation();
    await conversations.attachDocument(id, documentId);

    const [result] = toolResults(await send(id, 'editá'));

    expect(result).toMatchObject({ ok: false, result: { error: { code: 'unsupported_kind' } } });
    expect((await detail(id)).edits).toEqual([]);
  });
});
