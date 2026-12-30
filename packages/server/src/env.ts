/**
 * Server environment schema (SDD-006 §Autenticación / §Cabeceras, WO-091): the *only* place
 * `process.env` is parsed and validated. `main.ts` calls `resolveServerEnv(process.env)` exactly
 * once and threads the resulting `ServerEnv` through `buildServer(deps)`; nothing else in this
 * package reads `process.env` directly.
 */
import type { FalkorConfig } from '@prdm/core';
import { z } from 'zod';
import { isDocumentReviewEnabled } from './agent/review-document.js';

export type NodeEnv = 'development' | 'test' | 'production';

export const DEFAULT_SERVER_HOST = '127.0.0.1';
export const DEFAULT_SERVER_PORT = 4601;
/** ADR-013 D1: the preview listener, another origin than the app's. */
export const DEFAULT_PREVIEW_PORT = 4602;

/** Thrown by `resolveServerEnv` with every failing field's path and message, never the offending value. */
export class ServerEnvError extends Error {
  constructor(issues: readonly { path: readonly PropertyKey[]; message: string }[]) {
    const details = issues.map((issue) => `  - ${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`).join('\n');
    super(`invalid server environment:\n${details}`);
    this.name = 'ServerEnvError';
  }
}

function isValidPort(value: string): boolean {
  const port = Number.parseInt(value, 10);
  return Number.isInteger(port) && port >= 1 && port <= 65535 && String(port) === value.trim();
}

const portStringSchema = z
  .string()
  .default(String(DEFAULT_SERVER_PORT))
  .refine(isValidPort, { message: 'PRDM_SERVER_PORT must be an integer between 1 and 65535' });

const trustedOriginsSchema = z
  .string()
  .min(1, 'PRDM_TRUSTED_ORIGINS is required')
  .transform((value, ctx) => {
    const origins = value
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0);
    if (origins.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'PRDM_TRUSTED_ORIGINS must list at least one origin' });
      return z.NEVER;
    }
    for (const origin of origins) {
      if (origin.includes('*')) {
        ctx.addIssue({ code: 'custom', message: `PRDM_TRUSTED_ORIGINS must not contain wildcards ("${origin}")` });
        return z.NEVER;
      }
      const parsed = z.string().url().safeParse(origin);
      if (!parsed.success) {
        ctx.addIssue({ code: 'custom', message: `PRDM_TRUSTED_ORIGINS entry "${origin}" is not a valid absolute URL` });
        return z.NEVER;
      }
    }
    return origins;
  });

/** An http(s) origin and nothing else: it goes into the app's CSP as it is. */
const previewOriginSchema = z.string().transform((value, ctx) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.href !== `${url.origin}/`) {
    ctx.addIssue({ code: 'custom', message: 'PRDM_PREVIEW_URL must be an http(s) origin, without a path' });
    return z.NEVER;
  }
  return url.origin;
});

function isPositiveInteger(value: string): boolean {
  return /^\d+$/.test(value.trim()) && Number.parseInt(value, 10) > 0;
}

/** SDD-008 §"Servidor de tiempo real": `@fastify/websocket`'s own `maxPayload` (forwarded to `ws`,
 * confirmed by `packages/server/tests/learning/hocuspocus-fastify.test.ts`) for the `/collab` upgrade —
 * an oversized frame closes the raw socket with code 1009 before any Hocuspocus/Yjs framing runs. */
const collabMaxPayloadBytesSchema = z
  .string()
  .default('1048576')
  .refine(isPositiveInteger, { message: 'PRDM_COLLAB_MAX_PAYLOAD_BYTES must be a positive integer' });

/** SDD-008 §"Servidor de tiempo real": the six numeric limits, all configurable, all defaulting to the
 * SDD's own documented values (WO-152). */
function positiveIntegerSchema(defaultValue: number, envName: string) {
  return z
    .string()
    .default(String(defaultValue))
    .refine(isPositiveInteger, { message: `${envName} must be a positive integer` });
}

const collabMaxRenderedBytesSchema = positiveIntegerSchema(512 * 1024, 'PRDM_COLLAB_MAX_RENDERED_BYTES');
const collabMaxEncodedStateBytesSchema = positiveIntegerSchema(20 * 1024 * 1024, 'PRDM_COLLAB_MAX_ENCODED_STATE_BYTES');
// WO-246 (performance review, MEDIUM): the same Postgres pool serves both HTTP request handling and every
// live Hocuspocus document's persistence (onLoadDocument/onStoreDocument) — under enough concurrent collab
// sessions the fixed default of 10 (packages/db's own `createPool` fallback) can starve ordinary HTTP
// handlers of a connection. Configurable so a deployment can size it to its real collab concurrency
// (`PRDM_COLLAB_MAX_CONNECTIONS_PER_USER`/`_PER_DOCUMENT` above, which cap *WebSocket* connections, not
// Postgres ones) without a code change.
const databaseMaxConnectionsSchema = positiveIntegerSchema(20, 'PRDM_DATABASE_MAX_CONNECTIONS');
const collabMaxConnectionsPerUserSchema = positiveIntegerSchema(20, 'PRDM_COLLAB_MAX_CONNECTIONS_PER_USER');
const collabMaxConnectionsPerDocumentSchema = positiveIntegerSchema(50, 'PRDM_COLLAB_MAX_CONNECTIONS_PER_DOCUMENT');
const collabMaxUpdatesPerSecPerUserSchema = positiveIntegerSchema(30, 'PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_USER');
const collabMaxUpdatesPerSecPerDocumentSchema = positiveIntegerSchema(100, 'PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_DOCUMENT');

const trustProxySchema = z
  .enum(['0', '1'])
  .optional()
  .default('0')
  .transform((value) => value === '1');

const betterAuthSecretSchema = z.string().refine((value) => Buffer.byteLength(value, 'utf8') >= 32, {
  message: 'BETTER_AUTH_SECRET must be at least 32 bytes',
});

const databaseUrlSchema = z.string().min(1, 'DATABASE_URL is required').refine(
  (value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'postgres:' || url.protocol === 'postgresql:';
    } catch {
      return false;
    }
  },
  { message: 'DATABASE_URL must be a valid postgres:// connection string' },
);

/** The internal API carries the secret and whole documents in clear: this machine only. */
const collabInternalUrlSchema = z
  .string()
  .default('http://127.0.0.1:4613')
  .refine((value) => /^http:\/\/(127\.0\.0\.1|\[::1\]):\d{1,5}\/?$/.test(value), { message: 'PRDM_COLLAB_INTERNAL_URL must be http://<loopback ip>:<port>' });

const rawServerEnvSchema = z.object({
  NODE_ENV: z.string().optional(),
  PRDM_SERVER_PORT: portStringSchema,
  PRDM_PUBLIC_URL: z.string().url('PRDM_PUBLIC_URL must be a valid absolute URL'),
  BETTER_AUTH_SECRET: betterAuthSecretSchema,
  DATABASE_URL: databaseUrlSchema,
  PRDM_DATABASE_MAX_CONNECTIONS: databaseMaxConnectionsSchema,
  PRDM_TRUSTED_ORIGINS: trustedOriginsSchema,
  // ADR-013: the public origin designs are previewed from. Unset, previews are off.
  PRDM_PREVIEW_URL: previewOriginSchema.optional(),
  PRDM_PREVIEW_PORT: z.string().default(String(DEFAULT_PREVIEW_PORT)).refine(isValidPort, { message: 'PRDM_PREVIEW_PORT must be an integer between 1 and 65535' }),
  PRDM_TRUST_PROXY: trustProxySchema,
  // PRD-050: where `prdm-collab` is, and the secret it shares; only used while Rust owns the collaboration.
  PRDM_COLLAB_INTERNAL_URL: collabInternalUrlSchema,
  PRDM_COLLAB_INTERNAL_SECRET: z.string().min(32, 'PRDM_COLLAB_INTERNAL_SECRET must be at least 32 characters').optional(),
  PRDM_COLLAB_MAX_PAYLOAD_BYTES: collabMaxPayloadBytesSchema,
  PRDM_COLLAB_MAX_RENDERED_BYTES: collabMaxRenderedBytesSchema,
  PRDM_COLLAB_MAX_ENCODED_STATE_BYTES: collabMaxEncodedStateBytesSchema,
  PRDM_COLLAB_MAX_CONNECTIONS_PER_USER: collabMaxConnectionsPerUserSchema,
  PRDM_COLLAB_MAX_CONNECTIONS_PER_DOCUMENT: collabMaxConnectionsPerDocumentSchema,
  PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_USER: collabMaxUpdatesPerSecPerUserSchema,
  PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_DOCUMENT: collabMaxUpdatesPerSecPerDocumentSchema,
  SMTP_HOST: z.string().min(1, 'SMTP_HOST is required'),
  SMTP_PORT: z.string().regex(/^\d+$/, 'SMTP_PORT must be a numeric string').transform((value) => Number.parseInt(value, 10)),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().min(1, 'SMTP_FROM is required'),
  SMTP_SECURE: z.enum(['0', '1']).optional().default('0').transform((value) => value === '1'),
  DEEPSEEK_API_KEY: z.string().min(1).optional(),
  DEEPSEEK_BASE_URL: z.string().url().optional(),
  DEEPSEEK_MODEL: z.string().min(1).optional(),
  // SDD-009 §Seguridad y costo: per-organization/global daily token quotas and per-user rate limit for
  // the agent (WO-175) — all optional with SDD-documented-shape defaults so existing deployments/tests
  // that never configure the agent keep working unchanged.
  // ADR-012 D13: chat and design have separate daily quotas and per-turn reservations. Provisional values
  // until the design spike measures real usage.
  PRDM_AGENT_DAILY_TOKENS_PER_ORG: positiveIntegerSchema(600_000, 'PRDM_AGENT_DAILY_TOKENS_PER_ORG'),
  PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG: positiveIntegerSchema(1_000_000, 'PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG'),
  PRDM_AGENT_CHAT_RESERVATION_TOKENS: positiveIntegerSchema(160_000, 'PRDM_AGENT_CHAT_RESERVATION_TOKENS'),
  PRDM_AGENT_DESIGN_RESERVATION_TOKENS: positiveIntegerSchema(250_000, 'PRDM_AGENT_DESIGN_RESERVATION_TOKENS'),
  // SDD-141: design generation jobs per organization and day, and how many run at once on this server.
  PRDM_DESIGN_JOBS_PER_DAY: positiveIntegerSchema(20, 'PRDM_DESIGN_JOBS_PER_DAY'),
  PRDM_DESIGN_JOB_CONCURRENCY: positiveIntegerSchema(1, 'PRDM_DESIGN_JOB_CONCURRENCY'),
  // WO-1360: the job lanes the Rust server runs (`design`, `export`, `video`); this process leaves them alone.
  PRDM_RUST_JOB_LANES: z
    .string()
    .optional()
    .default('')
    .refine((value) => list(value).every((lane) => ['design', 'export', 'video'].includes(lane)), 'PRDM_RUST_JOB_LANES takes design, export and video'),
  // PRD-046 R4.7: a reviewer scores each generated design and sends what it finds back. On unless `off`.
  PRDM_DESIGN_CRITIQUE: z.enum(['on', 'off']).optional().default('on'),
  PRDM_DESIGN_CRITIQUE_ROUNDS: z.enum(['1', '2', '3']).optional().default('2'),
  PRDM_DESIGN_CRITIQUE_TOKENS: positiveIntegerSchema(200_000, 'PRDM_DESIGN_CRITIQUE_TOKENS'),
  // SDD-165: the reviewer sees the screen, drawn by an isolated headless Chromium. On unless `off`.
  PRDM_DESIGN_RENDERER: z.enum(['on', 'off']).optional().default('on'),
  PRDM_DESIGN_RENDERER_BROWSER: z.string().min(1).optional(),
  // SDD-155 (R6.11): `off` never draws designs; on, only where the machine can isolate the browser.
  PRDM_RENDERER: z.enum(['on', 'off']).optional().default('on'),
  // SDD-155 (R18.5): the hosts imports may connect to; `*` is any public one. Empty, the default, means nothing
  // goes out. Inbound connections are not affected.
  PRDM_IMPORT_ALLOWED_HOSTS: z.string().optional().default(''),
  PRDM_IMPORT_GITHUB_TOKEN: z.string().min(1).optional(),
  PRDM_IMPORT_FIGMA_TOKEN: z.string().min(1).optional(),
  /** The organizations (slugs) whose imports may use those tokens. */
  PRDM_IMPORT_CREDENTIAL_ORGS: z.string().optional().default(''),
  // SDD-156 (R18.4): where connectors may read from, and the key their credentials are kept with. Without
  // hosts no connector goes out; without the key no credential can be saved or used.
  PRDM_CONNECTOR_ALLOWED_HOSTS: z.string().optional().default(''),
  PRDM_CONNECTOR_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'PRDM_CONNECTOR_KEY must be 32 bytes in hexadecimal')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  PRDM_AGENT_DAILY_TOKENS_GLOBAL: positiveIntegerSchema(2_000_000, 'PRDM_AGENT_DAILY_TOKENS_GLOBAL'),
  PRDM_AGENT_RPM_PER_USER: positiveIntegerSchema(10, 'PRDM_AGENT_RPM_PER_USER'),
  // WO-1111 (ADR-015 H4): `1` adds a reviewer to Construir's writing turns. Off by default.
  PRDM_AGENT_DOCUMENT_REVIEW: z.string().optional(),
  // SDD-007 "PgProjectEngine" (WO-137): the graph store every project's outbox projection writes to.
  // Unlike the CLI's `loadConfig` (`assertLocalFalkor`), the server has no "accidentally overwrote my
  // local dev graph" risk to guard against — it is always expected to reach a real, possibly remote,
  // operator-configured instance.
  // PRD-050: `ported` switches off the routes the Rust gateway serves (`./node-off.ts`).
  PRDM_NODE_OFF: z.enum(['', 'ported']).optional(),
  // The gateway's own switch (`scripts/collab-cutover.sh livedoc` sets it on both units).
  PRDM_GATEWAY_LIVEDOC: z.enum(['', '0', '1']).optional(),
  FALKORDB_HOST: z.string().min(1).optional().default('127.0.0.1'),
  PRDM_FALKORDB_PORT: positiveIntegerSchema(6379, 'PRDM_FALKORDB_PORT'),
  FALKORDB_PASSWORD: z.string().min(1, 'FALKORDB_PASSWORD is required'),
}).superRefine((data, ctx) => {
  // A preview on the app's own origin would put a design next to the session (ADR-013 D2).
  if (data.PRDM_PREVIEW_URL) {
    const taken = [data.PRDM_PUBLIC_URL, ...data.PRDM_TRUSTED_ORIGINS].map((url) => new URL(url).origin);
    if (taken.includes(data.PRDM_PREVIEW_URL)) ctx.addIssue({ code: 'custom', path: ['PRDM_PREVIEW_URL'], message: 'PRDM_PREVIEW_URL must be an origin of its own' });
    if (Number(data.PRDM_PREVIEW_PORT) === Number(data.PRDM_SERVER_PORT)) ctx.addIssue({ code: 'custom', path: ['PRDM_PREVIEW_PORT'], message: 'PRDM_PREVIEW_PORT must differ from PRDM_SERVER_PORT' });
  }
  // A reservation above a daily limit would make every turn of that kind be refused.
  for (const [reservation, limits] of [
    ['PRDM_AGENT_CHAT_RESERVATION_TOKENS', ['PRDM_AGENT_DAILY_TOKENS_PER_ORG', 'PRDM_AGENT_DAILY_TOKENS_GLOBAL']],
    ['PRDM_AGENT_DESIGN_RESERVATION_TOKENS', ['PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG', 'PRDM_AGENT_DAILY_TOKENS_GLOBAL']],
  ] as const) {
    for (const limit of limits) {
      if (Number(data[reservation]) > Number(data[limit])) ctx.addIssue({ code: 'custom', path: [reservation], message: `${reservation} must not exceed ${limit}` });
    }
  }
});

export interface SmtpEnv {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export interface DeepSeekEnv {
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

/** SDD-009 §Seguridad y costo (WO-175): quotas/rate limit, always present (SDD-documented defaults apply
 * even when the agent itself is disabled — `deepseek` being unset already gates whether it can ever run). */
export interface AgentQuotaEnv {
  /** The chat bucket's daily limit per organization. */
  dailyTokensPerOrg: number;
  dailyDesignTokensPerOrg: number;
  dailyTokensGlobal: number;
  rpmPerUser: number;
  /** Tokens reserved before a turn of each kind runs; the chat one is also the turn's ceiling. */
  reservationTokens: { chat: number; design: number };
}

/** SDD-008 §"Servidor de tiempo real" (WO-152): the six numeric limits, one struct so callers never
 * have to thread six separate scalars through. */
export interface CollabLimitsEnv {
  maxRenderedBytes: number;
  maxEncodedStateBytes: number;
  maxConnectionsPerUser: number;
  maxConnectionsPerDocument: number;
  maxUpdatesPerSecPerUser: number;
  maxUpdatesPerSecPerDocument: number;
}

export interface ServerEnv {
  nodeEnv: NodeEnv;
  serverPort: number;
  publicUrl: string;
  betterAuthSecret: string;
  databaseUrl: string;
  databaseMaxConnections: number;
  trustedOrigins: string[];
  designJobs: { perDay: number; concurrency: number };
  /** The job lanes this process does not run; absent, it runs them all. */
  rustJobLanes?: string[];
  /** Absent while generated designs are not reviewed. */
  designCritique?: { maxRounds: number; maxTokens: number };
  /** Absent while screens are not drawn for the reviewer. No path: the browser Playwright installed. */
  designRenderer?: { browserPath?: string };
  /** Absent, nothing is imported from the network. */
  imports?: { allowedHosts: string[]; githubToken?: string; figmaToken?: string; credentialOrgs: string[] };
  /** Data connectors (SDD-156). No hosts, the default: nothing is read from outside. No key: no credentials. */
  connectors?: { allowedHosts: string[]; key?: string };
  /** `false` switches the isolated renderer off. */
  renderer?: boolean;
  /** Absent while designs cannot be previewed. */
  preview?: { url: string; port: number };
  trustProxy: boolean;
  /** `PRDM_NODE_OFF=ported`: what the Rust gateway serves answers 501 here. */
  nodeOff?: boolean;
  /** `PRDM_GATEWAY_LIVEDOC=1`: the gateway serves the routes of the live document too. */
  gatewayLiveDoc?: boolean;
  collabMaxPayloadBytes: number;
  /** Absent without the secret of `prdm-collab`'s internal API. */
  collabInternal?: { url: string; secret: string };
  collabLimits: CollabLimitsEnv;
  smtp: SmtpEnv;
  deepseek?: DeepSeekEnv;
  agentQuotas: AgentQuotaEnv;
  documentReview?: boolean;
  falkor: FalkorConfig;
}

const list = (value: string): string[] => value.split(',').map((item) => item.trim()).filter(Boolean);

function resolveNodeEnv(value: string | undefined): NodeEnv {
  return value === 'production' ? 'production' : value === 'test' ? 'test' : 'development';
}

/**
 * Parses and validates every variable this server needs from `env` (normally `process.env`),
 * throwing a single `ServerEnvError` that lists every failing field if any are missing or malformed.
 * Never logs or embeds the raw `env` object in the thrown error.
 */
export function resolveServerEnv(env: NodeJS.ProcessEnv): ServerEnv {
  const parsed = rawServerEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ServerEnvError(parsed.error.issues);
  }
  const data = parsed.data;
  const deepseek: DeepSeekEnv | undefined = data.DEEPSEEK_API_KEY
    ? { apiKey: data.DEEPSEEK_API_KEY, baseUrl: data.DEEPSEEK_BASE_URL, model: data.DEEPSEEK_MODEL }
    : undefined;
  return {
    nodeEnv: resolveNodeEnv(data.NODE_ENV),
    serverPort: Number.parseInt(data.PRDM_SERVER_PORT, 10),
    publicUrl: data.PRDM_PUBLIC_URL,
    betterAuthSecret: data.BETTER_AUTH_SECRET,
    databaseUrl: data.DATABASE_URL,
    databaseMaxConnections: Number.parseInt(data.PRDM_DATABASE_MAX_CONNECTIONS, 10),
    trustedOrigins: data.PRDM_TRUSTED_ORIGINS,
    designJobs: { perDay: Number.parseInt(data.PRDM_DESIGN_JOBS_PER_DAY, 10), concurrency: Number.parseInt(data.PRDM_DESIGN_JOB_CONCURRENCY, 10) },
    rustJobLanes: data.PRDM_RUST_JOB_LANES ? list(data.PRDM_RUST_JOB_LANES) : undefined,
    designCritique:
      data.PRDM_DESIGN_CRITIQUE === 'on' ? { maxRounds: Number.parseInt(data.PRDM_DESIGN_CRITIQUE_ROUNDS, 10), maxTokens: Number.parseInt(data.PRDM_DESIGN_CRITIQUE_TOKENS, 10) } : undefined,
    designRenderer: data.PRDM_DESIGN_RENDERER === 'on' ? { browserPath: data.PRDM_DESIGN_RENDERER_BROWSER } : undefined,
    preview: data.PRDM_PREVIEW_URL ? { url: data.PRDM_PREVIEW_URL, port: Number.parseInt(data.PRDM_PREVIEW_PORT, 10) } : undefined,
    renderer: data.PRDM_RENDERER === 'on',
    imports: {
      allowedHosts: list(data.PRDM_IMPORT_ALLOWED_HOSTS),
      githubToken: data.PRDM_IMPORT_GITHUB_TOKEN,
      figmaToken: data.PRDM_IMPORT_FIGMA_TOKEN,
      credentialOrgs: list(data.PRDM_IMPORT_CREDENTIAL_ORGS),
    },
    connectors: { allowedHosts: list(data.PRDM_CONNECTOR_ALLOWED_HOSTS), key: data.PRDM_CONNECTOR_KEY },
    trustProxy: data.PRDM_TRUST_PROXY,
    nodeOff: data.PRDM_NODE_OFF === 'ported',
    gatewayLiveDoc: data.PRDM_GATEWAY_LIVEDOC === '1',
    collabInternal: data.PRDM_COLLAB_INTERNAL_SECRET ? { url: data.PRDM_COLLAB_INTERNAL_URL, secret: data.PRDM_COLLAB_INTERNAL_SECRET } : undefined,
    collabMaxPayloadBytes: Number.parseInt(data.PRDM_COLLAB_MAX_PAYLOAD_BYTES, 10),
    collabLimits: {
      maxRenderedBytes: Number.parseInt(data.PRDM_COLLAB_MAX_RENDERED_BYTES, 10),
      maxEncodedStateBytes: Number.parseInt(data.PRDM_COLLAB_MAX_ENCODED_STATE_BYTES, 10),
      maxConnectionsPerUser: Number.parseInt(data.PRDM_COLLAB_MAX_CONNECTIONS_PER_USER, 10),
      maxConnectionsPerDocument: Number.parseInt(data.PRDM_COLLAB_MAX_CONNECTIONS_PER_DOCUMENT, 10),
      maxUpdatesPerSecPerUser: Number.parseInt(data.PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_USER, 10),
      maxUpdatesPerSecPerDocument: Number.parseInt(data.PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_DOCUMENT, 10),
    },
    smtp: {
      host: data.SMTP_HOST,
      port: data.SMTP_PORT,
      secure: data.SMTP_SECURE,
      user: data.SMTP_USER,
      pass: data.SMTP_PASS,
      from: data.SMTP_FROM,
    },
    deepseek,
    documentReview: isDocumentReviewEnabled(env),
    agentQuotas: {
      dailyTokensPerOrg: Number.parseInt(data.PRDM_AGENT_DAILY_TOKENS_PER_ORG, 10),
      dailyTokensGlobal: Number.parseInt(data.PRDM_AGENT_DAILY_TOKENS_GLOBAL, 10),
      rpmPerUser: Number.parseInt(data.PRDM_AGENT_RPM_PER_USER, 10),
      dailyDesignTokensPerOrg: Number.parseInt(data.PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG, 10),
      reservationTokens: {
        chat: Number.parseInt(data.PRDM_AGENT_CHAT_RESERVATION_TOKENS, 10),
        design: Number.parseInt(data.PRDM_AGENT_DESIGN_RESERVATION_TOKENS, 10),
      },
    },
    falkor: { host: data.FALKORDB_HOST, port: Number.parseInt(data.PRDM_FALKORDB_PORT, 10), password: data.FALKORDB_PASSWORD },
  };
}
