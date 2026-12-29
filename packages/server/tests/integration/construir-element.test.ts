/**
 * Asking for a change of the selected element by chat (SDD-161): the target is checked against the project,
 * the conversation and the screen as it is now (WO-1146), read (WO-1147), changed directly (WO-1148, WO-1149)
 * and said on the stream (WO-1150).
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { designProgressStatus } from '../../src/agent/construir/design-events.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();

const SCREEN =
  '<!doctype html>\n<html>\n<head><title>Alta</title><style>:root{--accent:#05f}\n.cta{color:var(--accent)}\n.otro{color:red}</style></head>\n<body data-cn-id="cuerpo">\n  <main class="caja" data-cn-id="main">\n    <h1 data-cn-id="title">Alta</h1>\n    <a class="cta" data-cn-id="go" href="#fin">Seguir</a>\n  </main>\n  <p class="otro" data-cn-id="lead">Datos del cliente</p>\n</body>\n</html>\n';

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const store = createDesignStore(server.pg.appPool, context.org.id);
  const conversationId = await context.createConversation();
  async function makeDesign(projectId = context.project.id, conversation: string | undefined = conversationId) {
    const design = await repos.designs.create({ projectId, conversationId: conversation, title: 'Alta', kind: 'landing', createdBy: context.editor.id });
    await store.writeFile(design.id, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: context.editor.id, origin: 'agent', summary: 'primera' });
    return design;
  }
  const design = await makeDesign();
  const target = { designId: design.id, path: 'index.html', elementId: 'go' };
  const ask = (message: string, over: object = target) => context.post(`${context.base()}/${conversationId}/messages`, { message, target: over });
  const read = async () => (await repos.designs.readFile(design.id, 'index.html'))!;
  return { ...context, llm, repos, store, conversationId, design, target, ask, read, makeDesign };
}

const sent = (llm: ReturnType<typeof createFakeLlmClient>, call = 0) => llm.calls[call]!.messages.map((message) => message.content).join('\n');

describe('the target of a message (WO-1146)', () => {
  test('travels to the turn as fenced data, with what the element says', async () => {
    const { ask, llm, design } = await setup([says('Ok.')]);

    expect((await ask('más grande')).statusCode).toBe(200);

    expect(sent(llm)).toMatch(/<selected_element_\w+>\n\{"designId":"[0-9a-f-]+","path":"index\.html","elementId":"go","tag":"a","text":"Seguir"\}\n<\/selected_element_\w+>/);
    expect(sent(llm)).toContain(design.id);
  });

  test.each([
    ['an element that is not on the screen', { elementId: 'nobody' }],
    ['a screen that the design does not have', { path: 'otra.html' }],
    ['a design that does not exist', { designId: '00000000-0000-4000-8000-000000000000' }],
  ])('refuses %s without calling the model', async (_name, change) => {
    const { ask, llm, target, detail, conversationId } = await setup([says('No.')]);

    expect((await ask('x', { ...target, ...change })).statusCode).toBe(404);

    expect(llm.calls).toHaveLength(0);
    expect((await detail(conversationId)).messages).toEqual([]);
    expect((await server.pg.ownerPool.query('SELECT coalesce(sum(total_tokens), 0)::int AS spent FROM llm_usage')).rows[0].spent).toBe(0);
  });

  test("refuses a design of the project that is not this conversation's, and one of another project", async () => {
    const { ask, llm, target, makeDesign, otherProject, createConversation, project } = await setup([says('No.')]);
    const foreign = [await makeDesign(project.id, await createConversation()), await makeDesign(otherProject.id, undefined)];

    for (const design of foreign) expect((await ask('x', { ...target, designId: design.id })).statusCode).toBe(404);

    expect(llm.calls).toHaveLength(0);
  });
});

const ELEMENT_TOOLS = ['read_design_element', 'edit_design_element'];
const offered = (llm: ReturnType<typeof createFakeLlmClient>) => llm.calls[0]!.tools!.map((tool) => tool.name).filter((name) => ELEMENT_TOOLS.includes(name));
const RECOLOR = { summary: 'Color de acento', operations: [{ kind: 'set-style', styles: { color: 'var(--accent)' } }] };
/** The edit quotes the read, as a model does from the result it was sent. */
const editAfterReading = (args: object) => (input: { messages: readonly { content: string }[] }) =>
  calls({ name: 'edit_design_element', args: { readId: /"readId":"([^"]+)"/.exec(input.messages.map((message) => message.content).join('\n'))![1], ...args } });
const recolor: FakeLlmScript = [calls({ name: 'read_design_element' }), editAfterReading(RECOLOR), says('Lo puse en el color de acento.')];

describe('the turn of a selected element (WO-1149)', () => {
  test('changes it directly: no card, no job, and the design is written', async () => {
    const { ask, llm, read, repos, project } = await setup(recolor);

    const events = sseEvents((await ask('ponelo en el color de acento')).payload);

    expect(offered(llm)).toEqual(ELEMENT_TOOLS);
    expect(llm.calls[0]!.messages[0]!.content).toContain('edit_design_element');
    expect(toolResults(events).map(({ name, ok }) => [name, ok])).toEqual([['read_design_element', true], ['edit_design_element', true]]);
    expect(events.filter((event) => event.type === 'card')).toEqual([]);
    expect(await repos.jobs.list({ projectId: project.id })).toEqual([]);
    expect((await read()).content).toContain('data-cn-id="go" href="#fin" style="color: var(--accent)"');
    expect(events.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' });
  });

  test('without a selected element there is nothing to edit directly', async () => {
    const { send, conversationId, llm } = await setup([says('Hola.')]);

    await send(conversationId, 'hola');

    expect(offered(llm)).toEqual([]);
    expect(llm.calls[0]!.tools!.map((tool) => tool.name)).toContain('propose_design');
  });
});

describe('what the turn says about the element (WO-1150)', () => {
  const progress = (events: ReturnType<typeof sseEvents>) => events.filter((event) => event.type === 'design_progress');

  test('that it is working on it, what changed, and that it finished, also when the conversation is reopened', async () => {
    const { ask, design, detail, conversationId } = await setup(recolor);

    const events = sseEvents((await ask('ponelo en el color de acento')).payload);

    const working = { type: 'design_progress', designId: design.id, screens: ['index.html'], elementId: 'go' };
    expect(progress(events)).toEqual([{ ...working, status: 'working' }, { ...working, status: 'done' }]);
    // Said as soon as the element is read to be changed, while the model is still deciding how.
    const at = (type: string) => events.findIndex((event) => event.type === type);
    expect(at('design_progress')).toBeGreaterThan(at('tool_result'));
    expect(at('design_progress')).toBeLessThan(events.findLastIndex((event) => event.type === 'tool_call'));
    const edit = {
      designId: design.id,
      revision: 2,
      screens: ['index.html'],
      variables: [],
      literals: [],
      element: { path: 'index.html', elementId: 'go', version: 2, summary: 'Color de acento', changes: ['set-style'] },
    };
    expect(events.filter((event) => event.type === 'design_edit')).toEqual([{ type: 'design_edit', edit }]);
    expect(events.findIndex((event) => event.type === 'design_edit')).toBeLessThan(events.findIndex((event) => event.type === 'done'));
    expect((await detail(conversationId)).designEdits).toEqual([edit]);
  });

  test.each([
    ['it is answered from what the turn already tells', [says('Es un enlace que dice Seguir.')]],
    ['the element is read only to answer', [calls({ name: 'read_design_element', args: { toChange: false } }), says('Usa el color de acento.')]],
  ])('a question about the element says nothing of a change when %s', async (_name, script) => {
    const { ask } = await setup(script);

    const events = sseEvents((await ask('¿qué color usa?')).payload);

    expect(progress(events)).toEqual([]);
    expect(toolResults(events).every((result) => result.ok)).toBe(true);
  });

  test.each([
    ['the model fails', [calls({ name: 'read_design_element' }), [{ type: 'error' as const, message: 'x', code: 'llm_error' }, { type: 'done' as const, finishReason: 'error' as const }]]],
    ['a change is tried without reading first', [calls({ name: 'edit_design_element', args: { readId: 'x', ...RECOLOR } }), says('No pude.')]],
    ['the change is refused', [calls({ name: 'read_design_element' }), editAfterReading({ summary: 'x', operations: [{ kind: 'set-image', src: 'a.svg', alt: '' }] }), says('No pude.')]],
  ])('closes the progress as failed when %s, with nothing written', async (_name, script) => {
    const { ask, read, detail, conversationId } = await setup(script as FakeLlmScript);

    const events = sseEvents((await ask('cambialo')).payload);

    expect(progress(events).map((event) => event.status)).toEqual(['working', 'failed']);
    expect(events.some((event) => event.type === 'design_edit')).toBe(false);
    expect((await read()).version).toBe(1);
    expect((await detail(conversationId)).designEdits).toEqual([]);
  });

  test('a stop before writing is a stop, and a change already made stays made', () => {
    expect(designProgressStatus(undefined, 'aborted')).toBe('stopped');
    expect(designProgressStatus('written', 'aborted')).toBe('done');
    expect(designProgressStatus(undefined, 'token_budget_exceeded')).toBe('failed');
    expect(designProgressStatus(undefined, 'stop')).toBe('done');
  });

  test('a turn without a selected element says nothing of a design', async () => {
    const { send, conversationId } = await setup([says('Hola.')]);

    expect(progress(await send(conversationId, 'hola'))).toEqual([]);
  });
});
