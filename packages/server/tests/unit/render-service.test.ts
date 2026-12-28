/**
 * The renderer of a screen (SDD-165, SDD-155 R6.11): it never launches a browser it cannot isolate, gives the
 * child nothing of the server's environment, and takes back only a real, bounded PNG file.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createScreenRenderer, findHeadlessShell } from '../../src/render/renderer.js';

const VIEWPORT = { width: 800, height: 600 };
let root: string;
let browser: string;
let ran: string;

const script = (name: string, body: string): string => {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'prdm-renderer-unit-'));
  ran = join(root, 'ran');
  browser = script('chrome-headless-shell', `touch ${ran}`);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the isolation is not optional', () => {
  test.each(['bwrap', 'systemdRun'])('without %s no browser is launched', async (missing) => {
    const problems: string[] = [];
    const renderer = createScreenRenderer({ browserPath: browser, [missing]: join(root, 'not-there'), log: { warn: (_fields, message) => problems.push(message) } });

    await expect(renderer.screenshot('<p>x</p>', VIEWPORT)).resolves.toBeNull();
    expect(existsSync(ran)).toBe(false);
    expect(problems).toHaveLength(1);
  });

  test('without a browser there is no rendering', async () => {
    const renderer = createScreenRenderer({ browserPath: join(root, 'nowhere', 'chrome-headless-shell') });

    await expect(renderer.screenshot('<p>x</p>', VIEWPORT)).resolves.toBeNull();
  });

  test('the child gets none of the environment of the server', async () => {
    const dump = join(root, 'env-dump');
    process.env.PRDM_TEST_SECRET = 'do-not-pass';
    const renderer = createScreenRenderer({ browserPath: browser, systemdRun: script('dump-env', `env > ${dump}`) });

    await renderer.screenshot('<p>x</p>', VIEWPORT);
    delete process.env.PRDM_TEST_SECRET;

    expect(readFileSync(dump, 'utf8')).not.toContain('do-not-pass');
  });

  test('a rendering that does not end is killed at the deadline, or when the job is cancelled', async () => {
    const hang = script('hang', 'sleep 30');
    const started = Date.now();

    await expect(createScreenRenderer({ browserPath: browser, systemdRun: hang, timeoutMs: 300 }).screenshot('<p>x</p>', VIEWPORT)).resolves.toBeNull();
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 100);
    await expect(createScreenRenderer({ browserPath: browser, systemdRun: hang }).screenshot('<p>x</p>', VIEWPORT, cancel.signal)).resolves.toBeNull();

    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('what comes back out of the sandbox is not trusted', () => {
  /** A wrapper that answers on the pipe the picture comes back through. */
  const answers = (name: string, body: string) => createScreenRenderer({ browserPath: browser, systemdRun: script(name, body) }).screenshot('<p>x</p>', VIEWPORT);

  test('only a bounded PNG is taken from the pipe', async () => {
    await expect(answers('png', "printf '\\211PNG\\r\\n\\032\\nabc' >&3")).resolves.toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x61, 0x62, 0x63]));
    await expect(answers('text', 'echo SECRET >&3')).resolves.toBeNull();
    await expect(answers('nothing', 'true')).resolves.toBeNull();
    await expect(answers('flood', "printf '\\211PNG\\r\\n\\032\\n' >&3; cat /dev/zero >&3")).resolves.toBeNull();
  });

  test('the sandbox is given no directory of the machine to write in', async () => {
    const dump = join(root, 'args');
    await answers('dump-args', `printf '%s\\n' "$@" > ${dump}`);

    expect(readFileSync(dump, 'utf8').split('\n')).not.toContain('--bind');
  });

  test('a cancellation that arrives while it is being set up launches nothing', async () => {
    const launched = join(root, 'launched');
    const cancel = new AbortController();
    const drawing = createScreenRenderer({ browserPath: browser, systemdRun: script('mark', `touch ${launched}`) }).screenshot('<p>x</p>', VIEWPORT, cancel.signal);
    cancel.abort();

    await expect(drawing).resolves.toBeNull();
    expect(existsSync(launched)).toBe(false);
  });

  test.each([homedir(), process.cwd()])('a browser whose directory would open %s to it is refused', async (directory) => {
    const dump = join(root, 'refused');
    const renderer = createScreenRenderer({ browserPath: join(directory, 'package.json'), systemdRun: script('refused-run', `touch ${dump}`) });

    await expect(renderer.screenshot('<p>x</p>', VIEWPORT)).resolves.toBeNull();
    expect(existsSync(dump)).toBe(false);
  });
});

test('finds the newest headless shell Playwright installed', () => {
  const browsers = join(root, 'ms-playwright');
  for (const revision of ['999', '1234']) {
    const dir = join(browsers, `chromium_headless_shell-${revision}`, 'chrome-headless-shell-linux64');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'chrome-headless-shell'), '');
  }

  expect(findHeadlessShell(browsers)).toContain('chromium_headless_shell-1234');
  expect(findHeadlessShell(join(root, 'nowhere'))).toBeUndefined();
});
