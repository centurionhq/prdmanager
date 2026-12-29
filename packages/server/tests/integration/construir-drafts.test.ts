/** WO-902/903 — proposals that only a person's click turns into a document or a feedback. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { calls, says, seedApprovedBusinessCase, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

const propose = (args: Record<string, unknown>) => calls({ name: 'propose_draft', args });
const BC = { documentKind: 'BC', title: 'Menos tiempo de alta' };

describe('construir confirmations (WO-902, WO-903)', () => {
  const server = useConstruirServer();

  async function start(script: LlmEvent[][]) {
    const llmClient = createFakeLlmClient(script);
    const context = await server.setup(llmClient);
    const id = await context.createConversation();
    const events = await context.send(id, 'quiero bajar el tiempo de alta');
    const card = events.find((event) => event.type === 'card')?.card as { id: string; action: string } | undefined;
    const confirm = (confirmed: boolean, cardId = card!.id, cookie?: string) => context.post(`${context.base()}/${id}/card`, { cardId, kind: 'confirm', confirmed }, cookie);
    const documents = async () => (await context.get(`${context.projectUrl()}/documents`)).json().documents as { docId: string; kind: string; title: string }[];
    return { ...context, llmClient, id, events, card, confirm, documents };
  }

  test('proposing creates nothing; confirming creates the draft once and ties it to the conversation', async () => {
    const { events, card, confirm, documents, detail, id, llmClient } = await start([propose(BC), says('Creado.')]);

    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'awaiting_user' });
    expect(card).toMatchObject({ kind: 'confirm', action: 'create_draft', documentKind: 'BC', title: BC.title });
    expect(await documents()).toEqual([]);

    const res = await confirm(true);

    expect(res.statusCode).toBe(200);
    const [document] = await documents();
    expect(document).toMatchObject({ kind: 'BC', title: BC.title });
    expect((await detail(id)).conversation.docId).toBe(document!.docId);
    expect(llmClient.calls[1]!.messages.at(-1)!.content).toContain(document!.docId);
    expect((await confirm(true)).statusCode).toBe(409);
    expect(await documents()).toHaveLength(1);
  });

  test('refusing creates nothing', async () => {
    const { confirm, documents } = await start([propose(BC), says('Entendido.')]);

    expect((await confirm(false)).statusCode).toBe(200);
    expect(await documents()).toEqual([]);
  });

  test('a PRD is refused without an approved BC, both when proposed and when the BC does not exist', async () => {
    const { events, documents } = await start([propose({ documentKind: 'PRD', title: 'X' }), calls({ name: 'propose_draft', args: { documentKind: 'PRD', title: 'X', initiativeId: 'BC-001' } }), says('No hay BC aprobado.')]);

    expect(toolResults(events).map((entry) => [entry.ok, entry.result.error.code])).toEqual([
      [false, 'no_approved_initiative'],
      [false, 'no_approved_initiative'],
    ]);
    expect(events.some((event) => event.type === 'card')).toBe(false);
    expect(await documents()).toEqual([]);
  });

  test('a PRD hangs from an approved BC: the card names it and the draft is born justified by it', async () => {
    const llmClient = createFakeLlmClient([
      calls({ name: 'list_approved_initiatives' }, { name: 'propose_draft', args: { documentKind: 'PRD', title: 'Aviso de atrasos', initiativeId: 'BC-901' } }),
      says('Creado.'),
    ]);
    const context = await server.setup(llmClient);
    await seedApprovedBusinessCase(server.pg, { orgId: context.org.id, projectId: context.project.id });
    const id = await context.createConversation();

    const events = await context.send(id, 'quiero el PRD del aviso');
    const card = events.find((event) => event.type === 'card')!.card as { id: string };
    expect(card).toMatchObject({ action: 'create_draft', documentKind: 'PRD', initiativeId: 'BC-901' });
    const confirmed = sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);

    const { docId } = (await context.detail(id)).conversation as { docId: string };
    expect(docId).toMatch(/^PRD-/);
    const { document } = (await context.get(`${context.projectUrl()}/documents/${docId}`)).json();
    expect(document.latestVersion.renderedMarkdown).toContain('justified_by: ["BC-901"]');
    const requirements = confirmed[0] as unknown as { type: string; requirements: { docId: string; issues: { message: string }[] } };
    expect(requirements).toMatchObject({ type: 'requirements', requirements: { docId } });
    expect(requirements.requirements.issues.map((issue) => issue.message).join(' ')).not.toMatch(/no justification/);
  });

  test('a conversation with a document cannot propose another one', async () => {
    const { confirm, send, id } = await start([propose(BC), says('Creado.'), propose(BC), says('Ya hay uno.')]);
    await confirm(true);

    const events = await send(id, 'otro');

    expect(toolResults(events)[0]!.result.error.code).toBe('document_exists');
  });

  test('evidence search returns only what exists, and feedback is registered only by the click', async () => {
    const args = { title: 'El alta tarda', body: 'El cliente Acme dice que el alta tarda tres días.' };
    const { events, confirm, send, id, get, projectUrl, card } = await start([
      calls({ name: 'search_evidence', args: { query: 'alta' } }, { name: 'list_approved_initiatives' }, { name: 'propose_feedback', args }),
      says('Registrado.'),
      calls({ name: 'search_evidence', args: { query: 'alta' } }),
      says('ok'),
    ]);
    const inbox = async () => (await get(`${projectUrl()}/inbox`)).json().items as { id: string; title: string }[];

    expect(toolResults(events).map((entry) => entry.result)).toEqual([{ total: 0, evidence: [] }, { initiatives: [] }, expect.objectContaining({ proposed: 'FB' })]);
    expect(card).toMatchObject({ action: 'create_feedback', title: args.title });
    expect(await inbox()).toEqual([]);

    expect(sseEvents((await confirm(true)).payload).at(-1)).toMatchObject({ type: 'done' });

    const [item] = await inbox();
    expect(item!.title).toBe(args.title);
    expect(toolResults(await send(id, 'buscá'))[0]!.result.evidence).toEqual([expect.objectContaining({ id: item!.id, title: args.title })]);
  });

  test.each([
    ['propose_draft', { documentKind: 'BC', title: 'x'.repeat(201) }],
    ['propose_feedback', { title: 'x'.repeat(201), body: 'algo' }],
  ])('%s refuses a title longer than a card can hold', async (name, args) => {
    const { createConversation, send, detail } = await server.setup(createFakeLlmClient([calls({ name, args }), says('ok')]));
    const id = await createConversation();

    const [result] = toolResults(await send(id, 'quiero'));

    expect(result).toMatchObject({ ok: false, result: { error: { code: 'invalid_arguments' } } });
    expect((await detail(id)).card).toBeNull();
  });
});
