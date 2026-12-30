/**
 * The isolated renderer (SDD-155, R6.11; WO-1061). What it draws is hostile, so the browser only ever runs
 * inside bubblewrap (no network, no files of the machine but the system libraries, the browser and one input
 * and one output directory) and inside a systemd scope that caps its memory, with a deadline that kills it.
 * If any of that cannot be set up, the renderer is unavailable: nothing is ever drawn outside the sandbox.
 *
 * The protocol is closed: files go in, one file of a fixed name comes out. Nothing the sandboxed process
 * says is read, and the output is not followed if it is a link.
 */
import { execFileSync, spawn } from 'node:child_process';
import { constants, existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { VIDEO_DRIVER, VIDEO_EXIT } from './video-driver.js';

export type RenderErrorCode = 'isolation_unavailable' | 'invalid_request' | 'too_long' | 'no_animation' | 'timeout' | 'cancelled' | 'failed' | 'output_too_large';

export class RenderError extends Error {
  constructor(public readonly code: RenderErrorCode) {
    super(`render: ${code}`);
    this.name = 'RenderError';
  }
}

export interface PageRequest {
  /** A page that stands alone: it has nothing else to load from. */
  html: string;
}

export interface ViewportRequest extends PageRequest {
  width: number;
  height: number;
}

export type PngRequest = ViewportRequest;

export interface RenderService {
  /** Whether this machine can draw in isolation. */
  available(): Promise<boolean>;
  png(request: PngRequest, signal?: AbortSignal): Promise<Buffer>;
  /** The page's own tree once it has loaded, as the browser has it. */
  dom(request: ViewportRequest, signal?: AbortSignal): Promise<string>;
  /** The page printed, on the paper its own `@page` asks for. */
  pdf(request: PageRequest, signal?: AbortSignal): Promise<Buffer>;
  /** Whether this machine can record an animated page: isolation, and the encoder. */
  canRecord(): Promise<boolean>;
  /** The animations of the page, from start to end, as WebM at 1280×720. */
  video(request: PageRequest, signal?: AbortSignal): Promise<Buffer>;
  /** Whether this machine can take the text out of a PDF in isolation. */
  canReadPdf(): Promise<boolean>;
  pdfText(pdf: Buffer, signal?: AbortSignal): Promise<PdfText>;
}

export interface PdfText {
  text: string;
  truncated: boolean;
}

export interface RunResult {
  code: number | null;
  timedOut: boolean;
}

export type RunSandbox = (command: string[], options: { timeoutMs: number; signal?: AbortSignal }) => Promise<RunResult>;

export interface RenderServiceOptions {
  enabled?: boolean;
  /** The headless shell; by default the one Playwright installed. */
  browserPath?: string;
  timeoutMs?: number;
  memoryMb?: number;
  maxPdfChars?: number;
  /** The encoder; by default the one Playwright installed. */
  ffmpegPath?: string;
  /** Test-only. */
  exists?: (path: string) => boolean;
  run?: RunSandbox;
}

const BWRAP = '/usr/bin/bwrap';
const SYSTEMD_RUN = '/usr/bin/systemd-run';
const PRLIMIT = '/usr/bin/prlimit';
/** Poppler, if the machine has it; it parses a hostile file, so only ever inside the sandbox. */
const PDFTOTEXT = '/usr/bin/pdftotext';
const MAX_PDF_PAGES = 200;
const PDF_TIMEOUT_MS = 15_000;

const MAX_SIDE = 10_000;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
/** Thirty seconds of frames take far longer than one picture. */
const VIDEO_TIMEOUT_MS = 240_000;
/** The design has no script after sanitizing; this keeps it so while the page is being driven. */
const NO_SCRIPTS = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;

function withoutScripts(html: string): string {
  const doctype = /^\s*<!doctype html>/i.exec(html)?.[0] ?? '';
  return `${doctype || '<!DOCTYPE html>'}${NO_SCRIPTS}${html.slice(doctype.length)}`;
}

/** The encoder Playwright installs to record its own videos: VP8 and WebM, which is all that is made here. */
export function playwrightFfmpeg(browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')): string | null {
  if (!existsSync(browsers)) return null;
  const revision = (name: string) => Number(name.slice(name.lastIndexOf('-') + 1));
  return (
    readdirSync(browsers)
      .filter((name) => /^ffmpeg-\d+$/.test(name))
      .sort((a, b) => revision(b) - revision(a))
      .map((name) => join(browsers, name, 'ffmpeg-linux'))
      .find((path) => existsSync(path)) ?? null
  );
}

/** How long a failed probe is believed before trying again. */
const PROBE_RETRY_MS = 60_000;

/**
 * The browser Playwright installs next to Chromium: the full one never exits after a screenshot. Asked to a
 * process that ends right after: loading playwright-core here keeps some 25 MiB for good (PRD-050).
 */
export function playwrightHeadlessShell(): string | null {
  try {
    const library = createRequire(import.meta.url).resolve('playwright-core');
    const script = `require(${JSON.stringify(library)}).chromium.executablePath()`;
    const chromium = execFileSync(process.execPath, ['-p', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
    const path = chromium.replace(/chromium-(\d+)\/chrome-linux64\/chrome$/, 'chromium_headless_shell-$1/chrome-headless-shell-linux64/chrome-headless-shell');
    return path.endsWith('chrome-headless-shell') ? path : null;
  } catch {
    return null;
  }
}

export interface SandboxSpec {
  browserPath: string;
  inDir: string;
  outDir: string;
  memoryMb: number;
  /** Read-only, besides the system and the browser. */
  readOnly?: readonly string[];
  command: readonly string[];
}

export function sandboxCommand({ browserPath, inDir, outDir, memoryMb, readOnly = [], command }: SandboxSpec): string[] {
  const roBind = (from: string, to = from) => ['--ro-bind', from, to];
  return [
    SYSTEMD_RUN,
    ...['--user', '--scope', '--quiet', '--collect'],
    ...['-p', `MemoryMax=${memoryMb}M`, '-p', 'MemorySwapMax=0', '-p', 'TasksMax=512'],
    '--',
    BWRAP,
    ...['--unshare-all', '--die-with-parent', '--new-session'],
    ...roBind('/usr'),
    ...['--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/bin', '/bin'],
    ...['--ro-bind-try', '/etc/fonts', '/etc/fonts'],
    ...['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp'],
    ...roBind(dirname(browserPath)),
    ...readOnly.flatMap((path) => roBind(path)),
    ...roBind(inDir, '/in'),
    ...['--bind', outDir, '/out'],
    ...['--clearenv', '--setenv', 'HOME', '/tmp'],
    '--',
    ...[PRLIMIT, `--fsize=${MAX_FILE_BYTES}`, '--core=0', '--'],
    ...command,
  ];
}

/** In its own process group, so the deadline takes all of it; the server's environment does not go with it. */
export const runSandbox: RunSandbox = (command, { timeoutMs, signal }) =>
  new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {};
    for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) if (process.env[name]) env[name] = process.env[name];
    const child = spawn(command[0]!, command.slice(1), { detached: true, stdio: 'ignore', env });
    let timedOut = false;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const deadline = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    if (signal?.aborted) kill();
    const done = (code: number | null) => {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', kill);
      resolve({ code, timedOut });
    };
    child.on('error', () => done(null));
    child.on('close', done);
  });

/** Never follows a link the sandbox may have left there, and never reads more than the cap. */
async function readOutput(path: string, mayBeEmpty = false): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!file) throw new RenderError('failed');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.size === 0 && !mayBeEmpty)) throw new RenderError('failed');
    if (stat.size > MAX_OUTPUT_BYTES) throw new RenderError('output_too_large');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export interface SandboxJob {
  inputName: string;
  input: string | Buffer;
  outputName: string;
  /** An empty output is an answer, not a failure. */
  mayBeEmpty?: boolean;
  timeoutMs?: number;
  readOnly?: readonly string[];
  /** The command, with `/in` and `/out` as the sandbox sees them. */
  command: (browserPath: string) => string[];
  /** Other files of `/in`. */
  alongside?: Readonly<Record<string, string>>;
  /** Exit codes that say why, besides failing. */
  exitCodes?: Readonly<Record<number, RenderErrorCode>>;
}

export function createRenderService({
  enabled = true,
  browserPath: givenBrowser,
  timeoutMs = 45_000,
  memoryMb = 1024,
  maxPdfChars = 500_000,
  ffmpegPath = playwrightFfmpeg() ?? undefined,
  exists = existsSync,
  run = runSandbox,
}: RenderServiceOptions = {}): RenderService {
  const has = (paths: string[]) => enabled && [BWRAP, SYSTEMD_RUN, PRLIMIT, ...paths].every(exists);
  // Asking Playwright for it starts a process: not before something is to be drawn (SDD-174). Only an answer
  // is kept, so a lookup that failed once is tried again.
  let found: string | undefined;
  const headlessShell = () => (found ??= givenBrowser ?? playwrightHeadlessShell() ?? undefined);
  const equipped = () => {
    const browser = headlessShell();
    return browser !== undefined && has([browser]);
  };

  async function inSandbox(job: SandboxJob, signal?: AbortSignal): Promise<Buffer> {
    const work = await mkdtemp(join(tmpdir(), 'prdm-render-'));
    try {
      const inDir = join(work, 'in');
      const outDir = join(work, 'out');
      await mkdir(inDir);
      await mkdir(outDir);
      await writeFile(join(inDir, job.inputName), job.input);
      for (const [name, content] of Object.entries(job.alongside ?? {})) await writeFile(join(inDir, name), content);
      // Without a browser (a PDF needs none) there is nothing of it to bind.
      const shell = headlessShell();
      const browser = shell && exists(shell) ? shell : PDFTOTEXT;
      const command = sandboxCommand({ browserPath: browser, inDir, outDir, memoryMb, readOnly: job.readOnly, command: job.command(browser) });
      const result = await run(command, { timeoutMs: job.timeoutMs ?? timeoutMs, signal });
      if (signal?.aborted) throw new RenderError('cancelled');
      if (result.timedOut) throw new RenderError('timeout');
      if (result.code !== 0) throw new RenderError(job.exitCodes?.[result.code ?? -1] ?? 'failed');
      return await readOutput(join(outDir, job.outputName), job.mayBeEmpty);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** The browser over one page: `flags` say what comes out, in `/out/<outputName>`. */
  const browse = (html: string, outputName: string, flags: string[], signal?: AbortSignal): Promise<Buffer> =>
    inSandbox(
      {
        inputName: 'page.html',
        input: html,
        outputName,
        command: (browser) => [browser, '--headless', '--disable-gpu', '--disable-dev-shm-usage', '--user-data-dir=/tmp/profile', ...flags, 'file:///in/page.html'],
      },
      signal,
    );

  async function screenshot({ html, width, height }: PngRequest, signal?: AbortSignal): Promise<Buffer> {
    const flags = ['--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${width},${height}`, '--screenshot=/out/screen.png'];
    const image = await browse(html, 'screen.png', flags, signal);
    if (!image.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) throw new RenderError('failed');
    return image;
  }

  /** The browser writes the tree to its standard output, which the shell keeps inside the sandbox. */
  async function serialized({ html, width, height }: ViewportRequest, signal?: AbortSignal): Promise<string> {
    const tree = await inSandbox(
      {
        inputName: 'page.html',
        input: html,
        outputName: 'dom.html',
        command: (browser) => [
          ...['/bin/sh', '-c', '"$0" "$@" >/out/dom.html 2>/dev/null', browser],
          ...['--headless', '--disable-gpu', '--disable-dev-shm-usage', '--user-data-dir=/tmp/profile', '--hide-scrollbars', `--window-size=${width},${height}`],
          ...['--dump-dom', 'file:///in/page.html'],
        ],
      },
      signal,
    );
    return tree.toString('utf8');
  }

  async function print({ html }: PageRequest, signal?: AbortSignal): Promise<Buffer> {
    const file = await browse(html, 'page.pdf', ['--no-pdf-header-footer', '--print-to-pdf=/out/page.pdf'], signal);
    if (!file.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new RenderError('failed');
    return file;
  }

  /** One after another, in the order asked. */
  const line = () => {
    let turn: Promise<unknown> = Promise.resolve();
    return <T>(work: () => Promise<T>): Promise<T> => {
      const next = turn.then(work, work);
      turn = next.catch(() => undefined);
      return next;
    };
  };
  // One browser at a time for what comes out in seconds (R7.4), and one more for recordings, which take
  // minutes and would hold everyone else back. Each browser has its own memory cap.
  const inTurn = line();
  const inRecordingTurn = line();

  let probed: { result: Promise<boolean>; at: number; ok?: boolean } | undefined;
  /** Only a drawing that came out proves the machine can isolate one. */
  function available(): Promise<boolean> {
    if (!equipped()) return Promise.resolve(false);
    if (probed && (probed.ok !== false || Date.now() - probed.at < PROBE_RETRY_MS)) return probed.result;
    const probe: NonNullable<typeof probed> = {
      at: Date.now(),
      result: inTurn(() => screenshot({ html: '<p>ok</p>', width: 64, height: 64 })).then(
        () => true,
        () => false,
      ),
    };
    void probe.result.then((ok) => (probe.ok = ok));
    probed = probe;
    return probe.result;
  }

  async function extract(pdf: Buffer, signal?: AbortSignal): Promise<PdfText> {
    const output = await inSandbox(
      {
        inputName: 'file.pdf',
        input: pdf,
        outputName: 'text.txt',
        mayBeEmpty: true,
        // Text comes out in seconds or the file is hostile, and others are waiting their turn.
        timeoutMs: Math.min(timeoutMs, PDF_TIMEOUT_MS),
        command: () => [PDFTOTEXT, '-q', '-enc', 'UTF-8', '-l', String(MAX_PDF_PAGES), '/in/file.pdf', '/out/text.txt'],
      },
      signal,
    );
    const text = output.toString('utf8');
    return { text: text.slice(0, maxPdfChars), truncated: text.length > maxPdfChars };
  }

  let pdfProbe: Promise<boolean> | undefined;
  /** An unreadable file that the extractor refuses still proves the sandbox starts, so the probe is a real one. */
  function canReadPdf(): Promise<boolean> {
    if (!has([PDFTOTEXT])) return Promise.resolve(false);
    pdfProbe ??= inTurn(() => inSandbox({ inputName: 'none', input: '', outputName: 'ok', mayBeEmpty: true, command: () => ['/usr/bin/touch', '/out/ok'] })).then(
      () => true,
      () => {
        pdfProbe = undefined;
        return false;
      },
    );
    return pdfProbe;
  }

  /** One drawing at a time, if the machine can isolate one. */
  async function drawing<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!(await available())) throw new RenderError('isolation_unavailable');
    return inTurn(async () => {
      if (signal?.aborted) throw new RenderError('cancelled');
      return work();
    });
  }

  const isSide = (side: number) => Number.isInteger(side) && side > 0 && side <= MAX_SIDE;

  const canRecord = async (): Promise<boolean> => ffmpegPath !== undefined && exists(ffmpegPath) && (await available());

  const record = (ffmpeg: string, html: string, signal?: AbortSignal): Promise<Buffer> =>
    inSandbox(
      {
        inputName: 'page.html',
        input: withoutScripts(html),
        alongside: { 'driver.cjs': VIDEO_DRIVER },
        outputName: 'video.webm',
        timeoutMs: VIDEO_TIMEOUT_MS,
        readOnly: [process.execPath, ffmpeg],
        exitCodes: { [VIDEO_EXIT.tooLong]: 'too_long', [VIDEO_EXIT.noAnimation]: 'no_animation' },
        command: (browser) => [process.execPath, '/in/driver.cjs', browser, ffmpeg],
      },
      signal,
    );

  return {
    available,
    canReadPdf,
    canRecord,
    async video({ html }, signal) {
      if (!(await canRecord())) throw new RenderError('isolation_unavailable');
      return inRecordingTurn(async () => {
        if (signal?.aborted) throw new RenderError('cancelled');
        const video = await record(ffmpegPath!, html, signal);
        if (!video.subarray(0, WEBM_MAGIC.length).equals(WEBM_MAGIC)) throw new RenderError('failed');
        return video;
      });
    },
    async pdfText(pdf, signal) {
      if (!(await canReadPdf())) throw new RenderError('isolation_unavailable');
      return inTurn(async () => {
        if (signal?.aborted) throw new RenderError('cancelled');
        return extract(pdf, signal);
      });
    },
    async png(request, signal) {
      if (!isSide(request.width) || !isSide(request.height)) throw new RenderError('invalid_request');
      return drawing(() => screenshot(request, signal), signal);
    },
    pdf: (request, signal) => drawing(() => print(request, signal), signal),
    async dom(request, signal) {
      if (!isSide(request.width) || !isSide(request.height)) throw new RenderError('invalid_request');
      return drawing(() => serialized(request, signal), signal);
    },
  };
}
