/**
 * WO-1073, WO-1084, WO-1087: exporting and importing from the conversation. The model only proposes; the
 * person's click queues, fetches or creates, and what is fetched is looked at before it becomes a design.
 */
import { ATTACHMENT_LIMITS } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import type { RenderService } from '../../src/render/service.js';
import { calls, says, sseEvents, toolResults, useConstruirServer, type SseEvent } from '../helpers/construir.js';
import { fakeEgress } from '../helpers/egress.js';

const server = useConstruirServer();
const noIsolation: RenderService = { available: async () => false, png: async () => Buffer.alloc(0), pdfText: async () => ({ text: '', pages: 0 }) } as unknown as RenderService;
const PAGE = '<!doctype html><html><head><title>Panel de la casa</title></head><body><h1>Planes</h1><script>x()</script></body></html>';
const SITE = { 'https://site.test/panel': { body: PAGE }, 'https://site.test/fuera': { status: 302, location: 'https://otro.test/x' } };

const cardOf = (events: readonly SseEvent[]) => events.filter((event) => event.type === 'card').at(-1)?.card as any;

async function harness(script: FakeLlmScript) {
  const { egress, requests } = fakeEgress(SITE, ['site.test']);
  const ctx = await server.setup(createFakeLlmClient(script), false, { egress, renderer: noIsolation });
  const conversation = await ctx.createConversation();
  const tenant = createTenantDb(server.pg.appPool).forOrg(ctx.org.id);
  const answer = async (card: { id: string }, extra: Record<string, unknown> = { confirmed: true }) => {
    const res = await ctx.post(`${ctx.base()}/${conversation}/card`, { cardId: card.id, kind: 'confirm', ...extra });
    return { status: res.statusCode, events: res.statusCode === 200 ? sseEvents(res.payload) : [], body: res.statusCode === 200 ? null : res.json() };
  };
  const designs = () => tenant.designs.list({ projectId: ctx.project.id, conversationId: conversation });
  async function ownDesign() {
    const design = await tenant.designs.create({ projectId: ctx.project.id, conversationId: conversation, title: 'Panel', kind: 'landing', createdBy: ctx.editor.id });
    await createDesignStore(server.pg.appPool, ctx.org.id).writeFile(design.id, { path: 'index.html', content: PAGE, expectedVersion: null }, { createdBy: ctx.editor.id, origin: 'manual', summary: 'v1' });
    return design;
  }
  return { ctx, conversation, tenant, requests, answer, designs, ownDesign };
}

describe('export from the conversation (WO-1073)', () => {
  test('nothing is queued until the card is confirmed', async () => {
    const h = await harness([calls({ name: 'propose_export', args: { format: 'html' } }), says('Se está generando.')]);
    const design = await h.ownDesign();
    const card = cardOf(await h.ctx.send(h.conversation, 'Exportalo a HTML'));
    expect(card).toMatchObject({ action: 'export_design', designId: design.id, format: 'html', title: 'Panel' });
    expect(await h.tenant.jobs.list({ designId: design.id, kind: 'export' })).toHaveLength(0);

    expect((await h.answer(card)).status).toBe(200);
    expect(await h.tenant.jobs.list({ designId: design.id, kind: 'export' })).toMatchObject([{ status: 'queued', requestedBy: h.ctx.editor.id }]);
  });

  test('a format this machine cannot make is refused in words, without a card', async () => {
    const h = await harness([calls({ name: 'propose_export', args: { format: 'png' } }), says('No puedo.')]);
    await h.ownDesign();
    const events = await h.ctx.send(h.conversation, 'Exportá una imagen');
    expect(cardOf(events)).toBeUndefined();
    expect(toolResults(events)[0]).toMatchObject({ ok: false, result: { error: { code: 'export_unavailable', message: expect.stringContaining('aislada') } } });
  });
});

describe('import from the conversation (WO-1084, WO-1087)', () => {
  const askUrl = (url: string) => calls({ name: 'propose_import', args: { source: 'url', url } });

  test('two clicks: the first fetches and holds, the second creates the design', async () => {
    const h = await harness([askUrl('https://site.test/panel'), says('Mirá la vista previa.'), says('Listo.')]);
    const first = cardOf(await h.ctx.send(h.conversation, 'Importá https://site.test/panel'));
    expect(first).toMatchObject({ action: 'import_design', request: { source: 'url' } });
    expect(h.requests).toHaveLength(0);

    const fetched = cardOf((await h.answer(first)).events);
    expect(fetched).toMatchObject({ action: 'create_imported_design', title: 'Panel de la casa' });
    expect(fetched.files[0].content).not.toContain('<script');
    expect(await h.designs()).toHaveLength(0);
    // The pending card is the server's: it is there after a reload.
    expect((await h.ctx.detail(h.conversation)).card.id).toBe(fetched.id);

    expect((await h.answer(fetched)).status).toBe(200);
    expect(await h.designs()).toMatchObject([{ title: 'Panel de la casa' }]);
  });

  test('declining fetches nothing', async () => {
    const h = await harness([askUrl('https://site.test/panel'), says('Bien.')]);
    const card = cardOf(await h.ctx.send(h.conversation, 'Importá https://site.test/panel'));
    await h.answer(card, { confirmed: false });
    expect(h.requests).toHaveLength(0);
    expect(await h.designs()).toHaveLength(0);
  });

  test('an internal address is refused before any card, and no request is made', async () => {
    const h = await harness([askUrl('https://100.64.0.7/admin'), says('No hice la petición.')]);
    const events = await h.ctx.send(h.conversation, 'Importá https://100.64.0.7/admin');
    expect(cardOf(events)).toBeUndefined();
    expect(toolResults(events)[0]!.result.error.message).toContain('red interna');
    expect(h.requests).toHaveLength(0);
  });

  test('a redirect out of the list imports nothing and offers the card again with the reason', async () => {
    const h = await harness([askUrl('https://site.test/fuera'), says('No se pudo.')]);
    const card = cardOf(await h.ctx.send(h.conversation, 'Importá https://site.test/fuera'));
    const again = cardOf((await h.answer(card)).events);
    expect(again).toMatchObject({ action: 'import_design', failure: expect.stringContaining('no está permitido') });
    expect(again.id).not.toBe(card.id);
    expect(await h.designs()).toHaveLength(0);
  });

  test('a repository answer cannot add a file the card did not name', async () => {
    const ask = calls({ name: 'propose_import', args: { source: 'repository', repository: 'a/b', paths: ['x.css'] } });
    const { egress } = fakeEgress({}, ['api.github.com']);
    const ctx = await server.setup(createFakeLlmClient([ask]), false, { egress });
    const conversation = await ctx.createConversation();
    const card = cardOf(await ctx.send(conversation, 'Traé los estilos de a/b'));
    const res = await ctx.post(`${ctx.base()}/${conversation}/card`, { cardId: card.id, kind: 'confirm', confirmed: true, paths: ['secreto.env'] });
    expect(res.statusCode).toBe(400);
  });

  test('a viewer cannot answer an import card of another person', async () => {
    const h = await harness([askUrl('https://site.test/panel')]);
    const card = cardOf(await h.ctx.send(h.conversation, 'Importá https://site.test/panel'));
    const viewer = await h.ctx.user({ project: 'viewer' });
    const res = await h.ctx.post(`${h.ctx.base()}/${h.conversation}/card`, { cardId: card.id, kind: 'confirm', confirmed: true }, viewer.cookie);
    expect([403, 404]).toContain(res.statusCode);
    expect(h.requests).toHaveLength(0);
  });

  test('a capture becomes a design of reference with one click, without the network (WO-1084)', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const h = await harness([says('Listo.')]);
    const image = await h.tenant.attachments.add(
      { conversationId: h.conversation, uploadedBy: h.ctx.editor.id, name: 'pantalla.png', mediaType: 'image/png', content: png, width: 1, height: 1, extractedText: null, assetStem: 'pantalla', assetExtension: 'png' },
      ATTACHMENT_LIMITS,
    );
    const card = { id: 'capture-card', kind: 'confirm', action: 'import_design', title: 'pantalla.png', request: { source: 'capture', attachmentId: (image as { id: string }).id } } as const;
    await h.tenant.agent.conversations.setCard(h.conversation, card);
    expect((await h.answer(card)).status).toBe(200);
    const [design] = await h.designs();
    expect((await h.tenant.designs.readFile(design!.id, 'index.html'))!.content).toContain('data-cn-reference');
    expect(h.requests).toHaveLength(0);
  });
});
