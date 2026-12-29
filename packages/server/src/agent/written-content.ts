/**
 * Content the agent already wrote is in the design's files, so resending it on every call only costs tokens
 * (ADR-012 D9, SDD-141; WO-932): in what is resent, the argument is taken out and only its size is said,
 * under a name no tool reads. Never a sentence in its place: a model copies what it sees itself having
 * written, and a note left in `content` ended up inside screens. What is persisted is untouched, and a call
 * that failed keeps its content, since nothing else holds it.
 */
import type { LlmMessage, LlmToolCall } from './llm-client.js';

/** The arguments of each file tool that carry file content. */
const CONTENT_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  create_design_file: ['content'],
  append_design_file: ['content'],
  patch_design_file: ['expectedText', 'replacement'],
};

/** Below this a note saves next to nothing. */
const MIN_SUMMARIZED_CHARS = 500;

function parseArguments(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function summarizeCall(call: LlmToolCall): LlmToolCall {
  const names = CONTENT_ARGUMENTS[call.name];
  const args = names && parseArguments(call.argumentsJson);
  if (!args) return call;
  const omitted = names.flatMap((name) => {
    const value = args[name];
    return typeof value === 'string' && value.length >= MIN_SUMMARIZED_CHARS ? [[name, value.length] as const] : [];
  });
  if (omitted.length === 0) return call;
  const kept = Object.entries(args).filter(([name]) => !omitted.some(([gone]) => gone === name));
  return { ...call, argumentsJson: JSON.stringify({ ...Object.fromEntries(kept), omittedFromHistory: Object.fromEntries(omitted) }) };
}

export function summarizeWrittenContent(messages: readonly (LlmMessage & { toolOk?: boolean })[]): LlmMessage[] {
  const written = new Set(messages.filter((message) => message.role === 'tool' && message.toolOk !== false).map((message) => message.toolCallId));
  return messages.map((message) => {
    if (message.role !== 'assistant' || !message.toolCalls) return message;
    return { ...message, toolCalls: message.toolCalls.map((call) => (written.has(call.id) ? summarizeCall(call) : call)) };
  });
}
