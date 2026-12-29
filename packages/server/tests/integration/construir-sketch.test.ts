/** WO-1107 (SDD-156): the sketch surface is opened from the chat; there is no button for it. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, toolResults, useConstruirServer } from '../helpers/construir.js';

describe('the sketch from the chat (WO-1107)', () => {
  const server = useConstruirServer();

  test('asks the canvas to open the drawing surface, even with no design yet', async () => {
    const world = await server.setup(createFakeLlmClient([calls({ name: 'open_sketch' }), says('Dibujá en el lienzo y contame qué es en el mensaje.')]));

    const events = await world.send(await world.createConversation(), 'te lo dibujo');

    expect(toolResults(events)).toMatchObject([{ name: 'open_sketch', ok: true }]);
    expect(events.filter((event) => event.type === 'design_sketch')).toEqual([{ type: 'design_sketch' }]);
  });
});
