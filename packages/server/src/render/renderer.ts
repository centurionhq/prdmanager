/**
 * Draws one screen of a design to a PNG (SDD-165; PRD-046 R6.11, the isolation proven by the learning test of
 * SDD-155). The HTML is hostile: Chromium runs inside bubblewrap with no network at all, seeing the system
 * libraries, the browser and the page, with nothing of the machine to write in (the picture comes back through
 * a pipe read up to a cap); its own sandbox stays on and a policy inside the
 * page allows no script and nothing that is not already in it; memory and processes are capped by a systemd scope and time by a deadline that kills the process group.
 * It fails closed: the browser is only ever named after those wrappers, so where one is missing or refuses,
 * nothing is drawn and the caller goes on without a picture.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import process from 'node:process';

export interface Viewport {
  width: number;
  height: number;
}

export interface ScreenRenderer {
  /** `html` must be self-contained. `null` when it could not be drawn safely; it never throws. */
  screenshot(html: string, viewport: Viewport, signal?: AbortSignal): Promise<Buffer | null>;
}

export interface ScreenRendererOptions {
  /** A `chrome-headless-shell`. Default: the newest one Playwright installed. */
  browserPath?: string;
  bwrap?: string;
  systemdRun?: string;
  timeoutMs?: number;
  memoryMb?: number;
  log?: { warn(fields: object, message: string): void };
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MEMORY_MB = 768;
const MAX_TASKS = 512;
const MAX_HTML_CHARS = 8_000_000;
const MAX_PNG_BYTES = 8 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** No script runs and nothing is loaded that is not already in the page. (Turning scripts off in the browser also turns off its screenshot.) */
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;

export function findHeadlessShell(browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')): string | undefined {
  if (!existsSync(browsers)) return undefined;
  const revision = (name: string) => Number(name.slice(name.lastIndexOf('-') + 1));
  return readdirSync(browsers)
    .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => revision(b) - revision(a))
    .map((name) => join(browsers, name, 'chrome-headless-shell-linux64', 'chrome-headless-shell'))
    .find((path) => existsSync(path));
}

/** A directory that holds the person's home or the server would be opened to the browser along with it. */
function opensTooMuch(browser: string): boolean {
  const opened = resolve(dirname(browser));
  const prefix = opened.endsWith(sep) ? opened : `${opened}${sep}`;
  return [homedir(), process.cwd()].some((kept) => `${resolve(kept)}${sep}`.startsWith(prefix));
}

function withPolicy(html: string): string {
  const doctype = /^\s*<!doctype html>/i.exec(html)?.[0] ?? '<!DOCTYPE html>';
  return `${doctype}${CSP}${html.replace(/^\s*<!doctype html>/i, '')}`;
}

/** Where the page is, as the sandbox sees it. */
const PAGE = '/page.html';
/** Draws into the sandbox's own memory and only then hands the picture over, the browser not holding the pipe. */
const DRAW = '"$0" "$@" 3>&- >/dev/null 2>&1 && cat /tmp/screen.png >&3';

function isolated({ bwrap, systemdRun, memoryMb, browser }: { bwrap: string; systemdRun: string; memoryMb: number; browser: string }, page: string, { width, height }: Viewport): string[] {
  return [
    systemdRun,
    ...['--user', '--scope', '--quiet', '--collect'],
    ...['-p', `MemoryMax=${memoryMb}M`, '-p', 'MemorySwapMax=0', '-p', `TasksMax=${MAX_TASKS}`],
    '--',
    bwrap,
    ...['--unshare-all', '--die-with-parent', '--new-session', '--clearenv'],
    ...['--ro-bind', '/usr', '/usr'],
    ...['--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/bin', '/bin'],
    ...['--ro-bind-try', '/etc/fonts', '/etc/fonts'],
    ...['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp'],
    ...['--ro-bind', dirname(browser), dirname(browser)],
    ...['--ro-bind', page, PAGE],
    ...['--setenv', 'HOME', '/tmp'],
    '--',
    ...['/bin/sh', '-c', DRAW, browser],
    ...['--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1'],
    // The profile and the picture live in the sandbox's memory, counted by its cap, and go with it.
    '--user-data-dir=/tmp/profile',
    `--window-size=${width},${height}`,
    '--screenshot=/tmp/screen.png',
    `file://${PAGE}`,
  ];
}

type Run = { picture: Buffer; failure?: never } | { picture?: never; failure: string };

/**
 * Runs the command in its own process group, which the deadline, a cancellation or too long an answer takes
 * down whole. The answer is read from its fourth descriptor.
 */
function run([command, ...args]: string[], timeoutMs: number, signal?: AbortSignal): Promise<Run> {
  const { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env;
  if (signal?.aborted) return Promise.resolve({ failure: 'cancelled' });
  return new Promise((done) => {
    // Only what `systemd-run` needs to find the user's manager: none of the server's secrets.
    const child = spawn(command!, args, { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], env: { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } });
    let failure: string | null = null;
    const kill = (why: string) => {
      failure = why;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // It is already gone.
      }
    };
    const chunks: Buffer[] = [];
    let size = 0;
    const answer = child.stdio[3] as Readable | null | undefined;
    answer?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_PNG_BYTES) chunks.push(chunk);
      else kill('too_long');
    });
    const deadline = setTimeout(() => kill('deadline'), timeoutMs);
    const cancel = () => kill('cancelled');
    signal?.addEventListener('abort', cancel, { once: true });
    const finish = (why: string | null) => {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', cancel);
      const picture = Buffer.concat(chunks);
      if (why) done({ failure: why });
      else done(picture.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ? { picture } : { failure: 'no_picture' });
    };
    child.on('error', () => finish('not_started'));
    child.on('close', (code) => finish(failure ?? (code === 0 ? null : `exit_${code}`)));
  });
}

export function createScreenRenderer({ browserPath, bwrap = 'bwrap', systemdRun = 'systemd-run', timeoutMs = DEFAULT_TIMEOUT_MS, memoryMb = DEFAULT_MEMORY_MB, log }: ScreenRendererOptions = {}): ScreenRenderer {
  const unavailable = (reason: string): null => {
    log?.warn({ reason }, 'a design screen could not be drawn');
    return null;
  };

  return {
    async screenshot(html, viewport, signal) {
      const browser = browserPath ?? findHeadlessShell();
      if (!browser || !existsSync(browser)) return unavailable('no_browser');
      if (opensTooMuch(browser)) return unavailable('browser_directory');
      if (html.length > MAX_HTML_CHARS) return unavailable('too_large');
      if (signal?.aborted) return null;
      let work: string | undefined;
      try {
        work = await mkdtemp(join(tmpdir(), 'prdm-screen-'));
        const page = join(work, 'page.html');
        await writeFile(page, withPolicy(html));
        const { picture, failure } = await run(isolated({ bwrap, systemdRun, memoryMb, browser }, page, viewport), timeoutMs, signal);
        return picture ?? unavailable(failure!);
      } catch (error: unknown) {
        return unavailable(error instanceof Error ? error.name : 'unknown');
      } finally {
        if (work) await rm(work, { recursive: true, force: true }).catch(() => unavailable('not_cleaned'));
      }
    },
  };
}
