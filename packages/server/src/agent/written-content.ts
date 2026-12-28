/**
 * Content the agent already wrote is in the design's files, so resending it on every call only costs tokens
 * (ADR-012 D9, SDD-141; WO-932): in what is resent, it becomes a note with the path and the size. What is
 * persisted is untouched, and a call that failed keeps its content, since nothing else holds it.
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
  const summaries = names.flatMap((name) => {
    const value = args[name];
    if (typeof value !== 'string' || value.length < MIN_SUMMARIZED_CHARS) return [];
    return [[name, `[ya escrito en ${String(args.path)}: ${value.length} caracteres omitidos; leé el archivo si los necesitás]`] as const];
  });
  if (summaries.length === 0) return call;
  return { ...call, argumentsJson: JSON.stringify({ ...args, ...Object.fromEntries(summaries) }) };
}

export function summarizeWrittenContent(messages: readonly (LlmMessage & { toolOk?: boolean })[]): LlmMessage[] {
  const written = new Set(messages.filter((message) => message.role === 'tool' && message.toolOk !== false).map((message) => message.toolCallId));
  return messages.map((message) => {
    if (message.role !== 'assistant' || !message.toolCalls) return message;
    return { ...message, toolCalls: message.toolCalls.map((call) => (written.has(call.id) ? summarizeCall(call) : call)) };
  });
}
