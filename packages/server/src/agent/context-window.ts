/**
 * What of a long history is worth resending (ADR-015 H2, WO-973): old tool results become a short reference.
 * The message stays, with its ids, so a call never loses its result. The boundary only advances in large
 * steps, so the prefix the provider caches stays put for many iterations. What is persisted is untouched.
 */
import type { LlmMessage } from './llm-client.js';

/** Recent tool results always resent whole. */
export const KEPT_TOOL_RESULT_BYTES = 36 * 1024;
/** How far the boundary advances each time it moves. */
export const TOOL_RESULT_STEP_BYTES = 36 * 1024;
/** Below this a reference saves next to nothing. */
const MIN_ELIDED_BYTES = 1024;

const reference = (name: string, bytes: number): string =>
  `[Resultado anterior de ${name} omitido para ahorrar contexto (${bytes} bytes). Si todavía lo necesitás, volvé a llamar la herramienta.]`;

export function elideOldToolResults(messages: readonly LlmMessage[]): LlmMessage[] {
  const sizes = messages.map((message) => (message.role === 'tool' ? Buffer.byteLength(message.content, 'utf8') : 0));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const boundary = Math.floor(Math.max(0, total - KEPT_TOOL_RESULT_BYTES) / TOOL_RESULT_STEP_BYTES) * TOOL_RESULT_STEP_BYTES;
  // The results after the last assistant message are the ones it has not read yet.
  const unread = messages.findLastIndex((message) => message.role === 'assistant');

  let seen = 0;
  return messages.map((message, index) => {
    seen += sizes[index]!;
    if (message.role !== 'tool' || index > unread || seen > boundary || sizes[index]! < MIN_ELIDED_BYTES) return message;
    return { ...message, content: reference(message.name ?? 'una herramienta', sizes[index]!) };
  });
}
