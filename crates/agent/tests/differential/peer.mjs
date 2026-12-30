// The Node half of the differential tests of `prdm-agent`: a scripted fake of DeepSeek on 127.0.0.1 plus the
// real Node client, agent loop and history functions run against it. The Rust library talks to the same
// server. One JSON command per line in, one JSON reply per line out.
import { createServer } from 'node:http';
import { z } from 'zod';
import * as agentLoop from '../../../../packages/server/src/agent/agent-loop.ts';
import { elideOldToolResults } from '../../../../packages/server/src/agent/context-window.ts';
import { fenceDesignContext } from '../../../../packages/server/src/agent/design-context.ts';
import { createDeepSeekClient } from '../../../../packages/server/src/agent/deepseek-client.ts';
import { getNodeTool } from '../../../../packages/server/src/agent/tools/get-node.ts';
import { buildToolDefinitions } from '../../../../packages/server/src/agent/tools/index.ts';
import { summarizeWrittenContent } from '../../../../packages/server/src/agent/written-content.ts';

const API_KEY = 'fake-key';
const quiet = { error() {}, warn() {}, info() {}, debug() {} };

const tool = (name, extra = {}) => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: z.object({ text: z.string() }),
  permission: getNodeTool.permission,
  execute: async (_ctx, input) => ({ [name]: input.text }),
  ...extra,
});
const tools = [tool('echo'), tool('write', { writes: true }), tool('check'), tool('ask', { terminal: true })];

let script = [];
let requests = [];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The body as the pieces that go out one write at a time: as scripted, or cut every `splitBytes`. */
function pieces({ chunks = [], splitBytes }) {
  if (!splitBytes) return chunks;
  const whole = Buffer.from(chunks.join(''), 'utf8');
  return Array.from({ length: Math.ceil(whole.length / splitBytes) }, (_, i) => whole.subarray(i * splitBytes, (i + 1) * splitBytes));
}

async function respond(res, step) {
  if (step.end === 'refuse') return res.socket.destroy();
  if (step.end === 'silent') return undefined;
  res.writeHead(step.status ?? 200, { 'content-type': 'text/event-stream', ...step.headers });
  res.flushHeaders();
  for (const piece of pieces(step)) {
    if (res.destroyed) return undefined;
    res.write(piece);
    await pause(step.splitBytes ? 1 : 5);
  }
  if (step.end === 'hang') return undefined;
  // Without the last chunk of the chunked encoding: a connection lost half way.
  if (step.end === 'destroy') return res.socket.destroy();
  return res.end();
}

const server = createServer((req, res) => {
  const seen = { method: req.method, path: req.url, authorization: req.headers.authorization, contentType: req.headers['content-type'], at: Date.now(), body: '' };
  const step = script[requests.length] ?? { status: 599, chunks: ['unscripted request'] };
  requests.push(seen);
  const closed = new Promise((resolve) => res.on('close', () => resolve(!res.writableFinished)));
  seen.closed = closed;
  const parts = [];
  req.on('data', (part) => parts.push(part));
  req.on('end', () => {
    seen.body = Buffer.concat(parts).toString('utf8');
    void respond(res, step);
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

/** The requests since the last script. `aborted`: the connection closed before the whole answer was sent. */
async function taken() {
  return Promise.all(
    requests.map(async ({ closed, ...request }) => ({ ...request, aborted: await Promise.race([closed, pause(2000).then(() => 'still open')]) })),
  );
}

/** When the scenario says to abort: before the call, after some milliseconds or after some events. */
function aborter(abort) {
  const controller = new AbortController();
  if (abort?.before) controller.abort();
  if (abort?.afterMs !== undefined) setTimeout(() => controller.abort(), abort.afterMs);
  let count = 0;
  return { signal: controller.signal, seen: () => void (++count === abort?.afterEvents && controller.abort()) };
}

async function chat({ input, abort }) {
  const client = createDeepSeekClient({ apiKey: API_KEY, baseUrl, logger: quiet });
  const { signal, seen } = aborter(abort);
  const events = [];
  for await (const event of client.streamChat({ ...input, signal })) {
    events.push(event);
    seen();
  }
  return { events };
}

async function loop({ input, abort }) {
  const llmClient = createDeepSeekClient({ apiKey: API_KEY, baseUrl, logger: quiet });
  const { signal, seen } = aborter(abort);
  const { found, review, ...rest } = input;
  const checkpoints = [];
  const verification = found && { checkTool: 'check', run: async () => found, ...(review ? { review: async () => ({ role: 'user', content: review }) } : {}) };
  const turn = agentLoop.runAgentLoop({ ...rest, llmClient, signal, tools, toolCtx: { loadSubject: async () => ({ orgRole: 'owner' }) }, verification, checkpoint: async (messages) => void checkpoints.push(messages.length) });
  const events = [];
  let step = await turn.next();
  for (; !step.done; step = await turn.next()) {
    events.push(step.value);
    seen();
  }
  return { events, newMessages: step.value.newMessages, finishReason: step.value.finishReason, chargedTokens: step.value.chargedTokens, checkpoints };
}

const pure = {
  bound: ([messages, maxMessages, maxTokens, step]) => agentLoop.boundMessagesForResend(messages, maxMessages, maxTokens, step ?? undefined),
  summary: ([messages]) => agentLoop.compactedSummary(messages),
  elide: ([messages]) => elideOldToolResults(messages),
  written: ([messages]) => summarizeWrittenContent(messages),
  sealReplayed: ([messages]) => agentLoop.sealReplayedHistory(messages),
  sealUnanswered: ([messages]) => agentLoop.sealUnansweredToolCalls(messages),
  issues: ([messages]) => agentLoop.toolCallSequenceIssues(messages),
  estimate: ([messages]) => messages.map(agentLoop.estimateTokens),
  design: ([message]) => fenceDesignContext(message),
};

const commands = {
  hello: () => ({ baseUrl, apiKey: API_KEY, toolDefinitions: buildToolDefinitions(tools) }),
  script: ({ steps }) => {
    script = steps;
    requests = [];
    return {};
  },
  taken: async () => ({ requests: await taken() }),
  pure: ({ name, args }) => ({ result: pure[name](args) ?? null }),
  chat,
  loop,
};

/** Not `readline`: it also breaks lines at U+2028, which is legal inside a JSON string. */
async function* lines(stream) {
  let rest = '';
  for await (const piece of stream.setEncoding('utf8')) {
    const parts = (rest + piece).split('\n');
    rest = parts.pop();
    yield* parts;
  }
}

/** Half a surrogate pair is a string in JavaScript and not in Rust: it is named instead. */
const wellFormed = (_key, value) => (typeof value === 'string' && !value.isWellFormed() ? `lone surrogate ${value.charCodeAt(0).toString(16)}` : value);

for await (const line of lines(process.stdin)) {
  const { cmd, ...args } = JSON.parse(line);
  process.stdout.write(`${JSON.stringify(await commands[cmd](args), wellFormed)}\n`);
}
server.closeAllConnections();
server.close();
