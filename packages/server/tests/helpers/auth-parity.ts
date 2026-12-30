/**
 * WO-1353 (SDD-176): drives `/api/auth/*` of this server and of the gateway with the same requests and keeps,
 * for each side, a transcript with what is random (ids, tokens, signatures, dates) replaced by its order of
 * appearance, so that the two can be compared whole.
 */
import { request } from 'node:http';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { GatewayParity } from './gateway-parity.js';
import { seedUser } from './seed-auth.js';

export const PASSWORD = 'correct-horse-battery-staple';
const COMPARED = ['content-type', 'cache-control', 'pragma', 'location', 'retry-after', 'x-content-type-options', 'referrer-policy', 'content-security-policy', 'strict-transport-security'];

export interface Answer {
  status: number;
  headers: Record<string, string | undefined>;
  cookies: string[];
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface Send {
  method?: string;
  headers?: Record<string, string>;
  /** Sent as JSON, with that content type unless `headers` says another. */
  json?: unknown;
  raw?: string;
  cookie?: string;
  /** A route Node does not serve: asks its better-auth directly, which sends no headers of the server. */
  direct?: boolean;
}

export interface Side {
  name: 'node' | 'rust';
  transcript: unknown[];
  /** `POST /api/auth<path>` by default. The answer goes into the transcript under `label`. */
  send(label: string, path: string, send?: Send): Promise<Answer>;
  user(): Promise<{ id: string; email: string }>;
}

/** `name=value` of the cookies a browser would keep from these `Set-Cookie` lines. */
export function cookiesOf(answer: Answer): string {
  return answer.cookies
    .map((line) => line.split(';')[0]!)
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
}

export function viaNetwork(base: string, method: string, path: string, headers: Record<string, string>, body: string | undefined): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(new URL(base + path), { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) }) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function normalizer(): (value: unknown) => unknown {
  const seen = new Map<string, string>();
  const named = (kind: string, value: string): string => {
    if (!seen.has(value)) seen.set(value, `<${kind}${seen.size}>`);
    return seen.get(value)!;
  };
  return (value) =>
    JSON.parse(
      JSON.stringify(value ?? null)
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<date>')
        .replace(/[0-9a-f-]{36}(@|%40)example\.test/g, (email) => named('email', email.replace('%40', '@')))
        .replace(/'nonce-[^']+'/g, "'nonce-*'")
        .replace(/2fa-[A-Za-z0-9_-]{20}/g, (id) => named('challenge', id))
        .replace(/\.[A-Za-z0-9%]{40,}%3D/g, '.<signature>')
        .replace(/secret=[A-Z2-7]{52}/g, 'secret=<secret>')
        .replace(/"[A-Za-z0-9]{5}-[A-Za-z0-9]{5}"(?!:)/g, '"<code>"')
        .replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, (id) => named('id', id)),
    ) as unknown;
}

/** `network` keeps the addresses of one scenario apart from the rest: both limiters remember for 15 minutes. */
export function side(parity: GatewayParity, name: 'node' | 'rust', network: number): Side {
  const host = new URL(parity.env.publicUrl).host;
  const normalize = normalizer();
  const transcript: unknown[] = [];
  let step = 0;
  return {
    name,
    transcript,
    async user() {
      const seeded = await seedUser(parity.env, parity.pg.appPool, PASSWORD);
      // Signing up leaves a session behind.
      await parity.pg.ownerPool.query(`DELETE FROM "session" WHERE "userId" = $1`, [seeded.id]);
      return seeded;
    },
    async send(label, path, { method = 'POST', headers = {}, json, raw, cookie, direct = false } = {}) {
      step += 1;
      const body = raw ?? (json === undefined ? undefined : JSON.stringify(json));
      // One address per step, the same on both sides: the limits count by address.
      const all: Record<string, string> = {
        host,
        'x-forwarded-for': `10.${network}.0.${step}`,
        'user-agent': 'parity',
        ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
        ...headers,
      };
      let status: number;
      let got: Record<string, string | string[] | number | undefined>;
      let text: string;
      if (name === 'node' && direct) {
        const res = await parity.app.auth!.handler(new Request(`${parity.env.publicUrl}/api/auth${path}`, { method, headers: all, ...(body === undefined ? {} : { body }) }));
        const setCookie = res.headers.getSetCookie();
        [status, got, text] = [res.status, { ...Object.fromEntries(res.headers), ...(setCookie.length ? { 'set-cookie': setCookie } : {}) }, await res.text()];
      } else if (name === 'node') {
        const res = await parity.app.inject({ method: method as 'POST', url: `/api/auth${path}`, headers: all, ...(body === undefined ? {} : { payload: body }) });
        [status, got, text] = [res.statusCode, res.headers, res.body];
      } else {
        const res = await viaNetwork(parity.base, method, `/api/auth${path}`, all, body);
        [status, got, text] = [res.status, res.headers, res.text];
      }
      const answer: Answer = {
        status,
        headers: Object.fromEntries(COMPARED.map((header) => [header, direct && header !== 'content-type' ? undefined : got[header]?.toString()])),
        cookies: [got['set-cookie'] ?? []].flat().map(String),
        body: text && got['content-type']?.toString().startsWith('application/json') ? (JSON.parse(text) as unknown) : text,
      };
      transcript.push(normalize({ label, ...answer }));
      return answer;
    },
  };
}

export interface SmtpSink {
  port: number;
  /** The text part of every mail, decoded. */
  mails: { to: string; subject: string; text: string }[];
  close(): void;
}

const unquote = (text: string): string => Buffer.from(text.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString('utf8');

/** A mail server that takes everything and keeps it: what the gateway sends goes here. */
export async function smtpSink(): Promise<SmtpSink> {
  const mails: SmtpSink['mails'] = [];
  const server = createServer((socket) => {
    let buffer = '';
    let data = false;
    socket.write('220 sink\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        const end = buffer.indexOf(data ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const piece = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (data) {
          const header = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(piece)![1]!.trim();
          const part = /Content-Type: text\/plain[\s\S]*?\r\n\r\n([\s\S]*?)\r\n--/.exec(piece)![1]!;
          mails.push({ to: header('To'), subject: header('Subject'), text: unquote(part).replace(/\r\n/g, '\n').trimEnd() });
          data = false;
          socket.write('250 ok\r\n');
        } else if (/^DATA/i.test(piece)) {
          data = true;
          socket.write('354 go\r\n');
        } else if (/^QUIT/i.test(piece)) {
          socket.end('221 bye\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
    socket.on('error', () => socket.destroy());
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { port: (server.address() as { port: number }).port, mails, close: () => server.close() };
}

export const unknownEmail = (): string => `${randomUUID()}@example.test`;
