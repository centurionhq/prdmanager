/**
 * The `openai` SDK's logger interface, `(message, ...rest)`, over a pino instance, whose signature is
 * `(fields, message)`. Nothing reaches pino with the API key in it, nor with message content or reasoning
 * (SDD-009 §Seguridad y costo).
 */
import type { Logger } from 'openai/client.js';

/** Keys under which a request, a response or a provider error carries what a person or the model wrote. */
const CONTENT_KEYS = new Set(['content', 'reasoning_content', 'reasoningContent', 'messages', 'body', 'prompt', 'input', 'arguments', 'argumentsJson', 'data', 'raw', 'text']);
const OMITTED = '[omitted]';

type Scrub = (text: string) => string;

export function stackFrames(stack: string | undefined): string {
  return (stack ?? '').split('\n').filter((line) => line.startsWith('    at ')).join('\n');
}

function sanitize(value: unknown, scrub: Scrub, ancestors: ReadonlySet<unknown> = new Set()): unknown {
  if (typeof value === 'string') return scrub(value);
  if (value === null || typeof value !== 'object') return value;
  if (ancestors.has(value)) return '[circular]';
  const path = new Set([...ancestors, value]);
  if (value instanceof Error) return sanitizeError(value, scrub, path);
  if (Array.isArray(value)) return value.map((entry) => sanitize(entry, scrub, path));
  return sanitizeRecord(value, scrub, path);
}

function sanitizeRecord(record: object, scrub: Scrub, ancestors: ReadonlySet<unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, CONTENT_KEYS.has(key) ? OMITTED : sanitize(entry, scrub, ancestors)]));
}

/** A copy with the same prototype, so pino's serializer still reports the class, message, stack and cause. */
function sanitizeError(error: Error, scrub: Scrub, ancestors: ReadonlySet<unknown>): Error {
  // A JSON parse error quotes the text it failed on, which here is the model's output.
  const isParseError = error instanceof SyntaxError;
  const message = isParseError ? 'unparseable response (details omitted)' : scrub(error.message);
  const stack = isParseError ? `${error.name}: ${message}\n${stackFrames(error.stack)}` : scrub(error.stack ?? '');
  const hidden = (value: unknown) => ({ value, writable: true, configurable: true });
  const copy = Object.create(Object.getPrototypeOf(error) as object, {
    message: hidden(message),
    stack: hidden(stack),
    ...(error.cause === undefined ? {} : { cause: hidden(sanitize(error.cause, scrub, ancestors)) }),
  }) as Error;
  return Object.assign(copy, sanitizeRecord(error, scrub, ancestors));
}

export function createRedactingLogger(base: Logger, secret: string): Logger {
  const scrub: Scrub = (text) => (secret.length > 0 ? text.split(secret).join('[redacted]') : text);

  function wrap(level: keyof Logger): Logger[keyof Logger] {
    return (message: string, ...rest: unknown[]) => {
      const error = rest.find((entry) => entry instanceof Error);
      // Bare strings and lists are what the SDK passes for raw response text: never logged.
      const details = rest
        .filter((entry) => entry !== error)
        .map((entry) => (typeof entry === 'string' || Array.isArray(entry) ? OMITTED : sanitize(entry, scrub)));
      const fields = { ...(error ? { err: sanitize(error, scrub) } : {}), ...(details.length > 0 ? { details } : {}) };
      // Called on `base`: pino reads its own state from `this`.
      Reflect.apply(base[level], base, [fields, scrub(message)]);
    };
  }

  return { error: wrap('error'), warn: wrap('warn'), info: wrap('info'), debug: wrap('debug') };
}
