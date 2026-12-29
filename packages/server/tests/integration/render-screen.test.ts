/**
 * The renderer against a real Chromium (SDD-165). Skipped where the machine cannot isolate, which is where the
 * renderer stays off.
 */
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createScreenRenderer, findHeadlessShell } from '../../src/render/renderer.js';

const succeeds = (command: string, args: string[]) => spawnSync(command, args, { stdio: 'ignore', timeout: 20_000 }).status === 0;
const browserPath = findHeadlessShell();
const canIsolate = !!browserPath && succeeds('bwrap', ['--unshare-all', '--ro-bind', '/', '/', 'true']) && succeeds('systemd-run', ['--user', '--scope', '--quiet', '--collect', 'true']);

const size = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

/** The top left pixel: on the first line every PNG filter leaves its first pixel as it is. */
function corner(png: Buffer): number[] {
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  return [...inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

describe.skipIf(!canIsolate)('a screen drawn in the isolated browser', () => {
  let server: Server;
  let origin: string;
  const hits: string[] = [];
  const renderer = createScreenRenderer({ browserPath });
  const viewport = { width: 640, height: 480 };

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  test('is a PNG of the size asked for, with the styles of the page applied', async () => {
    const green = await renderer.screenshot('<!DOCTYPE html><body style="background:#0f0">', viewport);

    expect(size(green!)).toEqual([640, 480]);
    expect(corner(green!)).toEqual([0, 255, 0]);
  }, 60_000);

  test('runs no script and reaches no network, not even loopback', async () => {
    const hostile = `<!DOCTYPE html><body style="background:#fff"><script>document.body.style.background='#f00';fetch('${origin}/fetch')</script><img src="${origin}/pixel" alt=""><iframe src="${origin}/frame"></iframe><link rel="stylesheet" href="${origin}/css"></body>`;

    const drawn = await renderer.screenshot(hostile, viewport);

    // The script would have painted the page red.
    expect(corner(drawn!)).toEqual([255, 255, 255]);
    expect(hits).toEqual([]);
  }, 60_000);
});
