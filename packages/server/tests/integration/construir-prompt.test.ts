/** WO-972/907 — what the model receives from Construir: a stable prefix and a volatile turn block. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, useConstruirServer } from '../helpers/construir.js';

describe('construir prompt (WO-972)', () => {
  const server = useConstruirServer();

  test('the system message stays put while the turn block carries plan and document state', async () => {
    const llmClient = createFakeLlmClient([calls({ name: 'set_plan', args: { tasks: [{ id: '1', title: 'Entender el problema', status: 'in_progress' }] } }), says('ok'), says('ok')]);
    const { createConversation, send } = await server.setup(llmClient);
    const id = await createConversation();

    await send(id, 'hola', { preferredKind: 'PRD' });
    await send(id, 'seguimos');

    const [first, later] = [llmClient.calls[0]!.messages, llmClient.calls[2]!.messages];
    expect(later[0]).toEqual(first[0]);
    expect(first.at(-2)!.content).toContain('preselected: PRD');
    expect(first.at(-2)!.content).toContain('no document yet');
    expect(later.at(-2)!.content).toContain('Entender el problema');
    expect(later.at(-1)!.content).toBe('seguimos');
  });
});
