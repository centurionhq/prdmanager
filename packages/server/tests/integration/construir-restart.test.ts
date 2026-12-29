/**
 * A server restart during a turn: what the turn had done is already saved, the next turn is told what may or
 * may not have run, and a shutdown waits a bounded time for the turns in progress.
 */
import { describe, expect, test } from 'vitest';
import { toolCallSequenceIssues } from '../../src/agent/agent-loop.js';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent, type LlmMessage } from '../../src/agent/llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';

/** Plays `script`; a `'hang'` step says `Voy` and waits until the test releases it or the turn is aborted. */
function hangingModel(...script: (LlmEvent[] | 'hang')[]) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let hang!: () => void;
  const hanging = new Promise<void>((resolve) => (hang = resolve));
  const seen: LlmMessage[][] = [];
  const client: LlmClient = {
    capabilities: TEXT_ONLY_CAPABILITIES,
    async *streamChat({ messages, signal }): AsyncIterable<LlmEvent> {
      seen.push([...messages]);
      const step = script.shift() ?? says('ok');
      if (step !== 'hang') return yield* step;
      yield { type: 'token', text: 'Voy' };
      const aborted = new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      hang();
      await Promise.race([released, aborted]);
      yield { type: 'done', finishReason: signal?.aborted ? 'aborted' : 'stop' };
    },
  };
  return { client, hanging, release, seen };
}

const PROPOSE = calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } });
const EDIT = calls({ name: 'edit_draft', args: { summary: 'Completa', edits: [{ expectedText: '## ', occurrence: 0, replacement: '## Hecho: ' }] } });

describe('a restart during a Construir turn', () => {
  const server = useConstruirServer();

  async function start(...script: (LlmEvent[] | 'hang')[]) {
    const model = hangingModel(...script);
    const context = await server.setup(model.client);
    const id = await context.createConversation();
    const messages = async () => (await context.detail(id)).messages as { role: string; content: string; toolName: string | null; toolCalls: unknown[] | null; finishReason: string | null }[];
    const sendRaw = (message: string) => context.post(`${context.base()}/${id}/messages`, { message });
    const busy = async () => (await context.app.inject({ method: 'GET', url: '/api/health/turns' })).json();
    return { ...context, ...model, id, messages, sendRaw, busy };
  }

  /** A turn that has edited a draft and is still waiting for the model. */
  async function midEdit() {
    const context = await start(PROPOSE, says('Creado.'), EDIT, 'hang');
    const card = (await context.send(context.id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    await context.post(`${context.base()}/${context.id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });
    const turn = context.sendRaw('completalo').then((res) => res);
    await context.hanging;
    return { ...context, turn };
  }

  test('what a turn has done is saved while it is still running, with the undo record of its edit', async () => {
    const { messages, detail, id, release, turn } = await midEdit();

    const saved = await messages();

    expect(saved.slice(-3)).toMatchObject([
      { role: 'user', content: 'completalo' },
      { role: 'assistant', toolCalls: [{ name: 'edit_draft' }], finishReason: null },
      { role: 'tool', toolName: 'edit_draft', finishReason: null },
    ]);
    expect((await detail(id)).edits).toMatchObject([{ summary: 'Completa', undone: false }]);
    release();
    await turn;
    // Each message is saved once, and the last one says how the turn ended.
    const after = await messages();
    expect(after.slice(saved.length)).toMatchObject([{ role: 'assistant', content: 'Voy', finishReason: 'stop' }]);
  });

  test('a turn cut by a kill is replayed with its edit, so the model does not write it again', async () => {
    const context = await midEdit();
    const { send, id, seen, release, turn } = context;
    release();
    await turn;
    // What a kill would have left: everything but the answer that was still being written.
    await server.pg.ownerPool.query(`DELETE FROM agent_messages WHERE conversation_id = $1 AND content = 'Voy'`, [id]);

    await send(id, 'seguí');

    const replayed = seen.at(-1)!;
    expect(replayed.filter((message) => message.role === 'tool' && message.name === 'edit_draft')).toHaveLength(1);
    expect(toolCallSequenceIssues(replayed)).toEqual([]);
  });

  test('a call whose result was never saved is replayed as maybe applied', async () => {
    const { send, id, seen, org } = await start(says('uno'), says('dos'));
    await send(id, 'hola');
    await server.pg.ownerPool.query(
      `INSERT INTO agent_messages (org_id, conversation_id, role, content, tool_calls, seq)
       VALUES ($1, $2, 'assistant', '', $3::jsonb, 100)`,
      [org.id, id, JSON.stringify([{ id: 'lost', name: 'edit_draft', argumentsJson: '{}' }])],
    );

    await send(id, 'seguí');

    const replayed = seen.at(-1)!;
    expect(toolCallSequenceIssues(replayed)).toEqual([]);
    expect(replayed.find((message) => message.toolCallId === 'lost')?.content).toContain('may or may not have been applied');
  });

  test('a shutdown lets a turn that ends in time end normally', async () => {
    const { app, sendRaw, hanging, release, messages, busy } = await start('hang');
    expect(await busy()).toEqual({ busy: false });
    const turn = sendRaw('hola').then((res) => res);
    await hanging;
    expect(await busy()).toEqual({ busy: true });

    const drained = app.drainAgentTurns({ graceMs: 10_000, saveMs: 10_000 });
    release();
    await drained;

    expect((await messages()).at(-1)).toMatchObject({ content: 'Voy', finishReason: 'stop' });
    expect(await busy()).toEqual({ busy: false });
    await turn;
  });

  test('a shutdown cuts a turn that does not end, saves it as interrupted and takes no new one', async () => {
    const { app, sendRaw, hanging, messages } = await start('hang');
    const turn = sendRaw('hola').then((res) => res);
    await hanging;

    await app.drainAgentTurns({ graceMs: 20, saveMs: 10_000 });

    expect((await messages()).at(-1)).toMatchObject({ content: 'Voy', finishReason: 'interrupted' });
    expect(sseEvents((await turn).payload).at(-1)).toEqual({ type: 'done', finishReason: 'interrupted' });
    expect((await sendRaw('otra')).statusCode).toBe(409);
  });

  test('a turn that ends on a tool result still says how it ended', async () => {
    const context = await start(PROPOSE, says('Creado.'), EDIT, EDIT, EDIT, EDIT, EDIT, EDIT, EDIT, EDIT);
    const card = (await context.send(context.id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
    await context.post(`${context.base()}/${context.id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });

    await context.send(context.id, 'completalo');

    expect((await context.messages()).slice(-2)).toMatchObject([{ role: 'tool' }, { role: 'assistant', content: '', finishReason: 'max_iterations' }]);
  });
});
