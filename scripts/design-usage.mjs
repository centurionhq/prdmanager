#!/usr/bin/env node
/**
 * What design jobs cost (PRD-057, WO-1413): tokens per job, how much of the output is reasoning and how many calls
 * were cut, from the `usage` events each job records. Read-only: one SELECT in a read-only transaction, run with
 * `psql` inside the Postgres container, so it needs no connection string. It reads numbers only, never a request,
 * a document or a person.
 *
 *   node scripts/design-usage.mjs [--since 2027-01-01] [--until 2027-01-31] [--save file.json]
 *                                 [--container prdmanager-postgres]
 *
 * `--until` is exclusive. The table lists the jobs in the order they were asked; `--save` keeps only the totals.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { isEntryPoint } from './entry-point.mjs';

const OPTIONS = ['since', 'until', 'save', 'container'];
const DATES = ['since', 'until'];

export function parseArgs(argv) {
  const options = { container: 'prdmanager-postgres' };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index].replace(/^--/, '');
    const value = argv[index + 1];
    if (!OPTIONS.includes(name) || value === undefined) throw new Error(`unknown or incomplete argument: ${argv[index]}`);
    if (DATES.includes(name) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`--${name} takes a date, YYYY-MM-DD`);
    options[name] = value;
  }
  return options;
}

/** One line of JSON per call, in the order the jobs were asked and their calls were made. */
export function buildQuery({ since, until } = {}) {
  const number = (key) => `'${key}', (e.data->>'${key}')::bigint`;
  const where = ["j.kind = 'design'"];
  if (since) where.push("j.created_at >= :'since'::date");
  if (until) where.push("j.created_at < :'until'::date");
  return `BEGIN TRANSACTION READ ONLY;
SELECT json_build_object('job', j.id, 'status', j.status, 'createdAt', j.created_at, 'finish', e.data->>'finishReason',
  ${['promptTokens', 'completionTokens', 'totalTokens', 'cacheHitTokens', 'reasoningTokens'].map(number).join(', ')})
FROM agent_jobs j
LEFT JOIN agent_job_events e ON e.job_id = j.id AND e.data->>'type' = 'usage'
WHERE ${where.join(' AND ')}
ORDER BY j.created_at, j.id, e.seq;
ROLLBACK;
`;
}

export const percent = (part, whole) => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10);
export const sum = (items, key) => items.reduce((total, item) => total + (item[key] ?? 0), 0);

function summarizeJob(rows) {
  const calls = rows.filter((row) => row.finish !== null);
  let run = 0;
  let longest = 0;
  for (const row of calls) {
    run = row.finish === 'length' ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return {
    status: rows[0].status,
    createdAt: rows[0].createdAt,
    calls: calls.length,
    truncatedCalls: calls.filter((row) => row.finish === 'length').length,
    maxConsecutiveTruncated: longest,
    promptTokens: sum(calls, 'promptTokens'),
    cacheHitTokens: sum(calls, 'cacheHitTokens'),
    completionTokens: sum(calls, 'completionTokens'),
    reasoningTokens: sum(calls, 'reasoningTokens'),
    totalTokens: sum(calls, 'totalTokens'),
  };
}

export function distribution(values) {
  if (values.length === 0) return { min: 0, median: 0, mean: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  return { min: sorted[0], median: Math.round(median), mean: Math.round(mean), max: sorted.at(-1) };
}

export function summarize(rows) {
  const byJob = new Map();
  for (const row of rows) byJob.set(row.job, [...(byJob.get(row.job) ?? []), row]);
  const jobs = [...byJob.values()].map(summarizeJob);
  const jobsByStatus = {};
  for (const { status } of jobs) jobsByStatus[status] = (jobsByStatus[status] ?? 0) + 1;
  const [calls, truncatedCalls, promptTokens, cacheHitTokens, completionTokens, reasoningTokens, totalTokens] = [
    'calls', 'truncatedCalls', 'promptTokens', 'cacheHitTokens', 'completionTokens', 'reasoningTokens', 'totalTokens',
  ].map((key) => sum(jobs, key));
  const called = jobs.filter((job) => job.calls > 0);
  return {
    jobs,
    total: {
      jobs: jobs.length,
      jobsByStatus,
      jobsWithoutCalls: jobs.length - called.length,
      calls,
      truncatedCalls,
      truncatedPercent: percent(truncatedCalls, calls),
      maxConsecutiveTruncated: Math.max(0, ...jobs.map((job) => job.maxConsecutiveTruncated)),
      promptTokens,
      cacheHitTokens,
      completionTokens,
      reasoningTokens,
      reasoningPercentOfOutput: percent(reasoningTokens, completionTokens),
      totalTokens,
      tokensPerJob: distribution(called.map((job) => job.totalTokens)),
      callsPerJob: distribution(called.map((job) => job.calls)),
    },
  };
}

/** What is kept to compare later: aggregates and the dates they cover. */
export function report(rows, { since = null, until = null } = {}) {
  const days = rows.map((row) => row.createdAt.slice(0, 10)).sort();
  return {
    window: { since, until, firstJob: days[0] ?? null, lastJob: days.at(-1) ?? null },
    total: summarize(rows).total,
  };
}

/** The rows of `sql`, one JSON object per line, read with `psql` inside the Postgres container. */
export function readRows(options, sql) {
  const variables = DATES.filter((name) => options[name]).flatMap((name) => ['-v', `${name}=${options[name]}`]);
  const { status, stdout, stderr, error } = spawnSync(
    'docker',
    ['exec', '-i', '-e', 'PGOPTIONS=-c default_transaction_read_only=on', options.container,
      'psql', '-U', 'prdm_owner', '-d', 'prdm', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...variables],
    { input: sql, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  if (error || status !== 0) throw new Error(`the query failed: ${error?.message ?? stderr.trim()}`);
  return stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function main(argv) {
  const options = parseArgs(argv);
  const rows = readRows(options, buildQuery(options));
  console.table(summarize(rows).jobs);
  const result = report(rows, options);
  console.log(JSON.stringify(result, null, 2));
  if (options.save) writeFileSync(options.save, `${JSON.stringify(result, null, 2)}\n`);
}

if (isEntryPoint(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
