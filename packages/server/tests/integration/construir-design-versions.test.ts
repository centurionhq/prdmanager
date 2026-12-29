/** WO-963 (PRD-046 R12.2): a version is looked at, or compared with the current one, by asking in the chat. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();
const screenOf = (title: string) => `<!doctype html>\n<html><head></head><body><h1 data-cn-id="titulo">${title}</h1></body></html>\n`;

async function setup(script: FakeLlmScript) {
  const llm = createFakeLlmClient(script);
  const ctx = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(ctx.org.id);
  const conversationId = await ctx.createConversation();
  const { id: designId } = await repos.designs.create({ projectId: ctx.project.id, conversationId, title: 'Panel', kind: 'web_prototype', createdBy: ctx.editor.id });
  const store = createDesignStore(server.pg.appPool, ctx.org.id);
  const by = { createdBy: ctx.editor.id, origin: 'agent' as const, summary: 'secreto del pedido' };
  await store.writeFile(designId, { path: 'index.html', content: screenOf('Uno'), expectedVersion: null }, by);
  await store.writeFile(designId, { path: 'index.html', content: screenOf('Dos'), expectedVersion: 1 }, by);
  return { ...ctx, conversationId, designId, repos };
}

describe('versions from the chat (WO-963)', () => {
  test('lists the versions and asks the canvas to compare one with the current, changing nothing', async () => {
    const { send, conversationId, designId, repos } = await setup([calls({ name: 'show_design_version', args: {} }), calls({ name: 'show_design_version', args: { version: 1, compare: true } }), says('Las puse lado a lado.')]);
    const events = await send(conversationId, 'compará la primera con la actual');
    expect(toolResults(events)).toMatchObject([
      { ok: true, result: { current: 2, versions: [{ version: 1 }, { version: 2 }] } },
      { ok: true, result: { shown: 1, compare: true } },
    ]);
    expect(events.filter((event) => event.type === 'design_version')).toEqual([{ type: 'design_version', designId, path: 'index.html', revision: 1, compare: true }]);
    expect((await repos.designs.findById(designId))!.revision).toBe(2);
  });

  test('refuses a version or a screen the design does not have', async () => {
    const { send, conversationId } = await setup([calls({ name: 'show_design_version', args: { version: 9 } }), calls({ name: 'show_design_version', args: { version: 1, screen: 'no.html' } }), says('No está.')]);
    const events = await send(conversationId, 'mostrame la nueve');
    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'unknown_version' } } }, { ok: false, result: { error: { code: 'unknown_screen' } } }]);
    expect(events.filter((event) => event.type === 'design_version')).toEqual([]);
  });
});
