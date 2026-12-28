/** WO-898 — a turn that cannot be saved still ends, and what was said never reaches the log. */
import { afterEach, describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { says, sseEvents, useConstruirServer } from '../helpers/construir.js';
import { injectDbFault } from '../helpers/db-fault.js';

describe('construir transcript persistence', () => {
  const server = useConstruirServer();
  let remove: (() => Promise<void>) | undefined;
  // Not inside the test: a request that hangs would leave the fault installed for every later suite.
  afterEach(() => remove?.());

  test('a failed save ends the stream with an error and logs no content', async () => {
    const lines: string[] = [];
    const context = await server.setup(createFakeLlmClient([says('respuesta reservada')]), { level: 'info', stream: { write: (line: string) => void lines.push(line) } });
    const id = await context.createConversation();
    remove = await injectDbFault(server.pg.ownerPool, { on: 'BEFORE INSERT ON agent_messages', when: "NEW.role = 'assistant'" });

    const res = await context.post(`${context.base()}/${id}/messages`, { message: 'pregunta reservada' });

    expect(res.statusCode).toBe(200);
    expect(sseEvents(res.payload).at(-1)).toMatchObject({ type: 'error', code: 'transcript_not_saved' });
    expect(lines.join('')).toContain('transcript could not be saved');
    expect(lines.join('')).not.toContain('reservada');
  });
});
