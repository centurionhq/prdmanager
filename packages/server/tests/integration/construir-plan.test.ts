/** WO-901 — `set_plan`: the plan is persisted, streamed and restored. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

const task = (id: string, status: string) => ({ id, title: `Tarea ${id}`, status });

describe('construir plan (WO-901)', () => {
  const server = useConstruirServer();

  test('each call replaces the plan, streams it and it survives a reload', async () => {
    const first = [task('1', 'in_progress'), task('2', 'pending')];
    const second = [task('1', 'done'), task('2', 'in_progress')];
    const { createConversation, send, detail } = await server.setup(createFakeLlmClient([calls({ name: 'set_plan', args: { tasks: first } }), calls({ name: 'set_plan', args: { tasks: second } }), says('listo')]));
    const id = await createConversation();

    const events = await send(id, 'hola');

    expect(events.filter((event) => event.type === 'plan').map((event) => event.plan)).toEqual([{ tasks: first }, { tasks: second }]);
    expect((await detail(id)).plan).toEqual({ tasks: second });
  });

  test('an invalid plan changes nothing', async () => {
    const { createConversation, send, detail } = await server.setup(createFakeLlmClient([calls({ name: 'set_plan', args: { tasks: [task('1', 'pending'), task('1', 'done')] } }), says('ok')]));
    const id = await createConversation();

    const events = await send(id, 'hola');

    expect(toolResults(events)[0]).toMatchObject({ ok: false, result: { error: { code: 'invalid_arguments' } } });
    expect((await detail(id)).plan).toBeNull();
  });
});
