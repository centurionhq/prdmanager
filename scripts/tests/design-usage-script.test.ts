/** WO-1413 — the baseline of what design jobs cost, computed from their `usage` events, without a database. */
import { describe, expect, test } from 'vitest';
import { buildQuery, parseArgs, report, summarize, type UsageRow } from '../design-usage.mjs';

const call = (job: string, finish: string, total: number, output = 100, reasoning = 80): UsageRow => ({
  job,
  status: job === 'b' ? 'cancelled' : 'succeeded',
  createdAt: job === 'b' ? '2027-01-02T10:00:00+00:00' : '2027-01-01T10:00:00+00:00',
  finish,
  promptTokens: total - output,
  completionTokens: output,
  totalTokens: total,
  cacheHitTokens: 10,
  reasoningTokens: reasoning,
});

const rows = [call('a', 'tool_calls', 1000), call('a', 'length', 2000), call('a', 'length', 3000), call('b', 'stop', 500, 100, 20)];

describe('design-usage', () => {
  test('gives tokens per job, the reasoning share and the truncated calls', () => {
    const { total, jobs } = summarize(rows);

    expect(jobs.map((job) => [job.calls, job.truncatedCalls, job.totalTokens])).toEqual([[3, 2, 6000], [1, 0, 500]]);
    expect(total).toMatchObject({
      jobs: 2,
      jobsByStatus: { succeeded: 1, cancelled: 1 },
      calls: 4,
      truncatedCalls: 2,
      truncatedPercent: 50,
      maxConsecutiveTruncated: 2,
      totalTokens: 6500,
      completionTokens: 400,
      reasoningTokens: 260,
      reasoningPercentOfOutput: 65,
      tokensPerJob: { min: 500, median: 3250, mean: 3250, max: 6000 },
    });
  });

  test('a job that never called the model is counted apart, out of the per-job figures', () => {
    const idle: UsageRow = { job: 'c', status: 'failed', createdAt: '2027-01-01T00:00:00+00:00', finish: null };

    expect(summarize([idle]).total).toMatchObject({ jobs: 1, jobsWithoutCalls: 1, calls: 0, truncatedPercent: 0, reasoningPercentOfOutput: 0 });
    expect(summarize([...rows, idle]).total.tokensPerJob.min).toBe(500);
  });

  test('the saved report carries numbers only, no job ids', () => {
    const saved = report(rows, { since: '2027-01-01' });

    expect(saved.window).toEqual({ since: '2027-01-01', until: null, firstJob: '2027-01-01', lastJob: '2027-01-02' });
    expect(JSON.stringify(saved)).not.toContain('"job":');
  });

  test('reads inside a read-only transaction and takes the dates as variables', () => {
    const sql = buildQuery({ since: '2027-01-01', until: '2027-01-02' });

    expect(sql).toMatch(/^BEGIN TRANSACTION READ ONLY;/);
    expect(sql).toContain(":'since'");
    expect(sql).toContain(":'until'");
    expect(sql).not.toContain('2027');
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP)\b/);
  });

  test('refuses an argument it does not know or a date that is not one', () => {
    expect(parseArgs(['--since', '2027-01-01', '--save', 'out.json'])).toMatchObject({ since: '2027-01-01', save: 'out.json' });
    expect(() => parseArgs(['--since', "x'; drop"])).toThrow('date');
    expect(() => parseArgs(['--nope', '1'])).toThrow('unknown');
  });
});
