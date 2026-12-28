/**
 * Draws one screen of a design to a PNG (SDD-165; PRD-046 R6.11, the isolation proven by the learning test of
 * SDD-155). The HTML is hostile: Chromium runs inside bubblewrap with no network at all, seeing the system
 * libraries, the browser, the page and an output directory; its own sandbox stays on and a policy inside the
 * page allows no script and nothing that is not already in it; memory and processes are capped by a systemd scope and time by a deadline that kills the process group.
 * It fails closed: the browser is only ever named after those wrappers, so where one is missing or refuses,
 * nothing is drawn and the caller goes on without a picture.
 */
import { spawn } from 'node:child_process';
import { constants, existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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

/**
 * The file a sandboxed browser left. It is opened without following a link, so that a taken-over browser
 * cannot have the server read one of its own files, and it must be a PNG of a bounded size.
 */
export async function readScreenshot(path: string, maxBytes = MAX_PNG_BYTES): Promise<Buffer | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.alloc(stat.size);
    await file.read(buffer, 0, stat.size, 0);
    return buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ? buffer : null;
  } finally {
    await file.close();
  }
}

function withPolicy(html: string): string {
  const doctype = /^\s*<!doctype html>/i.exec(html)?.[0] ?? '<!DOCTYPE html>';
  return `${doctype}${CSP}${html.replace(/^\s*<!doctype html>/i, '')}`;
}

/** Where the page and its picture are, as the sandbox sees them. */
const PAGE = '/page.html';
const OUT = '/out';

function isolated({ bwrap, systemdRun, memoryMb, browser }: { bwrap: string; systemdRun: string; memoryMb: number; browser: string }, work: string, { width, height }: Viewport): string[] {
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
    ...['--ro-bind', join(work, basename(PAGE)), PAGE],
    ...['--bind', join(work, basename(OUT)), OUT],
    ...['--setenv', 'HOME', '/tmp'],
    '--',
    browser,
    ...['--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1'],
    // The profile lives in the sandbox's memory, counted by its cap, and goes with it.
    '--user-data-dir=/tmp/profile',
    `--window-size=${width},${height}`,
    `--screenshot=${OUT}/screen.png`,
    `file://${PAGE}`,
  ];
}

/** Runs the command in its own process group, which the deadline or a cancellation takes down whole. */
function run([command, ...args]: string[], timeoutMs: number, signal?: AbortSignal): Promise<string | null> {
  const { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env;
  return new Promise((resolve) => {
    // Only what `systemd-run` needs to find the user's manager: none of the server's secrets.
    const child = spawn(command!, args, { detached: true, stdio: 'ignore', env: { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } });
    let failure: string | null = null;
    const kill = (why: string) => {
      failure = why;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // It is already gone.
      }
    };
    const deadline = setTimeout(() => kill('deadline'), timeoutMs);
    const cancel = () => kill('cancelled');
    signal?.addEventListener('abort', cancel, { once: true });
    const finish = (result: string | null) => {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', cancel);
      resolve(result);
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
      if (html.length > MAX_HTML_CHARS) return unavailable('too_large');
      if (signal?.aborted) return null;
      let work: string | undefined;
      try {
        work = await mkdtemp(join(tmpdir(), 'prdm-screen-'));
        await mkdir(join(work, basename(OUT)));
        await writeFile(join(work, basename(PAGE)), withPolicy(html));
        const failure = await run(isolated({ bwrap, systemdRun, memoryMb, browser }, work, viewport), timeoutMs, signal);
        if (failure) return unavailable(failure);
        return (await readScreenshot(join(work, basename(OUT), 'screen.png'))) ?? unavailable('no_picture');
      } catch (error: unknown) {
        return unavailable(error instanceof Error ? error.name : 'unknown');
      } finally {
        if (work) await rm(work, { recursive: true, force: true });
      }
    },
  };
}
