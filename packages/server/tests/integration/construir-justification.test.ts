/** WO-987 — the person, never the model, says what justifies a business case, and can then publish it. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, seedApprovedBusinessCase, sseEvents, useConstruirServer } from '../helpers/construir.js';

const SECTIONS = ['Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado'];

describe('construir justification (WO-987)', () => {
  const server = useConstruirServer();

  async function drafted() {
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
        says('Creado.'),
        calls({
          name: 'edit_draft',
          args: { summary: 'Completa', edits: SECTIONS.map((section) => ({ expectedText: `## ${section}`, occurrence: 0, replacement: `## ${section}\n\nDicho sobre ${section}.` })) },
        }),
        says('Listo.'),
      ]),
    );
    await seedApprovedBusinessCase(server.pg, { orgId: context.org.id, projectId: context.project.id });
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    await context.send(id, 'completalo');
    const url = `${context.base()}/${id}/justification`;
    const options = async (cookie?: string) => context.get(url, cookie);
    const justify = (body: Record<string, unknown>, cookie?: string) => context.post(url, body, cookie);
    const docId = (await options()).json().docId as string;
    return { ...context, id, docId, options, justify };
  }

  async function publish(context: Awaited<ReturnType<typeof drafted>>) {
    const url = `${context.projectUrl()}/documents/${context.docId}`;
    expect((await context.post(`${url}/request-review`)).statusCode).toBe(200);
    const { latestVersion } = (await context.get(url)).json().document;
    const approver = await context.user({ project: 'admin' });
    return context.post(`${url}/publish`, { versionId: latestVersion.id, contentHash: latestVersion.contentHash }, approver.cookie);
  }

  test('offers the feedback publishing accepts, and choosing one makes the BC publishable', async () => {
    const context = await drafted();
    const offered = (await context.options()).json();
    expect(offered).toMatchObject({ justifiedBy: [], canRegister: true });
    expect(offered.candidates).toEqual([{ id: 'FB-901', kind: 'FB', title: 'Se atrasan las órdenes' }]);

    const res = await context.justify({ ids: ['FB-901'] });

    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json()).toEqual({ justifiedBy: ['FB-901'] });
    expect((await context.options()).json().justifiedBy).toEqual(['FB-901']);
    const published = await publish(context);
    expect(published.statusCode, published.payload).toBe(200);
  });

  test('registers what the person writes and justifies with it, under their own name', async () => {
    const context = await drafted();

    const res = await context.justify({ text: 'Tres clientes preguntan cada semana por su orden.' });

    expect(res.statusCode, res.payload).toBe(200);
    const [feedbackId] = res.json().justifiedBy as string[];
    expect(feedbackId).toMatch(/^FB-\d+$/);
    const submitted = await server.pg.ownerPool.query(`SELECT actor_id, target FROM audit_log WHERE action = 'feedback.submitted'`);
    expect(submitted.rows).toEqual([{ actor_id: context.editor.id, target: feedbackId }]);
    const audit = await server.pg.ownerPool.query(`SELECT actor_type, actor_id FROM audit_log WHERE action = 'document.justified'`);
    expect(audit.rows).toEqual([{ actor_type: 'user', actor_id: context.editor.id }]);
    const update = await server.pg.ownerPool.query(`SELECT u.actor_kind, u.user_id, u.agent_id FROM doc_updates u JOIN documents d ON d.id = u.document_id WHERE d.doc_id = $1 ORDER BY u.seq DESC LIMIT 1`, [context.docId]);
    expect(update.rows).toEqual([{ actor_kind: 'user', user_id: context.editor.id, agent_id: null }]);
    expect((await publish(context)).statusCode).toBe(200);
  });

  test('adds to what was there instead of replacing it', async () => {
    const context = await drafted();
    await context.justify({ ids: ['FB-901'] });

    const res = await context.justify({ text: 'Otra cosa que contaron.' });

    expect(res.json().justifiedBy).toHaveLength(2);
    expect(res.json().justifiedBy[0]).toBe('FB-901');
  });

  test('refuses what is not a feedback or an artifact of the project, and an empty or mixed body', async () => {
    const context = await drafted();
    for (const body of [{ ids: ['BC-901'] }, { ids: ['FB-999'] }, { ids: [] }, {}, { text: '   ' }, { ids: ['FB-901'], text: 'x' }]) {
      expect((await context.justify(body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await context.options()).json().justifiedBy).toEqual([]);
  });

  test('is only the owner’s, needs an editable BC, and nothing is offered before there is a document', async () => {
    const context = await drafted();
    const colleague = await context.user({ project: 'admin' });
    expect((await context.options(colleague.cookie)).statusCode).toBe(404);
    expect((await context.justify({ ids: ['FB-901'] }, colleague.cookie)).statusCode).toBe(404);
    const empty = await context.createConversation();
    expect((await context.get(`${context.base()}/${empty}/justification`)).statusCode).toBe(404);

    await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'archived' WHERE doc_id = $1`, [context.docId]);
    expect((await context.justify({ ids: ['FB-901'] })).statusCode).toBe(409);
  });

  test('a MRD drafted in the chat is justified from there too (WO-1194)', async () => {
    const context = await server.setup(createFakeLlmClient([calls({ name: 'propose_draft', args: { documentKind: 'MRD', title: 'Mercado' } }), says('Creado.')]));
    await seedApprovedBusinessCase(server.pg, { orgId: context.org.id, projectId: context.project.id });
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un MRD')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);

    const res = await context.post(`${context.base()}/${id}/justification`, { ids: ['FB-901'] });

    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json()).toEqual({ justifiedBy: ['FB-901'] });
  });
});
