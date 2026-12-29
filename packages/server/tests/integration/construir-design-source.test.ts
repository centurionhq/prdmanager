/**
 * WO-955 — the source of a screen is read and changed by asking in the chat, with the store refusing what a
 * design may not hold. There is no code panel.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();
const SOURCE_TOOLS = ['read_design_file', 'edit_design_source'];
const SCREEN =
  '<!doctype html>\n<html><head><title>x</title></head><body>\n<h1 data-cn-id="title">Órdenes</h1>\n<button data-cn-id="go" class="cta">Avisar</button>\n</body></html>\n';

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const store = createDesignStore(server.pg.appPool, context.org.id);
  const { id: designId } = await repos.designs.create({ projectId: context.project.id, conversationId, title: 'Panel', kind: 'web_prototype', createdBy: context.editor.id });
  await store.writeFile(designId, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: context.editor.id, origin: 'agent', summary: 'generado' });
  const read = async () => (await repos.designs.readFile(designId, 'index.html'))!;
  const offered = () => llm.calls[0]!.tools!.map((tool) => tool.name).filter((name) => SOURCE_TOOLS.includes(name));
  return { ...context, llm, repos, conversationId, designId, read, offered };
}

const edit = (changes: { expectedText: string; replacement: string }[], version = 1) => calls({ name: 'edit_design_source', args: { path: 'index.html', version, summary: 'cambié el botón', changes } });

describe('the source of a screen from the chat (WO-955)', () => {
  test('several changes make one revision the person can undo, said on the stream and kept on reopening', async () => {
    const { send, detail, conversationId, designId, read, offered } = await setup([
      calls({ name: 'read_design_file', args: { path: 'index.html' } }),
      edit([
        { expectedText: 'class="cta"', replacement: 'class="cta" aria-label="Avisar al responsable"' },
        { expectedText: '>Avisar</button>', replacement: '>Avisar al responsable</button>' },
      ]),
      says('Listo.'),
    ]);

    const events = await send(conversationId, 'cambiá el HTML del botón');

    expect(offered()).toEqual(SOURCE_TOOLS);
    expect((await read()).content).toContain('aria-label="Avisar al responsable">Avisar al responsable</button>');
    const event = events.find((candidate) => candidate.type === 'design_edit') as unknown as { edit: unknown };
    expect(event).toMatchObject({ edit: { designId, revision: 2, screens: ['index.html'], source: { path: 'index.html', summary: 'cambié el botón' } } });
    expect((await detail(conversationId)).designEdits).toEqual([event.edit]);
  });

  test.each([
    ['a handler', '<button onclick="send()" '],
    ['a script', '<script>alert(1)</script><button '],
    ['an address outside the design', '<img src="https://evil.example/x.png" alt=""><button '],
    ['an address written with a CSS escape', '<div style="background:u\\72l(https://evil.example/x)"></div><button '],
  ])('%s is refused with the reason and nothing changes', async (_name, replacement) => {
    const { send, conversationId, read } = await setup([calls({ name: 'read_design_file', args: { path: 'index.html' } }), edit([{ expectedText: '<button ', replacement }]), says('No se guardó.')]);
    const before = (await read()).content;

    const events = await send(conversationId, 'agregale eso');

    expect(toolResults(events).at(-1)).toMatchObject({ name: 'edit_design_source', ok: false, result: { error: { code: 'edit_rejected' } } });
    expect((await read()).content).toBe(before);
    expect(events.filter((event) => event.type === 'design_edit')).toEqual([]);
  });

  test('a locked element is not changed', async () => {
    const { send, conversationId, designId, read, repos, editor } = await setup([edit([{ expectedText: '>Avisar<', replacement: '>Otro<' }]), says('Está bloqueado.')]);
    await repos.designs.withLockedDesign(designId, (design) => design.addLock({ path: 'index.html', elementId: 'go', lockedBy: editor.id }));

    const events = await send(conversationId, 'cambialo');

    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'element_locked' } } }]);
    expect((await read()).content).toContain('>Avisar<');
  });

  test('a version that is not the current one is not written over', async () => {
    const { send, conversationId, read } = await setup([edit([{ expectedText: '>Avisar<', replacement: '>Otro<' }], 7), says('Cambió.')]);

    const events = await send(conversationId, 'cambialo');

    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'version_conflict' } } }]);
    expect((await read()).version).toBe(1);
  });

  test('with an element selected only that element can be changed', async () => {
    const { send, conversationId, designId, offered } = await setup([says('Ok.')]);

    await send(conversationId, 'más grande', { target: { designId, path: 'index.html', elementId: 'go' } });

    expect(offered()).toEqual([]);
  });
});
