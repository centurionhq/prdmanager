/**
 * F3-20 (SDD-142, R4.8, WO-966): two or three variants of a design, as rows of the board. Nothing is made
 * before the person's click, and choosing one is a click too: the others stay in the history of the chosen.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, toolResults, useConstruirServer, type SseEvent } from '../helpers/construir.js';

const server = useConstruirServer();
const PROPOSAL = {
  title: 'Panel',
  designKind: 'dashboard',
  brief: 'Las órdenes atrasadas.',
  variants: [
    { name: 'lista', brief: 'Como lista.' },
    { name: 'acción', brief: 'Con la acción arriba.' },
    { name: 'urgente', brief: 'Lo urgente primero.' },
  ],
};

type Card = { id: string; action: string; variants: { designId: string; name: string }[]; baseDesignId?: string };
const cardOf = (events: SseEvent[]) => events.find((event) => event.type === 'card')?.card as Card | undefined;

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const store = createDesignStore(server.pg.appPool, context.org.id);
  const author = { createdBy: context.editor.id, origin: 'agent' as const, summary: 's' };
  const onBoard = () => repos.designs.list({ projectId: context.project.id, conversationId });
  const all = () => repos.designs.list({ projectId: context.project.id });
  const jobs = () => repos.jobs.list({ projectId: context.project.id });
  const card = (body: Record<string, unknown>) => context.post(`${context.base()}/${conversationId}/card`, body);
  const answer = (cardId: string, extra: Record<string, unknown> = {}) => card({ cardId, kind: 'confirm', confirmed: true, ...extra });
  const finishJobs = () => server.pg.ownerPool.query(`UPDATE agent_jobs SET status = 'succeeded', finished_at = now()`);
  const write = (designId: string, path: string, text: string) =>
    store.writeFile(designId, { path, content: `<!doctype html><html><head><title>t</title></head><body><h1 data-cn-id="h">${text}</h1></body></html>`, expectedVersion: null }, author);
  const textOf = async (designId: string, path = 'index.html') => />([^<]*)<\/h1>/.exec((await repos.designs.readFile(designId, path))!.content)![1];
  return { ...context, llm, repos, store, author, conversationId, onBoard, all, jobs, card, answer, finishJobs, write, textOf };
}

/** Proposes and confirms, leaving the card that chooses. */
async function variantsOf(context: Awaited<ReturnType<typeof setup>>) {
  const proposed = cardOf(await context.send(context.conversationId, 'mostrame tres variantes'))!;
  const confirmed = await context.answer(proposed.id);
  expect(confirmed.statusCode).toBe(200);
  return { proposed, choose: (await context.detail(context.conversationId)).card as Card };
}

const propose = (args: object = PROPOSAL) => [calls({ name: 'propose_variants', args }), says('Elegí una.'), says('Listo.')];

describe('variants of a design (WO-966)', () => {
  test('makes nothing before the click, then one design and job per variant and a card to choose', async () => {
    const context = await setup(propose());
    const proposed = cardOf(await context.send(context.conversationId, 'mostrame tres variantes'))!;
    expect(proposed).toMatchObject({ action: 'generate_variants', title: 'Panel' });
    expect(await context.all()).toEqual([]);
    expect(await context.jobs()).toEqual([]);

    expect((await context.answer(proposed.id)).statusCode).toBe(200);

    const designs = await context.onBoard();
    expect(designs.map((design) => design.title)).toEqual(['Panel · variante A, lista', 'Panel · variante B, acción', 'Panel · variante C, urgente']);
    expect((await context.jobs()).map((job) => (job.request as { brief: string }).brief).sort()).toEqual(
      ['Con la acción arriba.', 'Como lista.', 'Lo urgente primero.'].map((own) => `Las órdenes atrasadas.\n\n${own}`).sort(),
    );
    expect((await context.detail(context.conversationId)).card).toMatchObject({ action: 'choose_variant', title: 'Panel', variants: designs.map((design, i) => ({ designId: design.id, name: PROPOSAL.variants[i]!.name })) });
  });

  test('one variant or four are not variants', async () => {
    for (const variants of [PROPOSAL.variants.slice(0, 1), [...PROPOSAL.variants, { name: 'd', brief: 'd' }]]) {
      const context = await setup(propose({ ...PROPOSAL, variants }));
      const events = await context.send(context.conversationId, 'variantes');
      expect(cardOf(events)).toBeUndefined();
      expect(toolResults(events)[0]!.ok).toBe(false);
    }
  });

  test('choosing waits for the generation to end, keeping the card', async () => {
    const context = await setup(propose());
    const { choose } = await variantsOf(context);

    const res = await context.answer(choose.id, { variant: choose.variants[0]!.designId });

    expect(res.statusCode).toBe(409);
    expect((await context.detail(context.conversationId)).card).toMatchObject({ id: choose.id });
    expect(await context.onBoard()).toHaveLength(3);
  });

  test('the chosen one stays with the plain title, and the others stay in its history', async () => {
    const context = await setup(propose());
    const { choose } = await variantsOf(context);
    const [a, b, c] = choose.variants.map((variant) => variant.designId) as [string, string, string];
    await context.write(a, 'index.html', 'lista');
    await context.write(b, 'index.html', 'acción');
    await context.write(b, 'extra.html', 'solo de B');
    await context.write(c, 'index.html', 'urgente');
    await context.finishJobs();

    expect((await context.answer(choose.id, { variant: c })).statusCode).toBe(200);

    expect((await context.onBoard()).map((design) => [design.id, design.title])).toEqual([[c, 'Panel']]);
    // Nothing is deleted.
    expect(await context.all()).toHaveLength(3);
    expect((await context.repos.designs.listFiles(c)).map((file) => file.path)).toEqual(['index.html']);
    expect(await context.textOf(c)).toBe('urgente');
    const history = (await context.repos.designs.listRevisions(c)).map((revision) => revision.summary);
    expect(history.slice(0, 3)).toEqual(['Elegiste la variante C, urgente', 'Variante B, acción (no elegida)', 'Variante A, lista (no elegida)']);
  });

  test('variants of a design leave it in place, with the chosen content', async () => {
    let baseId = '';
    const context = await setup([
      calls({ name: 'propose_design', args: { title: 'Panel', designKind: 'dashboard', brief: 'Un panel.' } }),
      says('En cola.'),
      () => calls({ name: 'propose_variants', args: { ...PROPOSAL, title: 'Otro nombre', variants: PROPOSAL.variants.slice(0, 2), designId: baseId } }),
      says('Elegí una.'),
      says('Listo.'),
    ]);
    await context.answer(cardOf(await context.send(context.conversationId, 'un panel'))!.id);
    baseId = (await context.onBoard())[0]!.id;
    await context.write(baseId, 'index.html', 'original');
    await context.finishJobs();

    const { proposed, choose } = await variantsOf(context);
    expect(proposed).toMatchObject({ title: 'Panel' });
    expect(choose.baseDesignId).toBe(baseId);
    const [a, b] = choose.variants.map((variant) => variant.designId) as [string, string];
    // Each variant starts from the design as it is, and its job changes it.
    expect(await context.textOf(a)).toBe('original');
    expect((await context.jobs()).filter((job) => job.designId === a)[0]!.request).toMatchObject({ change: true, baseRevision: 1 });
    await context.finishJobs();

    expect((await context.answer(choose.id, { variant: b })).statusCode).toBe(200);

    expect((await context.onBoard()).map((design) => design.id)).toEqual([baseId]);
    expect((await context.repos.designs.listRevisions(baseId)).map((revision) => revision.summary).slice(0, 2)).toEqual(['Elegiste la variante B, acción', 'Variante A, lista (no elegida)']);
  });

  test('discarding takes the variants off the board and deletes nothing', async () => {
    const context = await setup(propose());
    const { choose } = await variantsOf(context);

    expect((await context.card({ cardId: choose.id, kind: 'confirm', confirmed: false })).statusCode).toBe(200);

    expect(await context.onBoard()).toEqual([]);
    expect(await context.all()).toHaveLength(3);
    // What was still waiting is not generated for nobody.
    expect((await context.jobs()).map((job) => job.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
  });

  test("refuses a design that is not one of the card's, and one that generated nothing", async () => {
    const context = await setup(propose());
    const { choose } = await variantsOf(context);
    await context.finishJobs();
    const other = await context.repos.designs.create({ projectId: context.project.id, title: 'Ajeno', kind: 'landing', createdBy: context.editor.id });

    expect((await context.answer(choose.id, { variant: other.id })).statusCode).toBe(409);
    expect((await context.answer(choose.id)).statusCode).toBe(409);
    expect((await context.answer(choose.id, { variant: choose.variants[0]!.designId })).statusCode).toBe(409);
    expect(await context.onBoard()).toHaveLength(3);
  });

  test('the choice can be asked for again after another message', async () => {
    let ids: string[] = [];
    const context = await setup([
      calls({ name: 'propose_variants', args: PROPOSAL }),
      says('Elegí una.'),
      says('Acá estoy.'),
      () => calls({ name: 'propose_variant_choice', args: { designIds: ids } }),
    ]);
    const { choose } = await variantsOf(context);
    ids = choose.variants.map((variant) => variant.designId);
    await context.send(context.conversationId, 'gracias');
    expect((await context.detail(context.conversationId)).card).toBeNull();

    const again = cardOf(await context.send(context.conversationId, 'quiero elegir'))!;

    expect(again).toMatchObject({ action: 'choose_variant', title: 'Panel', variants: choose.variants });
  });

  test('the daily limit of jobs used up makes nothing and keeps the card', async () => {
    const context = await setup(propose());
    const proposed = cardOf(await context.send(context.conversationId, 'variantes'))!;
    const other = await context.repos.designs.create({ projectId: context.project.id, title: 'Otro', kind: 'landing', createdBy: context.editor.id });
    for (let made = 0; made < 20; made += 1) await context.repos.jobs.createWithinLimit({ designId: other.id, request: {}, requestedBy: context.editor.id }, { since: new Date(0), max: 100 });

    expect((await context.answer(proposed.id)).statusCode).toBe(429);

    expect(await context.onBoard()).toEqual([]);
    expect((await context.detail(context.conversationId)).card).toMatchObject({ id: proposed.id });
  });

  test('a discarded variant no longer belongs to the document (WO-1199)', async () => {
    const context = await setup(propose());
    const { choose } = await variantsOf(context);
    const [a, b] = choose.variants.map((variant) => variant.designId) as [string, string];
    const document = await context.repos.forProject(context.project.id).documents.createDraft({
      kind: 'PRD',
      title: 'Alta',
      createdBy: context.editor.id,
      buildContent: (docId) => ({ sourcePath: `docs/prd/${docId}.md`, renderedMarkdown: '# Alta', contentHash: 'h' }),
    });
    await server.pg.ownerPool.query('UPDATE design_projects SET document_id = $1', [document.document.id]);
    for (const designId of choose.variants.map((variant) => variant.designId)) await context.write(designId, 'index.html', designId);
    await context.finishJobs();

    expect((await context.answer(choose.id, { variant: b })).statusCode).toBe(200);

    expect((await context.repos.designs.list({ projectId: context.project.id, documentId: document.document.id })).map((design) => design.id)).toEqual([b]);
    expect((await context.repos.designs.findById(a))?.documentId).toBeNull();
  });
});

