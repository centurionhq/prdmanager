/** WO-916 — Construir's baseline metrics, derived from the tables. */
import { construirMetricsSchema } from '@prdm/contracts';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';

describe('construir metrics (WO-916)', () => {
  const server = useConstruirServer();

  const script = () =>
    createFakeLlmClient([
      calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }),
      says('Creado.'),
      calls({ name: 'edit_draft', args: { summary: 'Marca el título', edits: [{ expectedText: '## ', occurrence: 0, replacement: '## Del agente: ' }], fields: { set: { tags: ['alta'] } } } }),
      says('Listo.'),
    ]);

  const url = (context: { projectUrl: (slug?: string) => string }, slug?: string) => `${context.projectUrl(slug)}/construir/metrics`;

  test('an empty project measures nothing', async () => {
    const context = await server.setup(createFakeLlmClient([]));

    const res = await context.get(url(context));

    expect(res.statusCode).toBe(200);
    expect(construirMetricsSchema.parse(res.json())).toEqual({
      conversations: 0,
      draftsCreated: 0,
      draftsPublished: 0,
      changes: 0,
      changesUndone: 0,
      totalTokens: 0,
      medianSecondsToPublish: null,
      documents: [],
    });
  });

  test('counts conversations, drafts, undone changes, tokens and time to publish of this project only', async () => {
    const context = await server.setup(script());
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const documentId = (await context.detail(id)).conversation.documentId as string;
    const edits = (await context.send(id, 'editá')).filter((event) => event.type === 'document_edit');
    await context.post(`${context.base()}/${id}/edits/${(edits[0]!.edit as { id: string }).id}/undo`);
    const idle = await context.createConversation();
    const sql = (text: string, values: unknown[]) => server.pg.ownerPool.query(text, values);
    // Fixed numbers: the fake model reports no usage.
    await sql(`UPDATE agent_messages SET total_tokens = NULL`, []);
    for (const [conversationId, tokens] of [[id, 700], [idle, 30]] as const) {
      await sql(`UPDATE agent_messages SET total_tokens = $2 WHERE conversation_id = $1 AND seq = 1`, [conversationId, tokens]);
    }
    await sql(
      `INSERT INTO agent_messages (org_id, conversation_id, role, content, seq, total_tokens) VALUES ($1, $2, 'user', 'hola', 1, 30)`,
      [context.org.id, idle],
    );
    await sql(`UPDATE agent_conversations SET created_at = now() - interval '3 hours' WHERE id = $1`, [id]);
    for (const [versionNo, ago] of [[91, '1 hour'], [92, '1 minute']] as const) {
      await sql(
        `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, content_hash, created_at)
         SELECT $1, $2, $3, 'published', '', 'h', created_at + (interval '3 hours' - $4::interval) FROM agent_conversations WHERE id = $5`,
        [context.org.id, documentId, versionNo, ago, id],
      );
    }

    const metrics = construirMetricsSchema.parse((await context.get(url(context))).json());

    expect(metrics).toMatchObject({ conversations: 2, draftsCreated: 1, draftsPublished: 1, changes: edits.length, changesUndone: 1, totalTokens: 730, medianSecondsToPublish: 7200 });
    expect(metrics.documents).toEqual([{ docId: expect.stringMatching(/^BC-/), kind: 'BC', totalTokens: 700, changes: edits.length, changesUndone: 1, secondsToPublish: 7200 }]);
    expect((await context.get(url(context, context.otherProject.slug))).json()).toMatchObject({ conversations: 0, documents: [], totalTokens: 0 });
  });

  test('needs the same permissions as Construir', async () => {
    const context = await server.setup(createFakeLlmClient([]));
    const viewer = await context.user({ project: 'viewer' });

    expect((await context.get(url(context), viewer.cookie)).statusCode).toBe(403);
  });
});
