/** WO-954: the layers of a screen are opened from the chat, with an element picked. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();
const SCREEN = '<!doctype html>\n<html><head></head><body><main data-cn-id="main"><h1 data-cn-id="titulo">Alta</h1><button data-cn-id="avisar">Avisar <b>ya</b></button></main></body></html>\n';

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const { id } = await repos.designs.create({ projectId: context.project.id, conversationId, title: 'Uno', kind: 'web_prototype', createdBy: context.editor.id });
  await createDesignStore(server.pg.appPool, context.org.id).writeFile(id, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: context.editor.id, origin: 'agent', summary: 'generado' });
  return { ...context, llm, conversationId, designId: id, repos };
}

describe('layers from the chat (WO-954)', () => {
  test('lists the elements and asks the canvas to show them, with one picked, changing nothing', async () => {
    const { send, conversationId, designId, repos } = await setup([calls({ name: 'show_layers', args: { elementId: 'avisar' } }), says('Abrí las capas y lo dejé seleccionado.')]);

    const events = await send(conversationId, 'no encuentro el botón');

    expect(toolResults(events)).toMatchObject([
      {
        name: 'show_layers',
        ok: true,
        result: { picked: 'avisar', elements: [{ elementId: 'main', depth: 0 }, { elementId: 'titulo', depth: 1, text: 'Alta' }, { elementId: 'avisar', tag: 'button', depth: 1, text: 'Avisar ya' }] },
      },
    ]);
    expect(events.filter((event) => event.type === 'design_layers')).toEqual([{ type: 'design_layers', designId, path: 'index.html', elementId: 'avisar' }]);
    expect((await repos.designs.findById(designId))!.revision).toBe(1);
  });

  test('refuses an element or a screen the design does not have', async () => {
    const { send, conversationId } = await setup([calls({ name: 'show_layers', args: { elementId: 'nadie' } }), calls({ name: 'show_layers', args: { screen: 'no.html' } }), says('No está.')]);

    const events = await send(conversationId, 'no encuentro el botón');

    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'unknown_element' } } }, { ok: false, result: { error: { code: 'unknown_screen' } } }]);
    expect(events.filter((event) => event.type === 'design_layers')).toEqual([]);
  });
});
