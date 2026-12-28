/** WO-975 — a turn that writes and does not check gets the publication requirements anyway. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';

const NOTE = /verificación automática/i;
const write = { name: 'edit_draft', args: { summary: 'Completa', edits: [{ expectedText: '## Problema', replacement: '## Problema\n\nNadie se entera.' }] } };

describe('construir forced verification (WO-975)', () => {
  const server = useConstruirServer();

  async function turnAfterDraft(...script: FakeLlmScript) {
    const llm = createFakeLlmClient([calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }), says('Creado.'), ...script]);
    const context = await server.setup(llm);
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const events = await context.send(id, 'completalo');
    const notes = llm.calls.at(-1)!.messages.filter((message) => message.role === 'user' && NOTE.test(message.content));
    return { ...context, id, events, notes, requirements: events.filter((event) => event.type === 'requirements') };
  }

  test('runs the requirements, gives them to the model and emits them before the turn ends', async () => {
    const { events, notes, requirements, detail, id } = await turnAfterDraft(calls(write), says('Listo.'));

    expect(requirements).toHaveLength(1);
    expect(events.findIndex((event) => event.type === 'requirements')).toBeLessThan(events.findIndex((event) => event.type === 'done'));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.content).toContain('has no justification');
    // It is the server's note to the model, not something the person said.
    expect(JSON.stringify((await detail(id)).messages)).not.toMatch(NOTE);
  });

  test('does nothing when the model checked after writing', async () => {
    const { notes, requirements } = await turnAfterDraft(calls(write, { name: 'check_requirements' }), says('Listo.'));
    expect(requirements).toHaveLength(1);
    expect(notes).toHaveLength(0);
  });

  test('verifies when the check came before the write', async () => {
    const { notes, requirements } = await turnAfterDraft(calls({ name: 'check_requirements' }, write), says('Listo.'));
    expect(requirements).toHaveLength(2);
    expect(notes).toHaveLength(1);
  });

  test('does nothing when the write failed or nothing was written', async () => {
    const failed = calls({ name: 'edit_draft', args: { summary: 'x', edits: [{ expectedText: 'no está', replacement: 'y' }] } });
    const { notes, requirements } = await turnAfterDraft(failed, says('No pude.'));
    expect(requirements).toHaveLength(0);
    expect(notes).toHaveLength(0);
  });

  test('still emits them when the turn ends waiting for the person', async () => {
    const ask = { name: 'ask_user', args: { questions: [{ id: 'q1', prompt: '¿Cuánto cuesta?' }] } };
    const { events, requirements } = await turnAfterDraft(calls(write, ask));
    expect(requirements).toHaveLength(1);
    expect(events.findIndex((event) => event.type === 'requirements')).toBeLessThan(events.findIndex((event) => event.type === 'done'));
  });
});
