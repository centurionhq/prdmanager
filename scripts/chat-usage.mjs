#!/usr/bin/env node
/**
 * What the chat of Construir costs (PRD-057, WO-1437): calls, tokens and cache per turn and per design asked
 * for, from the numbers each saved message keeps. Read-only, like `design-usage.mjs`: SELECTs in a read-only
 * transaction with `psql` inside the Postgres container. It reads numbers only, never a message or a person.
 *
 *   node scripts/chat-usage.mjs [--since 2027-01-01] [--until 2027-01-31] [--save file.json]
 *                               [--container prdmanager-postgres]
 *
 * `--until` is exclusive. A call that left no message behind (a sub-turn, one cut before it said anything)
 * is not here: the quota's daily counters and the server's log have those.
 */
import { writeFileSync } from 'node:fs';
import { distribution, parseArgs, percent, readRows, sum } from './design-usage.mjs';
import { isEntryPoint } from './entry-point.mjs';

const window = (column, { since, until }) =>
  [since ? `AND ${column} >= :'since'::date` : '', until ? `AND ${column} < :'until'::date` : ''].join(' ');

/** One line of JSON per message of a Construir conversation, in order, and one per design job it asked for. */
export function buildQuery(options = {}) {
  const tokens = ['prompt', 'completion', 'total', 'cache_hit', 'reasoning']
    .map((name) => `'${name.replace(/_h/, 'H')}Tokens', m.${name}_tokens`)
    .join(', ');
  return `BEGIN TRANSACTION READ ONLY;
SELECT json_build_object('conversation', c.id, 'createdAt', m.created_at, 'role', m.role, 'finish', m.finish_reason,
  ${tokens})
FROM agent_messages m
JOIN agent_conversations c ON c.id = m.conversation_id AND c.origin = 'construir'
WHERE true ${window('m.created_at', options)}
ORDER BY c.id, m.seq;
SELECT json_build_object('conversation', d.conversation_id, 'createdAt', j.created_at, 'role', 'design_job')
FROM agent_jobs j
JOIN design_projects d ON d.id = j.design_id
JOIN agent_conversations c ON c.id = d.conversation_id AND c.origin = 'construir'
WHERE j.kind = 'design' ${window('j.created_at', options)};
ROLLBACK;
`;
}

/** A person's message starts a turn; what follows it is that turn's. */
function turnsOf(messages) {
  const turns = [];
  let last = null;
  for (const row of messages) {
    if (row.role === 'user' || row.conversation !== last) turns.push([]);
    last = row.conversation;
    turns.at(-1).push(row);
  }
  return turns;
}

export function summarize(rows) {
  const messages = rows.filter((row) => row.role !== 'design_job');
  const jobs = rows.filter((row) => row.role === 'design_job');
  const called = messages.filter((row) => row.totalTokens != null);
  const turns = turnsOf(messages);
  const answered = turns.map((turn) => turn.filter((row) => row.totalTokens != null)).filter((calls) => calls.length > 0);
  const finishReasons = {};
  for (const { finish } of messages) if (finish) finishReasons[finish] = (finishReasons[finish] ?? 0) + 1;
  const designing = new Set(jobs.map((job) => job.conversation));
  const ofDesigns = called.filter((row) => designing.has(row.conversation));
  const per = (total, count) => (count === 0 ? 0 : Math.round(total / count));
  const promptTokens = sum(called, 'promptTokens');
  const totalTokens = sum(called, 'totalTokens');
  return {
    conversations: new Set(messages.map((row) => row.conversation)).size,
    turns: turns.length,
    turnsWithoutCalls: turns.length - answered.length,
    calls: called.length,
    promptTokens,
    cacheHitTokens: sum(called, 'cacheHitTokens'),
    cacheHitPercentOfPrompt: percent(sum(called, 'cacheHitTokens'), promptTokens),
    completionTokens: sum(called, 'completionTokens'),
    reasoningTokens: sum(called, 'reasoningTokens'),
    totalTokens,
    tokensPerCall: per(totalTokens, called.length),
    tokensPerTurn: distribution(answered.map((calls) => sum(calls, 'totalTokens'))),
    callsPerTurn: distribution(answered.map((calls) => calls.length)),
    finishReasons,
    designJobs: jobs.length,
    // Everything said in the conversations that asked for designs, over the designs they asked for.
    tokensPerDesignJob: per(sum(ofDesigns, 'totalTokens'), jobs.length),
    callsPerDesignJob: jobs.length === 0 ? 0 : Math.round((ofDesigns.length / jobs.length) * 10) / 10,
  };
}

/** What is kept to compare later: aggregates and the dates they cover. */
export function report(rows, { since = null, until = null } = {}) {
  const days = rows.map((row) => row.createdAt.slice(0, 10)).sort();
  return { window: { since, until, first: days[0] ?? null, last: days.at(-1) ?? null }, total: summarize(rows) };
}

function main(argv) {
  const options = parseArgs(argv);
  const result = report(readRows(options, buildQuery(options)), options);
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
