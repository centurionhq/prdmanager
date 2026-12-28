/**
 * A bounded turn a job launches on its own (SDD-142, WO-964; PRD-046 R14.7): its own prompt, only the tools
 * it is given and its own budget of tokens and iterations. It does not launch another and does not stop to
 * ask: nobody is on the other side.
 */
import { estimateTokens, meteredStreamChat, type TokenMeter } from './agent-loop.js';
import { buildFencedToolResultMessage } from './fence.js';
import type { LlmClient, LlmImage, LlmMessage, LlmToolCall } from './llm-client.js';
import type { AgentToolContext } from './tools/context.js';
import { buildToolDefinitions, executeAgentTool, type AgentTool } from './tools/index.js';

export const SUB_TURN_DEFAULT_ITERATIONS = 3;
const MAX_COMPLETION_TOKENS = 8_000;
/** Less than this left for an answer is not worth a call. */
const MIN_COMPLETION_TOKENS = 500;
const BYTES_PER_TOKEN = 4;

export class SubTurnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubTurnError';
  }
}

export interface SubTurnInput {
  llmClient: LlmClient;
  toolCtx: AgentToolContext;
  tools?: readonly AgentTool[];
  system: string;
  prompt: string;
  /** Pictures that go with the prompt. */
  images?: LlmImage[];
  /** Ceiling on prompt and completion tokens of all its calls. */
  maxTokens: number;
  maxIterations?: number;
  /** The provider's cap on each answer, reasoning included. */
  maxCompletionTokens?: number;
  signal?: AbortSignal;
}

export interface SubTurnResult {
  text: string;
  finishReason: 'stop' | 'max_iterations' | 'token_budget_exceeded' | 'truncated' | 'aborted' | 'error';
  chargedTokens: number;
}

/** The contexts handed to the tools of a sub-turn: one of these cannot start another. */
const inside = new WeakSet<AgentToolContext>();

export async function runSubTurn({ llmClient, toolCtx, tools = [], system, prompt, images, maxTokens, maxIterations = SUB_TURN_DEFAULT_ITERATIONS, maxCompletionTokens = MAX_COMPLETION_TOKENS, signal }: SubTurnInput): Promise<SubTurnResult> {
  if (inside.has(toolCtx)) throw new SubTurnError('a sub-turn cannot launch another');
  if (tools.some((tool) => tool.terminal)) throw new SubTurnError('a sub-turn cannot stop to wait for the person');
  const childCtx: AgentToolContext = { ...toolCtx };
  inside.add(childCtx);

  const definitions = buildToolDefinitions(tools);
  const definitionTokens = definitions.length > 0 ? Math.ceil(JSON.stringify(definitions).length / BYTES_PER_TOKEN) : 0;
  const messages: LlmMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: prompt, ...(images?.length ? { images } : {}) },
  ];
  const meter: TokenMeter = { total: 0 };
  let text = '';
  const done = (finishReason: SubTurnResult['finishReason']): SubTurnResult => ({ text, finishReason, chargedTokens: meter.total });

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    if (signal?.aborted) return done('aborted');
    const promptTokens = definitionTokens + messages.reduce((sum, message) => sum + estimateTokens(message), 0);
    const left = maxTokens - meter.total - promptTokens;
    if (left < MIN_COMPLETION_TOKENS) return done('token_budget_exceeded');

    const toolCalls: LlmToolCall[] = [];
    let reasoningContent = '';
    let reason: string | undefined;
    text = '';
    const call = { messages: [...messages], tools: definitions, maxTokens: Math.min(maxCompletionTokens, left), signal };
    for await (const event of meteredStreamChat(llmClient, call, meter)) {
      if (event.type === 'token') text += event.text;
      else if (event.type === 'reasoning') reasoningContent += event.text ?? '';
      else if (event.type === 'tool_call') toolCalls.push(event.toolCall);
      else if (event.type === 'done') reason = event.finishReason;
      // Read to the end: a call is charged when its stream closes.
      else if (event.type === 'error') reason = 'error';
    }
    if (reason === 'error') return done('error');
    if (reason === 'aborted' || signal?.aborted) return done('aborted');
    if (reason === 'length') return done('truncated');
    if (toolCalls.length === 0 || reason !== 'tool_calls') return done('stop');

    messages.push({ role: 'assistant', content: text, toolCalls, ...(reasoningContent ? { reasoningContent } : {}) });
    for (const toolCall of toolCalls) {
      const result = await executeAgentTool(childCtx, tools, toolCall.name, toolCall.argumentsJson);
      messages.push(buildFencedToolResultMessage(toolCall, result.resultJson));
    }
  }
  return done('max_iterations');
}
