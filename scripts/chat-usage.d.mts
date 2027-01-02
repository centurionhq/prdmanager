import type { Distribution, Options } from './design-usage.mjs';

export interface ChatRow {
  conversation: string;
  createdAt: string;
  /** `design_job` for a generation job the conversation asked for. */
  role: 'user' | 'assistant' | 'tool' | 'design_job';
  finish?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  cacheHitTokens?: number | null;
  reasoningTokens?: number | null;
}

export interface ChatTotals {
  conversations: number;
  turns: number;
  turnsWithoutCalls: number;
  calls: number;
  promptTokens: number;
  cacheHitTokens: number;
  cacheHitPercentOfPrompt: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  tokensPerCall: number;
  tokensPerTurn: Distribution;
  callsPerTurn: Distribution;
  finishReasons: Record<string, number>;
  designJobs: number;
  tokensPerDesignJob: number;
  callsPerDesignJob: number;
}

export function buildQuery(options?: Options): string;
export function summarize(rows: ChatRow[]): ChatTotals;
export function report(
  rows: ChatRow[],
  options?: Options,
): { window: { since: string | null; until: string | null; first: string | null; last: string | null }; total: ChatTotals };
