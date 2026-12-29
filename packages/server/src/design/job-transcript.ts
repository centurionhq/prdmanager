/**
 * What a generation job has done so far, kept so that a retry or a resumption goes on from it (WO-984): the
 * model's messages with the tool results already confirmed, stored as job events that are never streamed out.
 */
import type { createTenantDb } from '@prdm/db';
import { sealUnansweredToolCalls, withValidArguments, type AgentTranscriptMessage } from '../agent/agent-loop.js';
import { executeAgentTool, type AgentTool } from '../agent/tools/index.js';
import type { AgentToolContext } from '../agent/tools/context.js';

export const CHECKPOINT_EVENT = 'checkpoint';

type Jobs = ReturnType<ReturnType<typeof createTenantDb>['forOrg']>['jobs'];

/** Tools that only read, and that the write rules ask to have been called: run again over a restored job. */
const READINGS = new Set(['load_skill', 'read_skill_file']);

/** A call cut by the output limit has no JSON for arguments, and a provider refuses to be sent that back. */
export const resendable = (messages: readonly AgentTranscriptMessage[]): AgentTranscriptMessage[] =>
  messages.map((message) => (message.toolCalls ? { ...message, toolCalls: message.toolCalls.map(withValidArguments) } : message));

export const isCheckpoint = (data: unknown): boolean => (data as { type?: unknown } | null)?.type === CHECKPOINT_EVENT;

/** The messages every earlier attempt stored, in order. */
export async function storedTranscript(jobs: Jobs, jobId: string): Promise<AgentTranscriptMessage[]> {
  const messages: AgentTranscriptMessage[] = [];
  for (let seq = 0; ; ) {
    const events = await jobs.eventsAfter(jobId, seq);
    if (events.length === 0) return messages;
    for (const { data } of events) {
      if (isCheckpoint(data)) messages.push(...(data as { messages: AgentTranscriptMessage[] }).messages);
    }
    seq = events.at(-1)!.seq;
  }
}

/** A call asked for but never confirmed is answered as not run: the designer reads the files before retrying. */
export const restorable = (messages: AgentTranscriptMessage[]): AgentTranscriptMessage[] => sealUnansweredToolCalls(messages);

/** Gives back to the tools what they remembered of the readings already made. */
export async function replayReadings(ctx: AgentToolContext, tools: readonly AgentTool[], messages: readonly AgentTranscriptMessage[]): Promise<void> {
  for (const call of messages.flatMap((message) => message.toolCalls ?? [])) {
    if (READINGS.has(call.name)) await executeAgentTool(ctx, tools, call.name, call.argumentsJson);
  }
}
