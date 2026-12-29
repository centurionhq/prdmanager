/**
 * Learning test — SDD-155 (R6.11), WO-1057: what it takes to draw a hostile design with Chromium without giving
 * it the network, the machine's files, unbounded time or unbounded memory.
 *
 * Findings, held by the tests below:
 *  - `bwrap --unshare-all` leaves only a loopback of its own: not even the server's `127.0.0.1` is reachable.
 *  - Binding only the system libraries, the browser and one working directory keeps every other file out.
 *  - Chromium's own sandbox still starts inside bubblewrap, so it stays on as a second layer.
 *  - bubblewrap limits neither time nor memory. Time is a deadline that kills the process group; memory is a
 *    `systemd-run --user --scope` cgroup. A rendering that runs out of memory may hang instead of exiting, so
 *    the deadline is needed for both.
 *
 * Every limit is checked against the same run without it, so a test that cannot tell them apart fails.
 *
 * Skipped where the machine cannot isolate (no bubblewrap, no user namespaces, no user systemd, or no
 * Chromium): there the renderer must stay disabled (F6-06), never run unisolated.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

/** The headless shell Playwright installs next to Chromium: the full browser never exits after `--dump-dom`. */
const BROWSER = chromium.executablePath().replace(/chromium-(\d+)\/chrome-linux64\/chrome$/, 'chromium_headless_shell-$1/chrome-headless-shell-linux64/chrome-headless-shell');
/** What the sandbox sees of the machine, besides the browser and its working directory. */
const SYSTEM_ARGS = [
  ...['--ro-bind', '/usr', '/usr'],
  ...['--symlink', 'usr/lib', '/lib'],
  ...['--symlink', 'usr/lib64', '/lib64'],
  ...['--symlink', 'usr/bin', '/bin'],
  ...['--ro-bind-try', '/etc/fonts', '/etc/fonts'],
  ...['--proc', '/proc'],
  ...['--dev', '/dev'],
  ...['--tmpfs', '/tmp'],
];

function sandboxed(command: string[], workDir: string): string[] {
  return [
    'bwrap',
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    ...SYSTEM_ARGS,
    ...['--ro-bind', dirname(BROWSER), dirname(BROWSER)],
    // After the tmpfs on /tmp, so a working directory under it is still there.
    ...['--bind', workDir, workDir],
    '--clearenv',
    ...['--setenv', 'HOME', workDir],
    '--',
    ...command,
  ];
}

function memoryCapped(command: string[], megabytes: number): string[] {
  return ['systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', `MemoryMax=${megabytes}M`, '-p', 'MemorySwapMax=0', '--', ...command];
}

function succeeds(command: string[]): boolean {
  return spawnSync(command[0]!, command.slice(1), { stdio: 'ignore', timeout: 20_000 }).status === 0;
}

const canIsolate = BROWSER.endsWith('chrome-headless-shell') && existsSync(BROWSER) && succeeds(['bwrap', '--unshare-all', '--ro-bind', '/', '/', 'true']) && succeeds(memoryCapped(['true'], 64));

interface Rendering {
  /** The DOM Chromium printed; empty when it was killed first. */
  dom: string;
  timedOut: boolean;
}

interface RenderOptions {
  isolated?: boolean;
  memoryMb?: number;
  timeoutMs?: number;
  args?: string[];
}

describe.skipIf(!canIsolate)('Chromium inside bubblewrap (SDD-155, WO-1057)', () => {
  let root: string;
  let workDir: string;
  let server: Server;
  let origin: string;
  let hits: string[];

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'prdm-render-'));
    workDir = join(root, 'work');
    mkdirSync(workDir);
    writeFileSync(join(root, 'secret.txt'), 'SECRET-OUTSIDE-THE-SANDBOX');
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('content-type', 'text/html').end('<p>SERVED-BY-THE-HOST</p>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  function render(html: string, { isolated = true, memoryMb, timeoutMs = 30_000, args = [] }: RenderOptions = {}): Promise<Rendering> {
    hits = [];
    const page = join(workDir, 'page.html');
    writeFileSync(page, html);
    const browser = [BROWSER, '--disable-gpu', ...args, `--user-data-dir=${join(workDir, 'profile')}`, '--dump-dom', `file://${page}`];
    let command = isolated ? sandboxed(browser, workDir) : browser;
    if (memoryMb) command = memoryCapped(command, memoryMb);

    return new Promise((resolve, reject) => {
      // Its own process group, so the deadline takes the whole browser with it.
      const child = spawn(command[0]!, command.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
      let dom = '';
      let timedOut = false;
      child.stdout.on('data', (chunk: Buffer) => (dom += chunk.toString()));
      const deadline = setTimeout(() => {
        timedOut = true;
        process.kill(-child.pid!, 'SIGKILL');
      }, timeoutMs);
      child.on('error', reject);
      child.on('close', () => {
        clearTimeout(deadline);
        resolve({ dom, timedOut });
      });
    });
  }

  /** Processes still running with this test's working directory on their command line. */
  const survivors = () => spawnSync('pgrep', ['-f', workDir], { encoding: 'utf8' }).stdout.trim();

  test('draws a page from its working directory', async () => {
    const { dom } = await render('<p>inside</p>');

    expect(dom).toContain('<p>inside</p>');
  }, 60_000);

  test('cannot reach the network, not even the server on loopback', async () => {
    const html = `<p>DRAWN</p><img src="${origin}/pixel"><iframe src="${origin}/frame"></iframe><script>fetch('${origin}/fetch', { mode: 'no-cors' }).catch(() => {})</script>`;

    const isolated = await render(html);
    // It was drawn to the end, so the requests were made and went nowhere.
    expect(isolated).toMatchObject({ timedOut: false, dom: expect.stringContaining('<p>DRAWN</p>') });
    expect(hits).toEqual([]);

    await render(html, { isolated: false });
    expect(hits).toEqual(expect.arrayContaining(['/pixel', '/frame', '/fetch']));
  }, 90_000);

  test('cannot read a file outside its working directory', async () => {
    // Read by a script, with the browser's own file protection off: only the sandbox is left in the way.
    // One file under /tmp, which the sandbox replaces, and one outside it, which it must simply not bind.
    const read = (path: string) => `<body><script>
const request = new XMLHttpRequest();
try { request.open('GET', 'file://${path}', false); request.send(); document.body.append(request.responseText) }
catch { document.body.append('READ-REFUSED') }</script></body>`;
    const args = ['--allow-file-access-from-files'];

    for (const [path, content] of [
      [join(root, 'secret.txt'), 'SECRET-OUTSIDE-THE-SANDBOX'],
      ['/etc/passwd', 'root:x:0:0'],
    ] as const) {
      expect((await render(read(path), { args })).dom, path).toContain('READ-REFUSED</body>');
      expect((await render(read(path), { args, isolated: false })).dom, path).toContain(content);
    }
  }, 90_000);

  test('a page that never finishes is cut off at the deadline, leaving no process behind', async () => {
    const started = Date.now();

    const { dom, timedOut } = await render('<script>for (;;) {}</script>', { timeoutMs: 5_000 });

    expect(timedOut).toBe(true);
    expect(dom).toBe('');
    expect(Date.now() - started).toBeLessThan(15_000);
    await expect.poll(survivors, { timeout: 5_000 }).toBe('');
  }, 30_000);

  test('a page that takes too much memory is not drawn', async () => {
    // 640 MiB, touched so that they are really committed.
    const hog = `<body><script>const held = []; for (let i = 0; i < 20; i++) held.push(new Uint8Array(32 * 1024 * 1024).fill(1));
document.body.append('HELD-' + held.length)</script></body>`;

    const timeoutMs = 20_000;
    const started = Date.now();

    expect((await render(hog, { memoryMb: 1024, timeoutMs })).dom).toContain('HELD-20');
    // Over the cap the page may hang until its deadline: four times what drawing it took is enough to tell,
    // and on a loaded machine the deadline grows with it.
    const hungMs = Math.min(timeoutMs, Math.max(8_000, 4 * (Date.now() - started)));
    // The smaller cap is still enough to start the browser and draw: what fails below is the memory.
    expect((await render('<p>small</p>', { memoryMb: 256, timeoutMs })).dom).toContain('<p>small</p>');
    expect((await render(hog, { memoryMb: 256, timeoutMs: hungMs })).dom).not.toContain('HELD-20');
    await expect.poll(survivors, { timeout: 5_000 }).toBe('');
  }, 90_000);
});
