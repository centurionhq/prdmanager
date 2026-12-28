/**
 * The renderer of a screen (SDD-165, SDD-155 R6.11): it never launches a browser it cannot isolate, gives the
 * child nothing of the server's environment, and takes back only a real, bounded PNG file.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createScreenRenderer, findHeadlessShell, readScreenshot } from '../../src/render/renderer.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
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
  test('only a regular, bounded PNG is read', async () => {
    const good = join(root, 'good.png');
    writeFileSync(good, PNG);
    const text = join(root, 'text.png');
    writeFileSync(text, 'SECRET');
    const link = join(root, 'link.png');
    symlinkSync(good, link);
    const directory = join(root, 'dir.png');
    mkdirSync(directory);

    await expect(readScreenshot(good)).resolves.toEqual(PNG);
    for (const path of [text, link, directory, join(root, 'absent.png')]) await expect(readScreenshot(path)).resolves.toBeNull();
    await expect(readScreenshot(good, PNG.length - 1)).resolves.toBeNull();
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
