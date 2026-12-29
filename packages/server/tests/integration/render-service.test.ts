/**
 * The renderer against the real sandbox (SDD-155, WO-1061). Skipped where the machine cannot isolate: there the
 * unit tests hold that nothing is started.
 */
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRenderService } from '../../src/render/service.js';

const renderer = createRenderService();
const canIsolate = await renderer.available();

/** The IHDR of a PNG. */
const size = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

describe.skipIf(!canIsolate)('isolated renderer (WO-1061)', () => {
  let server: Server;
  let origin: string;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('x');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  test('draws at the asked size, and what is on the page changes what comes out', async () => {
    const red = await renderer.png({ html: '<body style="background:#f00">', width: 375, height: 812 });
    const blue = await renderer.png({ html: '<body style="background:#00f">', width: 375, height: 812 });

    expect(size(red)).toEqual({ width: 375, height: 812 });
    expect(red.equals(blue)).toBe(false);
  }, 60_000);

  test('a hostile page reaches no network', async () => {
    const html = `<img src="${origin}/img"><link rel="stylesheet" href="${origin}/css"><iframe src="${origin}/frame"></iframe><p>x</p>`;
    const redirect = `<meta http-equiv="refresh" content="0;url=${origin}/refresh">`;

    await renderer.png({ html, width: 200, height: 200 }).catch(() => undefined);
    // Whether it comes out as a picture or as a failure depends on timing; either way nothing is fetched.
    await renderer.png({ html: redirect, width: 64, height: 64 }).catch(() => undefined);

    expect(hits).toEqual([]);
  }, 60_000);

  // A script that never returns: the page never loads, so there is never anything to capture. A redirect in a
  // loop is not that: under load Chromium captures it between two navigations, or gives up.
  test('a deadline cuts off a drawing that does not finish', async () => {
    const quick = createRenderService({ timeoutMs: 8_000 });

    await expect(quick.png({ html: '<script>for(;;){}</script>', width: 64, height: 64 })).rejects.toMatchObject({ code: 'timeout' });
  }, 30_000);

  test('a cancelled drawing is not made', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(renderer.png({ html: 'x', width: 10, height: 10 }, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
  }, 30_000);
});
