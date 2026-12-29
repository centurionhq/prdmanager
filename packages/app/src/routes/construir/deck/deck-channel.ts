/**
 * What the speaker's view and the projection window tell each other (SDD-154 F5-21): which slide is shown, and
 * nothing else — the notes never cross. Same origin only, and read as untrusted all the same.
 */
import { deckSlideIdSchema } from '@prdm/contracts';
import { z } from 'zod';

const messageSchema = z.discriminatedUnion('type', [z.strictObject({ type: z.literal('hello') }), z.strictObject({ type: z.literal('show'), slideId: deckSlideIdSchema, revision: z.number().int().positive().optional() })]);
export type DeckMessage = z.infer<typeof messageSchema>;

export interface DeckChannel {
  readonly say: (message: DeckMessage) => void;
  readonly close: () => void;
}

export function openDeckChannel(designId: string, hear: (message: DeckMessage) => void): DeckChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel(`cn-deck:${designId}`);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const parsed = messageSchema.safeParse(event.data);
    if (parsed.success) hear(parsed.data);
  };
  return { say: (message) => channel.postMessage(message), close: () => channel.close() };
}
