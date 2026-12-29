/** WO-1164 — a shared style of the design on the canvas is changed by talking, without a card. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();
const TOKEN_TOOLS = ['list_design_tokens', 'set_design_tokens'];
const ROSE = { changes: [{ name: '--accent', value: '#ff0066' }] };
const SCREEN = '<!doctype html>\n<html><head><style>:root{--accent:#0055ff}</style></head><body><p style="color:#0055ff">x</p></body></html>\n';

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const store = createDesignStore(server.pg.appPool, context.org.id);
  async function design(title: string, inConversation = conversationId) {
    const { id } = await repos.designs.create({ projectId: context.project.id, conversationId: inConversation, title, kind: 'web_prototype', createdBy: context.editor.id });
    for (const path of ['index.html', 'login.html']) await store.writeFile(id, { path, content: SCREEN, expectedVersion: null }, { createdBy: context.editor.id, origin: 'agent', summary: 'generado' });
    return id;
  }
  const accentOf = async (id: string) => /--accent:(#\w+)/.exec((await repos.designs.readFile(id, 'login.html'))!.content)![1];
  const offered = (call = 0) => llm.calls[call]!.tools!.map((tool) => tool.name).filter((name) => TOKEN_TOOLS.includes(name));
  const turnContext = () => llm.calls[0]!.messages.at(-2)!.content;
  return { ...context, llm, repos, conversationId, design, accentOf, offered, turnContext };
}

const change: FakeLlmScript = [calls({ name: 'set_design_tokens', args: ROSE }), says('Cambié el acento en 2 pantallas; hay 2 lugares escritos a mano.')];

describe('shared styles from the chat (WO-1164)', () => {
  test('applies to the active design at once, without a card, and tells what stayed', async () => {
    const { send, detail, conversationId, design, accentOf, offered, llm } = await setup(change);
    const active = await design('Uno');
    const other = await design('Otro');

    const events = await send(conversationId, 'poné el acento rosa', { target: { designId: active } });

    expect(offered()).toEqual(TOKEN_TOOLS);
    expect(events.filter((event) => event.type === 'card')).toEqual([]);
    expect(await accentOf(active)).toBe('#ff0066');
    expect(await accentOf(other)).toBe('#0055ff');
    expect(toolResults(events)).toMatchObject([{ name: 'set_design_tokens', ok: true, result: { screensChanged: 2, literalsNotChanged: [{ value: '#0055ff', count: 2 }] } }]);
    expect(events.filter((event) => event.type === 'design_progress').map((event) => event.status)).toEqual(['working', 'done']);
    expect(events.find((event) => event.type === 'design_edit')).toMatchObject({ edit: { designId: active, revision: 3, screens: ['index.html', 'login.html'] } });
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(llm.calls[0]!.messages[0]!.content).toContain('set_design_tokens');
    // Reopening the conversation brings the change back, so it can still be undone (WO-1165).
    expect((await detail(conversationId)).designEdits).toEqual([(events.find((event) => event.type === 'design_edit') as unknown as { edit: unknown }).edit]);
  });

  test('the only design of the conversation needs no target', async () => {
    const { send, conversationId, design, accentOf } = await setup(change);
    const only = await design('Uno');

    await send(conversationId, 'poné el acento rosa');

    expect(await accentOf(only)).toBe('#ff0066');
  });

  test('with several designs and none active it asks, and writes nothing', async () => {
    const { send, conversationId, design, accentOf, offered, turnContext } = await setup([calls({ name: 'set_design_tokens', args: ROSE }), says('¿En cuál diseño?')]);
    const ids = [await design('Uno'), await design('Otro')];

    const events = await send(conversationId, 'poné el acento rosa');

    expect(offered()).toEqual([]);
    expect(turnContext()).toContain('select the design on the canvas');
    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'unknown_tool' } } }]);
    for (const id of ids) expect(await accentOf(id)).toBe('#0055ff');
  });

  test('without a design the tools are not offered', async () => {
    const { send, conversationId, offered, turnContext } = await setup([says('Hola.')]);

    await send(conversationId, 'hola');

    expect(offered()).toEqual([]);
    expect(turnContext()).not.toContain('canvas');
  });

  test('an element target does not offer to change the whole design', async () => {
    const { send, conversationId, design, offered, repos } = await setup([says('Ok.')]);
    const id = await design('Uno');
    // The store gave the element its id when the screen was written; one that is not there is a 404 (WO-1146).
    const elementId = /<p data-cn-id="([^"]+)"/.exec((await repos.designs.readFile(id, 'index.html'))!.content)![1];

    await send(conversationId, 'más grande', { target: { designId: id, path: 'index.html', elementId } });

    expect(offered()).toEqual([]);
  });

  test("a design of another conversation is not found, and nothing reaches the model", async () => {
    const { post, base, conversationId, createConversation, design, llm, detail } = await setup([says('no')]);
    await design('Propio');
    const foreign = await design('Ajeno', await createConversation());

    const res = await post(`${base()}/${conversationId}/messages`, { message: 'poné el acento rosa', target: { designId: foreign } });

    expect(res.statusCode).toBe(404);
    expect(llm.calls).toHaveLength(0);
    expect((await detail(conversationId)).messages).toEqual([]);
  });

  test('half a target is refused', async () => {
    const { post, base, conversationId, design, llm } = await setup([says('no')]);
    const id = await design('Uno');

    const res = await post(`${base()}/${conversationId}/messages`, { message: 'x', target: { designId: id, path: 'index.html' } });

    expect(res.statusCode).toBe(400);
    expect(llm.calls).toHaveLength(0);
  });
});

describe('scale, density and theme from the chat (WO-956)', () => {
  const styled = '<!doctype html>\n<html><head><style>:root{--escala:100%;--densidad:16px;--fondo:#ffffff;--texto:#111111}</style></head><body><p>x</p></body></html>\n';
  const compactDark = { changes: [{ name: '--escala', value: '90%' }, { name: '--densidad', value: '8px' }, { name: '--fondo', value: '#111111' }, { name: '--texto', value: '#eeeeee' }] };

  test('they are variables of the design, changed at once as one revision the person can undo', async () => {
    const { send, conversationId, design, repos, llm, editor, org } = await setup([calls({ name: 'set_design_tokens', args: compactDark }), says('Quedó compacto y oscuro.')]);
    const id = await design('Uno');
    const store = createDesignStore(server.pg.appPool, org.id);
    for (const path of ['index.html', 'login.html']) {
      const { version } = (await repos.designs.readFile(id, path))!;
      await store.writeFile(id, { path, content: styled, expectedVersion: version }, { createdBy: editor.id, origin: 'agent', summary: 'con variables' });
    }

    const events = await send(conversationId, 'ponelo más compacto, con la letra más chica y en tema oscuro');

    expect(events.filter((event) => event.type === 'card')).toEqual([]);
    expect(toolResults(events)).toMatchObject([{ ok: true, result: { screensChanged: 2 } }]);
    expect((await repos.designs.readFile(id, 'login.html'))!.content).toContain('--escala:90%;--densidad:8px;--fondo:#111111;--texto:#eeeeee');
    expect(events.filter((event) => event.type === 'design_edit')).toHaveLength(1);
    const rules = llm.calls[0]!.messages[0]!.content;
    expect(rules).toMatch(/text scale, density and light or dark theme/i);
    expect(rules).toMatch(/declares no variable.*propose_design/i);
  });
});
