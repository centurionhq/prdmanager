/** WO-853: read-only git smart-HTTP at `/plugins/centurion.git`, against a real listening server. */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import rateLimitPlugin from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { installRouteAccessRegistry, type RouteRegistry } from '../../src/access/route-registry.js';
import { PLUGIN_GIT_PATH, registerPluginGitRoutes } from '../../src/api/plugin-git.js';
import { setErrorHandler } from '../../src/errors.js';
import { buildPluginRepo } from '../../src/plugins/build-plugin-repo.js';
import { createKeyedRateLimiter } from '../../src/rate-limit/keyed-rate-limit.js';
import { createPluginsFixture, git, PLUGIN_JSON_PATH, tempDir } from '../helpers/plugin-fixture.js';

const UPLOAD_PACK = `${PLUGIN_GIT_PATH}/git-upload-pack`;
const UPLOAD_PACK_TYPE = 'application/x-git-upload-pack-request';

const created: string[] = [];
const apps: FastifyInstance[] = [];
let repoDir: string;
let commit: string;
let registry: RouteRegistry;
let baseUrl: string;

async function startServer(max = 1000): Promise<{ baseUrl: string; registry: RouteRegistry }> {
  const app = Fastify({ logger: false });
  apps.push(app);
  const routes = installRouteAccessRegistry(app);
  await app.register(rateLimitPlugin, { global: false });
  registerPluginGitRoutes(app, { repoDir, rateLimiter: createKeyedRateLimiter(app, { max, timeWindowMs: 60_000 }) });
  setErrorHandler(app);
  return { baseUrl: await app.listen({ host: '127.0.0.1', port: 0 }), registry: routes };
}

function pkt(line: string): string {
  return (line.length + 4).toString(16).padStart(4, '0') + line;
}

const LS_REFS = `${pkt('command=ls-refs\n')}0001${pkt('ref-prefix refs/heads/\n')}0000`;

function post(body: BodyInit, headers: Record<string, string> = {}, url = `${baseUrl}${UPLOAD_PACK}`): Promise<Response> {
  return fetch(url, { method: 'POST', headers: { 'content-type': UPLOAD_PACK_TYPE, 'git-protocol': 'version=2', ...headers }, body });
}

beforeAll(async () => {
  const pluginsDir = createPluginsFixture();
  const out = tempDir('repo');
  created.push(pluginsDir, out);
  repoDir = join(out, 'centurion.git');
  commit = buildPluginRepo({ pluginsDir, repoDir, publicUrl: 'https://centurion.example' }).commit;
  ({ baseUrl, registry } = await startServer());
});

afterAll(async () => {
  for (const app of apps) await app.close();
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

describe('plugin git smart-HTTP (WO-853)', () => {
  test.each(['2', '0'])('a shallow clone works with protocol version %s', async (version) => {
    const dest = tempDir('clone');
    created.push(dest);
    await git(['-c', `protocol.version=${version}`, 'clone', '--quiet', '--depth', '1', `${baseUrl}${PLUGIN_GIT_PATH}`, join(dest, 'c')]);
    expect((await git(['rev-parse', 'HEAD'], join(dest, 'c'))).trim()).toBe(commit);
    expect(readFileSync(join(dest, 'c', PLUGIN_JSON_PATH), 'utf8')).toContain('https://centurion.example');
  });

  test('a full clone and a later fetch work', async () => {
    const dest = tempDir('clone');
    created.push(dest);
    await git(['clone', '--quiet', `${baseUrl}${PLUGIN_GIT_PATH}`, join(dest, 'c')]);
    await git(['fetch', '--quiet', 'origin'], join(dest, 'c'));
    expect(existsSync(join(dest, 'c', '.claude-plugin/marketplace.json'))).toBe(true);
  });

  test('advertises upload-pack with the smart-HTTP content type, uncached', async () => {
    const res = await fetch(`${baseUrl}${PLUGIN_GIT_PATH}/info/refs?service=git-upload-pack`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/x-git-upload-pack-advertisement');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    const body = await res.text();
    expect(body.startsWith('001e# service=git-upload-pack\n0000')).toBe(true);
    expect(body).toContain(commit);
  });

  test('honours the Git-Protocol header and ignores a malformed one', async () => {
    const url = `${baseUrl}${PLUGIN_GIT_PATH}/info/refs?service=git-upload-pack`;
    expect(await (await fetch(url, { headers: { 'git-protocol': 'version=2' } })).text()).toContain('version 2');
    expect(await (await fetch(url, { headers: { 'git-protocol': 'version=2 $(id)' } })).text()).not.toContain('version 2');
  });

  test('accepts a gzip request body', async () => {
    const res = await post(gzipSync(LS_REFS), { 'content-encoding': 'gzip' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/x-git-upload-pack-result');
    expect(await res.text()).toContain(`${commit} refs/heads/main`);
  });

  test.each([
    ['a body that is not gzip', 'nope', { 'content-encoding': 'gzip' }, 400],
    ['an unsupported content encoding', LS_REFS, { 'content-encoding': 'br' }, 400],
    ['an unsupported content type', LS_REFS, { 'content-type': 'text/plain' }, 400],
    ['a body that is not pkt-line', 'garbage', {}, 400],
  ])('rejects %s', async (_label, body, headers, status) => {
    expect((await post(body, headers as Record<string, string>)).status).toBe(status);
  });

  test('bounds the body, both on the wire and once inflated', async () => {
    const huge = Buffer.alloc(2 * 1024 * 1024, 'a');
    expect((await post(huge)).status).toBe(413);
    expect((await post(gzipSync(huge), { 'content-encoding': 'gzip' })).status).toBe(413);
  });

  test('refuses receive-pack, on discovery and on push', async () => {
    expect((await fetch(`${baseUrl}${PLUGIN_GIT_PATH}/info/refs?service=git-receive-pack`)).status).toBe(403);
    expect((await fetch(`${baseUrl}${PLUGIN_GIT_PATH}/git-receive-pack`, { method: 'POST', headers: { 'content-type': 'application/x-git-receive-pack-request' }, body: '0000' })).status).toBe(403);
    const dest = tempDir('clone');
    created.push(dest);
    const clone = join(dest, 'c');
    await git(['clone', '--quiet', `${baseUrl}${PLUGIN_GIT_PATH}`, clone]);
    await git(['-c', 'user.name=x', '-c', 'user.email=x@x.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'x'], clone);
    await expect(git(['push', '--quiet', 'origin', 'main'], clone)).rejects.toThrow(/403/);
    expect((await git(['--git-dir', repoDir, 'rev-parse', 'main'])).trim()).toBe(commit);
  });

  test.each(['', '?service=', '?service=git-upload-archive', '?service=git-upload-pack&service=git-receive-pack'])(
    'refuses dumb or unknown discovery (info/refs%s)',
    async (query) => {
      expect((await fetch(`${baseUrl}${PLUGIN_GIT_PATH}/info/refs${query}`)).status).toBe(403);
    },
  );

  test.each(['/HEAD', '/config', '/objects/info/packs', '/..%2f..%2fetc%2fpasswd'])('serves no repository file (%s)', async (path) => {
    expect((await fetch(`${baseUrl}${PLUGIN_GIT_PATH}${path}`)).status).toBe(404);
  });

  test('declares every route public in the access registry', () => {
    expect(registry.routes.map((route) => `${route.method} ${route.path}`).sort()).toEqual([
      `GET ${PLUGIN_GIT_PATH}/info/refs`,
      `POST ${PLUGIN_GIT_PATH}/git-receive-pack`,
      `POST ${PLUGIN_GIT_PATH}/git-upload-pack`,
    ]);
    expect(registry.routes.every((route) => 'public' in route.access)).toBe(true);
  });

  test('rate limits per IP across discovery and upload-pack, with retry-after', async () => {
    const limited = await startServer(2);
    const url = `${limited.baseUrl}${PLUGIN_GIT_PATH}/info/refs?service=git-upload-pack`;
    expect((await fetch(url)).status).toBe(200);
    expect((await post(LS_REFS, {}, `${limited.baseUrl}${UPLOAD_PACK}`)).status).toBe(200);
    const res = await fetch(url);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
