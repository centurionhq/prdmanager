import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const TEST_ENV = buildTestServerEnv();
const SCRIPT = `console.log("${'ok'.repeat(2000)}");`;
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** SDD-173 (WO-1242): responses travel compressed, hashed assets are cached for good, streams are left alone. */
describe('buildServer compression and asset caching', () => {
  let staticDir: string;

  beforeAll(() => {
    staticDir = mkdtempSync(join(tmpdir(), 'prdm-server-compress-'));
    mkdirSync(join(staticDir, 'assets'));
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><html><body>app shell</body></html>');
    writeFileSync(join(staticDir, 'assets', 'index-abc123.js'), SCRIPT);
  });

  afterAll(() => {
    rmSync(staticDir, { recursive: true, force: true });
  });

  test.each([
    ['br', brotliDecompressSync],
    ['gzip', gunzipSync],
  ])('serves a hashed asset compressed with %s and cacheable for a year', async (encoding, decompress) => {
    const app = buildServer({ env: TEST_ENV, logger: false, staticDir });
    const res = await app.inject({ method: 'GET', url: '/assets/index-abc123.js', headers: { 'accept-encoding': encoding } });
    expect(res.headers['content-encoding']).toBe(encoding);
    expect(res.headers['cache-control']).toBe(IMMUTABLE);
    expect(decompress(res.rawPayload).toString()).toBe(SCRIPT);
    await app.close();
  });

  test.each(['/', '/o/acme/p/web'])('never caches the shell served at %s', async (url) => {
    const app = buildServer({ env: TEST_ENV, logger: false, staticDir });
    const res = await app.inject({ method: 'GET', url });
    expect(res.headers['cache-control']).toBe('no-cache');
    await app.close();
  });

  test('a missing asset is not cached', async () => {
    const app = buildServer({ env: TEST_ENV, logger: false, staticDir });
    const res = await app.inject({ method: 'GET', url: '/assets/gone-000000.js' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('no-cache');
    await app.close();
  });

  test('compresses a large JSON response but neither an event stream nor a hijacked one', async () => {
    const app = buildServer({ env: TEST_ENV, logger: false });
    const text = 'x'.repeat(5000);
    void app.register(async (child) => {
      const config = { access: { public: true } } as const;
      child.get('/test/json', { config }, async () => ({ text }));
      child.get('/test/events', { config }, async (_request, reply) => reply.type('text/event-stream').send(`data: ${text}\n\n`));
      child.get('/test/hijacked', { config }, (_request, reply) => {
        reply.hijack();
        reply.raw.writeHead(200, { 'content-type': 'text/event-stream' });
        reply.raw.end(`data: ${text}\n\n`);
      });
    });
    const get = (url: string) => app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'br' } });

    expect((await get('/test/json')).headers['content-encoding']).toBe('br');
    for (const url of ['/test/events', '/test/hijacked']) {
      const res = await get(url);
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.body).toBe(`data: ${text}\n\n`);
    }
    await app.close();
  });
});
