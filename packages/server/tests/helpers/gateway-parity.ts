/**
 * WO-1264 (SDD-176): asks this server and the Rust gateway the same and compares the answers. The gateway
 * gets an upstream nobody listens on, so whatever it answers comes from Rust.
 *
 * `npm run test:db` builds the binary and sets `PRDM_GATEWAY_BIN`; run `vitest` directly and these suites
 * are skipped unless it is set.
 *
 *   describe.skipIf(!GATEWAY_BIN)('documents', () => {
 *     let parity: GatewayParity;
 *     beforeAll(async () => { parity = await openGatewayParity(); });
 *     afterAll(() => parity?.close());
 *     test('...', async () => { await parity.same(url, { cookie, status: 200 }); });
 *   });
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { FalkorGraphDatabase } from '@prdm/core';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, testPgConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, type JSONWebKeySet } from 'jose';
import { expect, vi } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import type { LlmClient } from '../../src/agent/llm-client.js';
import { buildServer } from '../../src/build-server.js';
import type { CollabDocuments } from '../../src/collab/collab-documents.js';
import type { ServerEnv } from '../../src/env.js';
import { FakeMailer } from '../../src/mailer.js';
import { seedUser } from './seed-auth.js';
import { buildTestServerEnv } from './test-env.js';

export const GATEWAY_BIN = process.env.PRDM_GATEWAY_BIN;

const PASSWORD = 'correct-horse-battery-staple';
const COMPARED_HEADERS = ['content-type', 'content-disposition', 'content-encoding', 'cache-control', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'strict-transport-security'];

export interface ParityUser {
  id: string;
  cookie: string;
}

export interface GatewayParity {
  pg: PgTestDb;
  app: FastifyInstance;
  env: ServerEnv;
  /** What this server mailed. */
  mailer: FakeMailer;
  graphDb: FalkorGraphDatabase;
  /** The gateway, for requests that only make sense against it. */
  base: string;
  organization(): ReturnType<typeof createOrganizationFixture>;
  project(orgId: string): ReturnType<typeof createProjectFixture>;
  /** A new signed-in member of the organization. */
  user(orgId: string, role?: 'owner' | 'admin' | 'member'): Promise<ParityUser>;
  projectRole(project: { id: string; orgId: string }, userId: string, role: string): Promise<void>;
  /** `GET url` on both: same status (the expected one), headers and body. Returns the parsed body. */
  same(url: string, options: { cookie?: string; status: number }): Promise<unknown>;
  close(): Promise<void>;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

function decompress(body: Buffer, encoding: unknown): Buffer {
  if (encoding === 'br') return brotliDecompressSync(body);
  return encoding === 'gzip' ? gunzipSync(body) : body;
}

/** JSON as a value, so that the order of its keys does not matter; anything else byte by byte. */
function parse(body: Buffer, type: string | undefined): unknown {
  return type?.startsWith('application/json') ? (JSON.parse(body.toString('utf8')) as unknown) : body;
}

function comparable(headers: (name: string) => unknown): Record<string, unknown> {
  // Each response has its own style nonce.
  return Object.fromEntries(COMPARED_HEADERS.map((name) => [name, headers(name)?.toString().replace(/'nonce-[^']+'/, "'nonce-*'")]));
}

/**
 * `model`: both servers have a model configured, so both register the routes of the agent. `falkorPort`: the
 * gateway reaches the graph store through this local port, not directly. `upstream`: this server listens and is
 * the gateway's upstream, for what the gateway forwards. `vars`: more variables for the gateway.
 */
export async function openGatewayParity({ model = false, falkorPort, upstream = false, vars = {}, githubOidcJwks, serverEnv = {}, remoteCollab, llm }: { llm?: LlmClient; model?: boolean; falkorPort?: number; upstream?: boolean; vars?: Record<string, string>; githubOidcJwks?: JSONWebKeySet; serverEnv?: Partial<ServerEnv>; remoteCollab?: CollabDocuments } = {}): Promise<GatewayParity> {
  const pg = await openTestPg();
  const tmpRoot = makeTmpDir();
  const { falkor } = testConfig(tmpRoot);
  const graphDb = FalkorGraphDatabase.connect(falkor);
  const env = buildTestServerEnv({ falkor, ...serverEnv });
  const mailer = new FakeMailer();
  const app = buildServer({ env, pool: pg.appPool, mailer, logger: false, graphDb, ...(remoteCollab ? { remoteCollab } : {}), ...(model ? { llmClient: llm ?? createFakeLlmClient([]) } : {}), ...(githubOidcJwks ? { githubOidcJwks: createLocalJWKSet(githubOidcJwks) } : {}) });
  const upstreamUrl = upstream ? await app.listen({ port: 0, host: '127.0.0.1' }) : 'http://127.0.0.1:1';
  const port = await freePort();
  const gateway = spawn(GATEWAY_BIN!, [], {
    stdio: 'inherit',
    env: {
      PRDM_GATEWAY_LISTEN: `127.0.0.1:${port}`,
      PRDM_GATEWAY_UPSTREAM: upstreamUrl,
      // Only panics and crashes: every refusal under test would otherwise be noise.
      PRDM_GATEWAY_LOG: 'off',
      PRDM_PUBLIC_URL: env.publicUrl,
      PRDM_PREVIEW_URL: env.preview?.url ?? '',
      BETTER_AUTH_SECRET: env.betterAuthSecret,
      DATABASE_URL: testPgConfig().appUrl,
      FALKORDB_HOST: falkor.host,
      PRDM_FALKORDB_PORT: String(falkorPort ?? falkor.port),
      FALKORDB_PASSWORD: falkor.password,
      FALKORDB_GRAPH_NAMESPACE: falkor.namespace ?? '',
      ...(model ? { DEEPSEEK_API_KEY: 'not-a-real-key' } : {}),
      ...vars,
    },
  });
  const base = `http://127.0.0.1:${port}`;
  const host = new URL(env.publicUrl).host;

  async function close(): Promise<void> {
    gateway.kill();
    await app.close();
    await graphDb.close();
    await truncateAll(pg.ownerPool);
    await pg.close();
    removeDir(tmpRoot);
  }

  try {
    // Refused until the gateway listens.
    await vi.waitFor(async () => expect((await fetch(`${base}/_gateway/health`)).status).toBe(200));
  } catch (error) {
    await close();
    throw error;
  }

  return {
    pg,
    app,
    env,
    mailer,
    graphDb,
    base,
    close,
    organization: () => createOrganizationFixture(pg),
    project: (orgId) => createProjectFixture(pg, { orgId }),
    async user(orgId, role = 'member') {
      const seeded = await seedUser(env, pg.appPool, PASSWORD);
      await createMemberFixture(pg, { organizationId: orgId, userId: seeded.id, role });
      const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
      return { id: seeded.id, cookie: [res.headers['set-cookie']].flat()[0]!.split(';')[0]! };
    },
    async projectRole(project, userId, role) {
      await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, userId, project.orgId, role]);
    },
    async same(url, { cookie, status }) {
      const headers: Record<string, string> = { 'accept-encoding': 'br, gzip', ...(cookie ? { cookie } : {}) };
      const node = await app.inject({ method: 'GET', url, headers: { host, ...headers } });
      const rust = await fetch(base + url, { headers });
      expect([url, node.statusCode, rust.status]).toEqual([url, status, status]);
      expect(comparable((name) => rust.headers.get(name) ?? undefined)).toEqual(comparable((name) => node.headers[name]));
      // `fetch` has already decompressed its body; `inject` has not.
      const expected = parse(decompress(node.rawPayload, node.headers['content-encoding']), node.headers['content-type']?.toString());
      const actual = parse(Buffer.from(await rust.arrayBuffer()), rust.headers.get('content-type') ?? undefined);
      expect(actual).toEqual(expected);
      return actual;
    },
  };
}
