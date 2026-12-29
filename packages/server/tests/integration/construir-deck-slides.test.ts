/** WO-1044 (SDD-154 F5-23): slides are moved, duplicated, deleted and presented by asking in the chat. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();
const DECK = `<!doctype html>\n<html><head></head><body>\n${['Uno', 'Dos', 'Tres'].map((title, at) => `<section class="slide" id="s${at + 1}"><h2 data-cn-id="h${at + 1}">${title}</h2></section>`).join('\n')}\n</body></html>\n`;

async function setup(script: FakeLlmScript, kind: 'deck' | 'web_prototype' = 'deck') {
  const llm = createFakeLlmClient(script);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const conversationId = await context.createConversation();
  const { id } = await repos.designs.create({ projectId: context.project.id, conversationId, title: 'Propuesta', kind, createdBy: context.editor.id });
  await createDesignStore(server.pg.appPool, context.org.id).writeFile(id, { path: 'index.html', content: DECK, expectedVersion: null }, { createdBy: context.editor.id, origin: 'agent', summary: 'generado' });
  const titles = async () => [...(await repos.designs.readFile(id, 'index.html'))!.content.matchAll(/<h2[^>]*>([^<]*)</g)].map((match) => match[1]);
  return { ...context, llm, conversationId, designId: id, repos, titles };
}

describe('slides from the chat (WO-1044)', () => {
  test('moves a slide by its number as one change that can be undone, and says so', async () => {
    const { send, conversationId, designId, repos, titles } = await setup([calls({ name: 'edit_slides', args: { action: 'move', slide: 3, to: 2 } }), says('Hecho.')]);

    const events = await send(conversationId, 'poné Tres antes que Dos');

    expect(toolResults(events)).toMatchObject([{ name: 'edit_slides', ok: true, result: { revision: 2, slide: { number: 2, title: 'Tres' } } }]);
    expect(events.filter((event) => event.type === 'design_edit')).toMatchObject([{ edit: { designId, revision: 2, screens: ['index.html'], slides: { action: 'move', title: 'Tres', number: 2, lostComments: 0 } } }]);
    expect(await titles()).toEqual(['Uno', 'Tres', 'Dos']);
    expect((await repos.designs.findRevision(designId, 2))!.origin).toBe('agent');
  });

  test('says how many comments a deleted slide leaves as lost, and keeps them', async () => {
    const { send, conversationId, designId, repos, editor, titles } = await setup([calls({ name: 'edit_slides', args: { action: 'delete', slide: 2 } }), says('Borrada.')]);
    await repos.designComments.create({ designId, path: 'index.html', anchor: { type: 'point', x: 0.5, y: 0.5, slideId: 's2' }, snapshot: { slide: 'x', number: 2 }, body: 'Falta la fuente', createdBy: editor.id });

    const events = await send(conversationId, 'borrá la diapositiva 2');

    expect(events.filter((event) => event.type === 'design_edit')).toMatchObject([{ edit: { slides: { action: 'delete', title: 'Dos', number: 2, lostComments: 1 } } }]);
    expect(await titles()).toEqual(['Uno', 'Tres']);
    expect(await repos.designComments.list(designId)).toHaveLength(1);
  });

  test('lists the slides without changing anything, and refuses a number the deck does not have', async () => {
    const { send, conversationId, designId, repos } = await setup([calls({ name: 'edit_slides', args: { action: 'list' } }), calls({ name: 'edit_slides', args: { action: 'delete', slide: 9 } }), says('No está.')]);

    const events = await send(conversationId, 'qué diapositivas hay');

    expect(toolResults(events)).toMatchObject([
      { ok: true, result: { slides: [{ number: 1, title: 'Uno' }, { number: 2, title: 'Dos' }, { number: 3, title: 'Tres' }] } },
      { ok: false, result: { error: { code: 'unknown_slide' } } },
    ]);
    expect((await repos.designs.findById(designId))!.revision).toBe(1);
  });

  test('opens the presentation', async () => {
    const { send, conversationId, designId } = await setup([calls({ name: 'present_deck', args: {} }), says('Abrí la vista del orador.')]);

    const events = await send(conversationId, 'presentá');

    expect(events.filter((event) => event.type === 'design_present')).toEqual([{ type: 'design_present', designId }]);
  });

  test('a design that is not a deck gets neither tool', async () => {
    const { send, conversationId, llm } = await setup([says('Hola.')], 'web_prototype');

    await send(conversationId, 'hola');

    expect(JSON.stringify(llm.calls[0]!.tools)).not.toMatch(/edit_slides|present_deck/);
  });
});
