// The Node half of `main.rs` (WO-1359): a scripted fake of DeepSeek on 127.0.0.1 plus the real Node client
// and agent loop run against it. The Rust prototype talks to the same server. One JSON command per line in,
// one JSON reply per line out.
import { createServer } from 'node:http';
import { z } from 'zod';
import { runAgentLoop } from '../../../../packages/server/src/agent/agent-loop.ts';
import { createDeepSeekClient } from '../../../../packages/server/src/agent/deepseek-client.ts';
import { getNodeTool } from '../../../../packages/server/src/agent/tools/get-node.ts';
import { buildToolDefinitions } from '../../../../packages/server/src/agent/tools/index.ts';

const API_KEY = 'fake-key';
const quiet = { error() {}, warn() {}, info() {}, debug() {} };

const echoTool = {
  name: 'echo',
  description: 'Returns its text.',
  inputSchema: z.object({ text: z.string() }),
  permission: getNodeTool.permission,
  execute: async (_ctx, input) => ({ echo: input.text }),
};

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
  const turn = runAgentLoop({ ...input, llmClient, signal, tools: [echoTool], toolCtx: { loadSubject: async () => ({ orgRole: 'owner' }) } });
  const events = [];
  let step = await turn.next();
  for (; !step.done; step = await turn.next()) {
    events.push(step.value);
    seen();
  }
  return { events, newMessages: step.value.newMessages, finishReason: step.value.finishReason };
}

const commands = {
  hello: () => ({ baseUrl, apiKey: API_KEY, toolDefinitions: buildToolDefinitions([echoTool]) }),
  script: ({ steps }) => {
    script = steps;
    requests = [];
    return {};
  },
  taken: async () => ({ requests: await taken() }),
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
