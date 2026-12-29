/** A model that fills the optional arguments of a card tool with nothing is read as leaving them out. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, toolResults, useConstruirServer } from '../helpers/construir.js';

describe('card tools with empty optional values', () => {
  const server = useConstruirServer();

  test.each([
    ['propose_draft', { documentKind: 'BC', title: 'Avisos', initiativeId: '', prdId: '  ', passageException: '', architects: [], impactsPaths: [], justifiedBy: [], providesContextFor: null }, { action: 'create_draft', documentKind: 'BC' }],
    ['propose_design', { title: 'Panel', designKind: 'dashboard', brief: 'Un tablero', sectionAnchor: '', designId: '' }, { action: 'generate_design' }],
    ['ask_user', { questions: [{ id: 'q', prompt: '¿Cuál?', options: [{ id: 'a', label: 'A', description: '' }], recommendedOptionId: '', multiple: null }] }, { kind: 'questions' }],
  ])('%s opens its card', async (name, args, expected) => {
    const context = await server.setup(createFakeLlmClient([calls({ name, args })]));
    const events = await context.send(await context.createConversation(), 'dale');

    expect(toolResults(events)).toMatchObject([{ name, ok: true }]);
    const card = events.find((event) => event.type === 'card')!.card as Record<string, unknown>;
    expect(card).toMatchObject(expected);
    for (const blank of ['initiativeId', 'prdId', 'passageException', 'architects', 'designId', 'sectionAnchor']) expect(card).not.toHaveProperty(blank);
  });
});
