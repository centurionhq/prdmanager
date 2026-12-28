/**
 * `DeepSeekClient` contract test (WO-167, SDD-009 §Tests: "DeepSeekClient contra un servidor local que
 * emite chunks SSE estilo OpenAI"). No real network call — a throwaway `node:http` server on 127.0.0.1
 * emits an OpenAI-shaped `text/event-stream` response and this asserts both directions: the *request*
 * DeepSeekClient sends (headers, model, `stream: true`, tool schema translation) and the *events* it
 * derives from the response stream. The real DeepSeek network call is the separate manual verification
 * script required by ADR-006, never this suite.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildLoggerOptions } from '../../../src/logging.js';
import { createDeepSeekClient, DEFAULT_DEEPSEEK_MODEL } from '../../../src/agent/deepseek-client.js';
import { createRedactingLogger } from '../../../src/agent/redacting-logger.js';
import type { LlmEvent, LlmToolDefinition, StreamChatInput } from '../../../src/agent/llm-client.js';

async function collect(events: AsyncIterable<LlmEvent>): Promise<LlmEvent[]> {
  const out: LlmEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

function sseChunk(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const FAKE_API_KEY = 'sk-fake-test-key-should-never-leak';

describe('DeepSeekClient contract (WO-167)', () => {
  let server: Server;
  let baseUrl: string;
  let lastRequest: { headers: IncomingMessage['headers']; body: Record<string, unknown> } | undefined;
  let respond: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

  beforeEach(async () => {
    lastRequest = undefined;
    server = createServer((req, res) => {
      void (async () => {
        const body = await readJsonBody(req);
        lastRequest = { headers: req.headers, body };
        await respond(req, res);
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected a bound TCP address');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const input: StreamChatInput = {
    messages: [
      { role: 'system', content: 'you are an agent' },
      { role: 'user', content: 'edit the doc' },
    ],
    tools: [{ name: 'read_document', description: 'reads it', parameters: { type: 'object', properties: {} } } satisfies LlmToolDefinition],
    maxTokens: 512,
  };

  test('sends the pictures of a user message as image parts', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: [DONE]\n\n');
    };

    await collect(createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl }).streamChat({ ...input, messages: [{ role: 'user', content: 'mirá', images: [{ mediaType: 'image/png', base64: 'QUJD' }] }] }));

    expect(lastRequest?.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'mirá' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] },
    ]);
  });

  test('shapes the request: Authorization bearer, model, stream=true, and tool schema translation', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    await collect(client.streamChat(input));

    expect(lastRequest?.headers.authorization).toBe(`Bearer ${FAKE_API_KEY}`);
    expect(lastRequest?.body.model).toBe(DEFAULT_DEEPSEEK_MODEL);
    expect(lastRequest?.body.stream).toBe(true);
    expect(lastRequest?.body.max_tokens).toBe(512);
    expect(lastRequest?.body.tools).toEqual([
      { type: 'function', function: { name: 'read_document', description: 'reads it', parameters: { type: 'object', properties: {} } } },
    ]);
    expect(lastRequest?.body.messages).toEqual([
      { role: 'system', content: 'you are an agent' },
      { role: 'user', content: 'edit the doc' },
    ]);
  });

  test('uses a custom model name from options', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: [DONE]\n\n');
      res.end();
    };
    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl, model: 'deepseek-custom' });
    await collect(client.streamChat(input));
    expect(lastRequest?.body.model).toBe('deepseek-custom');
  });

  test('streams token events from content deltas, then usage, then done', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'Hel' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: null }] });
      sseChunk(res, {
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));

    expect(events).toEqual([
      { type: 'token', text: 'Hel' },
      { type: 'token', text: 'lo' },
      { type: 'usage', promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  test('WO-510 (SDD-043/FB-024): invocation markup arriving as content is suppressed, keeping the prose before it', async () => {
    // Verbatim shape observed in production after WO-488's tool-free final call: the model could not
    // reach the structured channel, so it wrote DeepSeek's own syntax into `content` and the panel
    // rendered it as text.
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'Esto es lo que averigüé. ' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: { content: '<\uff5c\uff5cDSML\uff5c\uff5c invoke name="get_node">' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'PRD-019</\uff5c\uff5cDSML\uff5c\uff5c invoke>' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));
    const text = events.filter((e) => e.type === 'token').map((e) => (e as { text: string }).text).join('');

    expect(text).toBe('Esto es lo que averigüé. ');
    expect(text).not.toContain('DSML');
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'stop' });
  });

  test('WO-510: a sentinel split across two deltas is still caught before any of it is emitted', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'respuesta<' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: { content: '\uff5c\uff5cDSML\uff5c\uff5c calls>' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const text = (await collect(client.streamChat(input))).filter((e) => e.type === 'token').map((e) => (e as { text: string }).text).join('');

    // The lone `<` that ended the first delta must not leak either: it was a possible sentinel start.
    expect(text).toBe('respuesta');
  });

  test('WO-510: ordinary text is forwarded unchanged, including a trailing angle bracket', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'usá <Button> acá' }, finish_reason: null }] });
      sseChunk(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const text = (await collect(client.streamChat(input))).filter((e) => e.type === 'token').map((e) => (e as { text: string }).text).join('');

    expect(text).toBe('usá <Button> acá');
  });

  test('accumulates a streamed tool call across chunks by index and emits it once complete', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, {
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_document', arguments: '{"pa' } }] }, finish_reason: null }],
      });
      sseChunk(res, {
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] }, finish_reason: 'tool_calls' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));

    expect(events).toEqual([
      { type: 'tool_call', toolCall: { id: 'call_1', name: 'read_document', argumentsJson: '{"path":"a"}' } },
      { type: 'done', finishReason: 'tool_calls' },
    ]);
  });

  test('maps any SDK/transport failure to a fixed llm_error event, never the raw error', async () => {
    respond = (_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'upstream exploded', request_id: 'req_super_secret_123' } }));
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('error');
    if (events[0]?.type === 'error') {
      expect(events[0].code).toBe('llm_error');
      expect(events[0].message).not.toContain('upstream exploded');
      expect(events[0].message).not.toContain('req_super_secret_123');
      expect(events[0].message).toBe('El modelo de lenguaje no está disponible en este momento. Probá de nuevo en unos minutos.');
    }
  });

  test('says the model account has no balance when the provider answers 402, without its detail', async () => {
    respond = (_req, res) => {
      res.writeHead(402, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Insufficient Balance', request_id: 'req_super_secret_123' } }));
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));

    expect(events).toEqual([{ type: 'error', code: 'llm_error', message: 'La cuenta del modelo no tiene saldo. Avisale a quien administra la plataforma para que la recargue.' }]);
  });

  test('a provider failure reaches a real pino logger with its error, and the stream still ends cleanly', async () => {
    respond = (_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `upstream exploded for ${FAKE_API_KEY}` } }));
    };
    const { base, lines } = realPino();
    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl, logger: createRedactingLogger(base, FAKE_API_KEY) });
    const events = await collect(client.streamChat(input));

    expect(events.map((e) => e.type)).toEqual(['error']);
    const output = lines.join('');
    expect(output).toContain('deepseek streamChat failed');
    expect(output).toContain('upstream exploded');
    expect(output).not.toContain(FAKE_API_KEY);
    expect(output).not.toContain('edit the doc');
  });

  test('a malformed stream chunk never puts the model output in the log', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"PRIVATE-WORDS"\n\n');
      res.end();
    };
    const { base, lines } = realPino();
    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl, logger: createRedactingLogger(base, FAKE_API_KEY) });
    await collect(client.streamChat(input));

    expect(lines.join('')).toContain('SyntaxError');
    expect(lines.join('')).not.toContain('PRIVATE-WORDS');
  });

  test('the API key never appears in any emitted event, even on error', async () => {
    respond = (_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `bad key ${FAKE_API_KEY}` } }));
    };
    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));
    expect(JSON.stringify(events)).not.toContain(FAKE_API_KEY);
  });

  test('an already-aborted signal short-circuits without making the model finish', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'late' }, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    };
    const controller = new AbortController();
    controller.abort();
    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat({ ...input, signal: controller.signal }));
    expect(events).toEqual([{ type: 'done', finishReason: 'aborted' }]);
  });

  test('WO-970 (ADR-015): the default model is the current name', () => {
    expect(DEFAULT_DEEPSEEK_MODEL).toBe('deepseek-flash');
  });

  test('WO-970: an assistant turn goes back with its reasoning_content, and the call sets the reasoning effort', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    await collect(
      client.streamChat({
        ...input,
        reasoningEffort: 'none',
        messages: [
          { role: 'user', content: 'read it' },
          { role: 'assistant', content: '', reasoningContent: 'I should read first', toolCalls: [{ id: 'c1', name: 'read_document', argumentsJson: '{}' }] },
          { role: 'tool', content: 'body', toolCallId: 'c1', name: 'read_document' },
        ],
      }),
    );

    expect(lastRequest?.body.reasoning_effort).toBe('none');
    expect((lastRequest?.body.messages as Record<string, unknown>[])[1]).toMatchObject({ role: 'assistant', reasoning_content: 'I should read first' });
  });

  test('WO-970: without an effort none is sent, and reasoning text and the token breakdown come back', async () => {
    respond = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      sseChunk(res, { choices: [{ index: 0, delta: { reasoning_content: 'thinking' } }] });
      sseChunk(res, { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] });
      sseChunk(res, {
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 20,
          total_tokens: 120,
          prompt_cache_hit_tokens: 60,
          prompt_cache_miss_tokens: 40,
          completion_tokens_details: { reasoning_tokens: 12 },
        },
      });
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const client = createDeepSeekClient({ apiKey: FAKE_API_KEY, baseUrl });
    const events = await collect(client.streamChat(input));

    expect(lastRequest?.body).not.toHaveProperty('reasoning_effort');
    expect(events).toContainEqual({ type: 'reasoning', chars: 8, text: 'thinking' });
    expect(events).toContainEqual({ type: 'usage', promptTokens: 100, completionTokens: 20, totalTokens: 120, cacheHitTokens: 60, cacheMissTokens: 40, reasoningTokens: 12 });
  });
});

describe('createRedactingLogger (WO-167 / WO-175 secret-in-logs guard)', () => {
  test('calls pino bound, at every level', () => {
    const { base, lines } = realPino();
    const logger = createRedactingLogger(base, FAKE_API_KEY);
    logger.error('e');
    logger.warn('w');
    logger.info('i');
    logger.debug('d');
    expect(lines.map((line) => JSON.parse(line).msg)).toEqual(['e', 'w', 'i', 'd']);
  });

  test('replaces every occurrence of the secret in logged messages and args', () => {
    const { base, lines } = realPino();
    createRedactingLogger(base, FAKE_API_KEY).warn(`request failed using ${FAKE_API_KEY}`, { detail: `also has ${FAKE_API_KEY} inside` });

    const [line] = lines.map((entry) => JSON.parse(entry));
    expect(line.msg).toBe('request failed using [redacted]');
    expect(line.details).toEqual([{ detail: 'also has [redacted] inside' }]);
  });

  test('logs an Error through pino, redacting its message, stack, cause and own properties', () => {
    const { base, lines } = realPino();
    const cause = new Error(`socket closed for ${FAKE_API_KEY}`);
    const error = Object.assign(new TypeError(`fetch failed with ${FAKE_API_KEY}`, { cause }), { status: 401, headers: { authorization: 'Bearer other' } });
    createRedactingLogger(base, FAKE_API_KEY).error('call failed', error);

    const output = lines.join('');
    const line = JSON.parse(output);
    expect(line.msg).toBe('call failed');
    expect(line.err.type).toBe('TypeError');
    expect(line.err.message).toContain('fetch failed with [redacted]');
    expect(line.err.message).toContain('socket closed for [redacted]');
    expect(line.err.stack).toContain('caused by');
    expect(line.err.status).toBe(401);
    expect(output).not.toContain(FAKE_API_KEY);
    expect(output).not.toContain('Bearer other');
  });

  test('never logs message content or reasoning, nested or as a raw string argument', () => {
    const { base, lines } = realPino();
    const error = Object.assign(new Error('rejected'), { error: { messages: [{ content: 'SECRET-A' }], reasoning_content: 'SECRET-B' } });
    const logger = createRedactingLogger(base, FAKE_API_KEY);
    logger.error('failed', error, { body: { prompt: 'SECRET-C' }, content: 'SECRET-D', reasoningContent: 'SECRET-E', status: 400 });
    logger.error('From chunk:', 'SECRET-F', ['data: SECRET-G']);

    const output = lines.join('');
    expect(output).not.toMatch(/SECRET-[A-G]/);
    expect(output).toContain('400');
  });
});

function realPino(): { base: pino.Logger; lines: string[] } {
  const lines: string[] = [];
  const base = pino(buildLoggerOptions({ level: 'debug' }), { write: (line: string) => void lines.push(line) });
  return { base, lines };
}
