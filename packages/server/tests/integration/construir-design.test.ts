/** WO-940 — `propose_design` leaves a card; only the person's click creates the design and its job. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignLocks } from '../../src/design/locks.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, useConstruirServer, type SseEvent } from '../helpers/construir.js';

const server = useConstruirServer();
const PROPOSAL = { title: 'Tablero de atrasos', designKind: 'dashboard', brief: 'Una pantalla con las órdenes atrasadas.' };

const cardOf = (events: SseEvent[]) => events.find((event) => event.type === 'card')?.card as { id: string; action: string } | undefined;

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const designs = () => repos.designs.list({ projectId: context.project.id });
  const jobs = () => repos.jobs.list({ projectId: context.project.id });
  const answer = (cardId: string, confirmed = true) => context.post(`${context.base()}/${conversationId}/card`, { cardId, kind: 'confirm', confirmed });
  return { ...context, llm, repos, conversationId, designs, jobs, answer };
}

describe('propose_design (WO-940)', () => {
  test('creates nothing until the person confirms, then queues the job of this conversation', async () => {
    const { send, conversationId, designs, jobs, answer, llm } = await setup([calls({ name: 'propose_design', args: PROPOSAL }), says('En cola.')]);

    const card = cardOf(await send(conversationId, 'diseñame un tablero'))!;
    expect(card).toMatchObject({ action: 'generate_design', ...PROPOSAL });
    expect(await designs()).toEqual([]);
    expect(await jobs()).toEqual([]);

    expect((await answer(card.id)).statusCode).toBe(200);

    const [design] = await designs();
    expect(design).toMatchObject({ title: PROPOSAL.title, kind: 'dashboard', conversationId, documentId: null, sectionAnchor: null });
    expect(await jobs()).toMatchObject([{ designId: design!.id, status: 'queued', request: { brief: PROPOSAL.brief } }]);
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('se encoló el diseño');
  });

  test('declining creates nothing', async () => {
    const { send, conversationId, designs, jobs, answer } = await setup([calls({ name: 'propose_design', args: PROPOSAL }), says('Bueno.')]);

    const card = cardOf(await send(conversationId, 'diseñame un tablero'))!;
    await answer(card.id, false);

    expect(await designs()).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  test('changes a design of the conversation instead of making another', async () => {
    const script: FakeLlmScript = [
      calls({ name: 'propose_design', args: PROPOSAL }),
      says('En cola.'),
      (input) => {
        const designId = /"id":"([0-9a-f-]{36})"/.exec(input.messages.at(-2)!.content)![1]!;
        return calls({ name: 'propose_design', args: { ...PROPOSAL, title: 'Otro nombre', brief: 'Título más grande.', designId } });
      },
      says('En cola.'),
    ];
    const { send, conversationId, designs, jobs, answer } = await setup(script);
    await answer(cardOf(await send(conversationId, 'diseñame un tablero'))!.id);

    const change = cardOf(await send(conversationId, 'agrandá el título'))!;
    // The person confirms against the real name of what will change, not one the model made up.
    expect(change).toMatchObject({ title: PROPOSAL.title });
    await answer(change.id);

    expect(await designs()).toHaveLength(1);
    expect((await jobs())[0]).toMatchObject({ request: { brief: 'Título más grande.', change: true, baseRevision: expect.any(Number) } });
  });

  test('the chat is told which elements of its designs a person locked (WO-1173)', async () => {
    const { send, conversationId, repos, project, editor, llm, org } = await setup([says('Ya veo.')]);
    const design = await repos.designs.create({ projectId: project.id, conversationId, title: 'Tablero', kind: 'dashboard', createdBy: editor.id });
    await createDesignStore(server.pg.appPool, org.id).writeFile(design.id, { path: 'index.html', content: '<body><h1 data-cn-id="title">Alta</h1></body>', expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 's' });
    await createDesignLocks(server.pg.appPool, org.id).lock(design.id, { path: 'index.html', elementId: 'title' }, editor.id);

    await send(conversationId, 'cambiá el título');

    expect(llm.calls[0]!.messages.map((message) => message.content).join('\n')).toContain('"locked":[{"screen":"index.html","elementId":"title"}]');
    expect(llm.calls[0]!.tools.map((tool) => tool.name).filter((name) => /lock/i.test(name))).toEqual([]);
  });

  test("refuses a design that is not this conversation's", async () => {
    const { send, conversationId, jobs, repos, project, editor, llm } = await setup([
      (input) => calls({ name: 'propose_design', args: { ...PROPOSAL, designId: /design:(\S+)/.exec(input.messages.at(-1)!.content)![1] } }),
      says('No puedo.'),
    ]);
    const other = await repos.designs.create({ projectId: project.id, title: 'Ajeno', kind: 'landing', createdBy: editor.id });

    await send(conversationId, `design:${other.id}`);

    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('unknown_design');
    expect(await jobs()).toEqual([]);
  });

  test('keeps the card when the daily limit of jobs is used up', async () => {
    const { send, conversationId, designs, answer, repos, project, editor, detail } = await setup([calls({ name: 'propose_design', args: PROPOSAL })]);
    const other = await repos.designs.create({ projectId: project.id, title: 'Otro', kind: 'landing', createdBy: editor.id });
    for (let made = 0; made < 20; made += 1) await repos.jobs.createWithinLimit({ designId: other.id, request: {}, requestedBy: editor.id }, { since: new Date(0), max: 100 });
    const card = cardOf(await send(conversationId, 'diseñame un tablero'))!;

    expect((await answer(card.id)).statusCode).toBe(429);

    expect(await designs()).toHaveLength(1);
    expect((await detail(conversationId)).card).toMatchObject({ id: card.id });
  });
});
