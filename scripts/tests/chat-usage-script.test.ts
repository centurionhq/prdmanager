/** WO-1437 — the baseline of what the chat of Construir costs, computed from its saved messages. */
import { describe, expect, test } from 'vitest';
import { buildQuery, summarize, type ChatRow } from '../chat-usage.mjs';

const at = '2027-01-02T10:00:00+00:00';
const person = (conversation: string): ChatRow => ({ conversation, createdAt: at, role: 'user' });
const answer = (conversation: string, total: number, finish: string | null = null): ChatRow => ({
  conversation,
  createdAt: at,
  role: 'assistant',
  finish,
  promptTokens: total - 100,
  completionTokens: 100,
  totalTokens: total,
  cacheHitTokens: 500,
  reasoningTokens: 10,
});

describe('chat-usage', () => {
  test('adds up calls per turn and per design asked for', () => {
    const total = summarize([
      person('a'),
      answer('a', 1000),
      answer('a', 2000, 'awaiting_user'),
      // Confirmed a card that only queues: no call.
      person('a'),
      { conversation: 'a', createdAt: at, role: 'assistant', finish: 'stop' },
      person('b'),
      answer('b', 600, 'stop'),
      { conversation: 'a', createdAt: at, role: 'design_job' },
      { conversation: 'a', createdAt: at, role: 'design_job' },
    ]);

    expect(total).toMatchObject({
      conversations: 2,
      turns: 3,
      turnsWithoutCalls: 1,
      calls: 3,
      totalTokens: 3600,
      tokensPerCall: 1200,
      cacheHitPercentOfPrompt: 45.5,
      callsPerTurn: { min: 1, median: 2, mean: 2, max: 2 },
      finishReasons: { awaiting_user: 1, stop: 2 },
      designJobs: 2,
      tokensPerDesignJob: 1500,
      callsPerDesignJob: 1,
    });
  });

  test('reads inside a read-only transaction and never a message', () => {
    const sql = buildQuery({ since: '2027-01-01' });

    expect(sql).toMatch(/^BEGIN TRANSACTION READ ONLY;/);
    expect(sql).toContain(":'since'");
    expect(sql).toContain("'cacheHitTokens'");
    expect(sql).not.toContain('content');
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP)\b/);
  });
});
