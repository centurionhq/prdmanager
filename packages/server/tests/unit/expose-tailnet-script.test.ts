import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runExposeTailnet } from '../../scripts/expose-tailnet.mjs';

// WO-862 / SDD-136: nada de esto toca tailscale, systemd, la red ni el .env real -- el runner de
// comandos y `fetch` son falsos y los archivos viven en un directorio temporal.

const HOST = 'dev-box.tail1234.ts.net';
const ORIGIN = `https://${HOST}`;
const SECRET = 'super-secret-value-that-must-never-be-printed';
const ENV = [
  '# comentario',
  'PRDM_SERVER_PORT=4601',
  `BETTER_AUTH_SECRET=${SECRET}`,
  'PRDM_PUBLIC_URL=http://127.0.0.1:4601',
  'PRDM_TRUSTED_ORIGINS="http://127.0.0.1:4601,http://localhost:5173"',
  '',
  'SMTP_FROM="prdm <no-reply@example.test>"',
  '',
].join('\n');

interface FakeOptions {
  backend?: string;
  certDomains?: string[];
  serveConfig?: Record<string, unknown>;
  serveFails?: string;
  restartFails?: boolean;
  httpsAuthStatus?: number;
  onServe?: () => void;
}

function ourConfig(port = 4601) {
  return {
    TCP: { '443': { HTTPS: true } },
    Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
  };
}

const bothConfig = () => ({
  TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
  Web: {
    [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4601' } } },
    [`${HOST}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4602' } } },
  },
});

/** `tailscale serve` adds to what is there, port by port. */
function withPort(config: Record<string, unknown>, httpsPort: string, proxy?: string) {
  const section = (name: string) => ({ ...(config[name] as Record<string, unknown> | undefined) });
  const tcp = section('TCP');
  const web = section('Web');
  delete tcp[httpsPort];
  delete web[`${HOST}:${httpsPort}`];
  if (proxy) {
    tcp[httpsPort] = { HTTPS: true };
    web[`${HOST}:${httpsPort}`] = { Handlers: { '/': { Proxy: proxy } } };
  }
  return { ...config, TCP: tcp, Web: web };
}

function fakeHost(options: FakeOptions = {}) {
  const calls: string[] = [];
  let serve: Record<string, unknown> = options.serveConfig ?? {};
  let restarts = 0;
  let down = false;
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });

  const run = (command: string, args: string[]) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    if (down && command === 'tailscale') return { status: 1, stdout: '', stderr: 'failed to connect to local tailscaled' };
    if (line === 'tailscale status --json') {
      return ok(
        JSON.stringify({
          BackendState: options.backend ?? 'Running',
          Self: { DNSName: `${HOST}.` },
          CertDomains: options.certDomains ?? [HOST],
        }),
      );
    }
    if (line === 'tailscale serve status --json') return ok(JSON.stringify(serve));
    if (line.startsWith('tailscale serve --bg')) {
      if (options.serveFails) return { status: 1, stdout: '', stderr: options.serveFails };
      serve = withPort(serve, args[2]!.split('=')[1]!, args[3]!);
      options.onServe?.();
      return ok();
    }
    if (/^tailscale serve --https=(443|8443) off$/.test(line)) {
      serve = withPort(serve, args[1]!.split('=')[1]!);
      return ok();
    }
    if (line === 'systemctl --user restart prdm-server.service') {
      restarts += 1;
      return options.restartFails && restarts === 1 ? { status: 1, stdout: '', stderr: 'boom' } : ok();
    }
    if (line === 'systemctl --user status prdm-server.service') return ok('active');
    throw new Error(`unexpected command: ${line}`);
  };

  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    const status = url.endsWith('/api/auth/get-session') ? (options.httpsAuthStatus ?? 200) : url.includes(':8443/') ? 404 : 200;
    return { ok: status < 300, status };
  };

  return { run, fetchImpl, calls, urls, tailscaleDown: (value = true) => void (down = value) };
}

const MUTATING = /^tailscale serve --|^systemctl --user (?!status)/;

let dir: string;
let envPath: string;
let statePath: string;
let output: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prdm-tailnet-'));
  envPath = join(dir, '.env');
  statePath = join(dir, 'state', 'tailnet.json');
  writeFileSync(envPath, ENV);
  chmodSync(envPath, 0o600);
  output = [];
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function expose(host: ReturnType<typeof fakeHost>, argv: string[] = []) {
  const log = (line: string) => void output.push(line);
  return runExposeTailnet({
    argv,
    envPath,
    statePath,
    run: host.run,
    fetchImpl: host.fetchImpl,
    sleep: async () => {},
    log: { info: log, error: log },
  });
}

const readEnv = () => readFileSync(envPath, 'utf8');

const EXPOSED_ENV = `${ENV.replace('PRDM_PUBLIC_URL=http://127.0.0.1:4601', `PRDM_PUBLIC_URL=${ORIGIN}`).replace(
  '"http://127.0.0.1:4601,http://localhost:5173"',
  `http://127.0.0.1:4601,http://localhost:5173,${ORIGIN}`,
)}PRDM_TRUST_PROXY=1\nPRDM_PREVIEW_URL=${ORIGIN}:8443\n`;

describe('expose', () => {
  test('serves the local port over https, rewrites only the three keys, restarts and verifies', async () => {
    const host = fakeHost();

    expect(await expose(host)).toBe(0);

    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([
      'tailscale serve --bg --https=443 http://127.0.0.1:4601',
      'tailscale serve --bg --https=8443 http://127.0.0.1:4602',
      'systemctl --user restart prdm-server.service',
    ]);
    expect(readEnv()).toBe(EXPOSED_ENV);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    expect(host.urls).toEqual([
      'http://127.0.0.1:4601/api/health',
      `${ORIGIN}/api/health`,
      `${ORIGIN}/api/auth/get-session`,
      `${ORIGIN}:8443/d/verificacion/index.html`,
    ]);
    expect(output.join('\n')).toContain(ORIGIN);
    expect(output.join('\n')).not.toContain(SECRET);
    expect(readFileSync(statePath, 'utf8')).not.toContain(SECRET);
  });

  test('never uses funnel, stop or disable', async () => {
    const host = fakeHost();
    await expose(host);
    await expose(host, ['--revert']);
    expect(host.calls.join('\n')).not.toMatch(/funnel|systemctl .*\b(stop|disable)\b|serve reset/);
  });

  test('is idempotent and keeps the original values for --revert', async () => {
    const host = fakeHost();
    await expose(host);

    expect(await expose(host)).toBe(0);
    expect(readEnv()).toBe(EXPOSED_ENV);
    expect(host.calls.filter((call) => call.startsWith('tailscale serve --bg'))).toHaveLength(2);

    expect(await expose(host, ['--revert'])).toBe(0);
    expect(readEnv()).toBe(ENV);
  });

  test('preserves CRLF endings and export prefixes of untouched lines', async () => {
    const crlf = 'export OTHER=1\r\nPRDM_PUBLIC_URL=http://127.0.0.1:4601\r\nPRDM_TRUSTED_ORIGINS=http://127.0.0.1:4601';
    writeFileSync(envPath, crlf);

    expect(await expose(fakeHost())).toBe(0);

    expect(readEnv()).toBe(
      `export OTHER=1\r\nPRDM_PUBLIC_URL=${ORIGIN}\r\nPRDM_TRUSTED_ORIGINS=http://127.0.0.1:4601,${ORIGIN}\r\nPRDM_TRUST_PROXY=1\r\nPRDM_PREVIEW_URL=${ORIGIN}:8443\r\n`,
    );
  });

  test('--dry-run only reads: no mutating command, no file written, no secret printed', async () => {
    const host = fakeHost();

    expect(await expose(host, ['--dry-run'])).toBe(0);

    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([]);
    expect(readEnv()).toBe(ENV);
    expect(existsSync(statePath)).toBe(false);
    expect(output.join('\n')).toContain('tailscale serve --bg --https=443 http://127.0.0.1:4601');
    expect(output.join('\n')).toContain(`PRDM_PUBLIC_URL=${ORIGIN}`);
    expect(output.join('\n')).not.toContain(SECRET);
  });

  test.each([['--dryrun'], ['--help-me']])('rejects the unknown argument %s without doing anything', async (flag) => {
    const host = fakeHost();
    expect(await expose(host, [flag])).toBe(2);
    expect(host.calls).toEqual([]);
  });

  test.each<[string, FakeOptions, RegExp]>([
    ['tailscale is down', { backend: 'Stopped' }, /tailscale up/],
    ['https certificates are disabled', { certDomains: [] }, /HTTPS/],
    ['443 already serves something else', { serveConfig: ourConfig(9999) }, /443/],
    ['funnel is enabled on 443', { serveConfig: { ...ourConfig(), AllowFunnel: { [`${HOST}:443`]: true } } }, /funnel/i],
    ['8443 already serves something else', { serveConfig: withPort({}, '8443', 'http://127.0.0.1:9999') }, /8443/],
    ['funnel is enabled on 8443', { serveConfig: { AllowFunnel: { [`${HOST}:8443`]: true } } }, /funnel/i],
    ['443 is a raw TCP forward', { serveConfig: { TCP: { '443': { TCPForward: '127.0.0.1:22' } } } }, /443/],
  ])('aborts without changes when %s', async (_name, options, message) => {
    const host = fakeHost(options);

    expect(await expose(host)).toBe(1);

    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([]);
    expect(readEnv()).toBe(ENV);
    expect(output.join('\n')).toMatch(message);
  });

  const funnelOn = (port: number, proxy: string) => ({
    TCP: { [port]: { HTTPS: true } },
    Web: { [`${HOST}:${port}`]: { Handlers: { '/api': { Proxy: proxy } } } },
    AllowFunnel: { [`${HOST}:${port}`]: true },
  });

  test.each<[string, Record<string, unknown>]>([
    ['another https port', funnelOn(8443, 'http://127.0.0.1:4601')],
    ['a localhost proxy', funnelOn(10000, 'http://localhost:4601/')],
    ['a raw TCP forward', { TCP: { '8443': { TCPForward: '127.0.0.1:4601' } }, AllowFunnel: { [`${HOST}:8443`]: true } }],
    ['a foreground session', { Foreground: { abc: funnelOn(8443, 'http://127.0.0.1:4601') } }],
  ])('aborts when a funnel reaches the server port through %s', async (_name, serveConfig) => {
    const host = fakeHost({ serveConfig });

    expect(await expose(host)).toBe(1);

    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([]);
    expect(readEnv()).toBe(ENV);
    expect(output.join('\n')).toMatch(/funnel/i);
  });

  test('ignores a funnel that serves a different local port', async () => {
    expect(await expose(fakeHost({ serveConfig: funnelOn(10000, 'http://127.0.0.1:9999') }))).toBe(0);
  });

  test('publishes the preview port the .env asks for', async () => {
    writeFileSync(envPath, `${ENV}PRDM_PREVIEW_PORT=4700\n`);
    const host = fakeHost();

    expect(await expose(host)).toBe(0);

    expect(host.calls).toContain('tailscale serve --bg --https=8443 http://127.0.0.1:4700');
  });

  test('adds the preview to a server exposed before it existed, and reverts both', async () => {
    const before = `${ENV.replace('PRDM_PUBLIC_URL=http://127.0.0.1:4601', `PRDM_PUBLIC_URL=${ORIGIN}`)}PRDM_TRUST_PROXY=1\n`;
    writeFileSync(envPath, before);
    mkdirSync(dirname(statePath), { recursive: true });
    const lines = { PRDM_PUBLIC_URL: ['PRDM_PUBLIC_URL=http://127.0.0.1:4601'], PRDM_TRUSTED_ORIGINS: ['PRDM_TRUSTED_ORIGINS="http://127.0.0.1:4601,http://localhost:5173"'], PRDM_TRUST_PROXY: [] };
    writeFileSync(statePath, JSON.stringify({ version: 1, serveAdded: true, lines }));
    const host = fakeHost({ serveConfig: ourConfig() });

    expect(await expose(host)).toBe(0);
    expect(readEnv()).toContain(`PRDM_PREVIEW_URL=${ORIGIN}:8443`);
    expect(await expose(host, ['--revert'])).toBe(0);

    expect(readEnv()).toBe(ENV);
    expect(host.calls).toContain('tailscale serve --https=443 off');
    expect(host.calls).toContain('tailscale serve --https=8443 off');
  });

  test.each(['0.0.0.0', '::', '100.101.102.103', 'dev-box'])('refuses when PRDM_SERVER_HOST is %s', async (value) => {
    const content = `${ENV}PRDM_SERVER_HOST=${value}\n`;
    writeFileSync(envPath, content);
    const host = fakeHost();

    expect(await expose(host)).toBe(1);

    expect(host.calls).toEqual([]);
    expect(readEnv()).toBe(content);
    expect(output.join('\n')).toMatch(/PRDM_SERVER_HOST.*loopback/);
  });

  test.each(['127.0.0.1', 'localhost', '::1'])('accepts PRDM_SERVER_HOST=%s', async (value) => {
    writeFileSync(envPath, `${ENV}PRDM_SERVER_HOST=${value}\n`);
    expect(await expose(fakeHost())).toBe(0);
  });

  test('leaves no temporary copy of .env behind when writing it fails', async () => {
    // A directory in place of .env makes the final rename fail, after the temporary file was written.
    const host = fakeHost({
      onServe: () => {
        rmSync(envPath);
        mkdirSync(join(envPath, 'blocker'), { recursive: true });
      },
    });

    expect(await expose(host)).toBe(1);

    expect(readdirSync(dir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  test('git ignores the temporary copy of .env', () => {
    const gitignore = readFileSync(join(import.meta.dirname, '../../../../.gitignore'), 'utf8');
    expect(gitignore.split('\n')).toContain('.env.tmp-*');
  });

  test('explains the operator setup when tailscale denies access, leaving .env untouched', async () => {
    const host = fakeHost({ serveFails: 'Access denied: serve config denied' });

    expect(await expose(host)).toBe(1);

    expect(output.join('\n')).toContain('sudo tailscale set --operator=$USER');
    expect(readEnv()).toBe(ENV);
    expect(existsSync(statePath)).toBe(false);
    expect(host.calls.join('\n')).not.toContain('restart');
  });

  test.each<[string, FakeOptions]>([
    ['the restart fails', { restartFails: true }],
    ['the server still rejects the new Host', { httpsAuthStatus: 404 }],
  ])('rolls everything back when %s', async (_name, options) => {
    const host = fakeHost(options);

    expect(await expose(host)).toBe(1);

    expect(readEnv()).toBe(ENV);
    expect(existsSync(statePath)).toBe(false);
    expect(host.calls).toContain('tailscale serve --https=443 off');
    expect(host.calls.filter((call) => call.includes('restart'))).toHaveLength(2);
  });

  test('turns the first port off again when the second cannot be published', async () => {
    const host = fakeHost();
    const run = (command: string, args: string[]) =>
      args.includes('--https=8443') && args.includes('--bg') ? { status: 1, stdout: '', stderr: 'port unavailable' } : host.run(command, args);

    expect(await expose({ ...host, run })).toBe(1);

    expect(host.calls).toContain('tailscale serve --https=443 off');
    expect(host.calls.join('\n')).not.toContain('restart');
    expect(readEnv()).toBe(ENV);
  });

  test('does not publish anything when the saved state is unreadable', async () => {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, '{not json');
    const host = fakeHost();

    expect(await expose(host)).toBe(1);

    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([]);
    expect(readEnv()).toBe(ENV);
  });

  test('fails clearly when .env is missing', async () => {
    rmSync(envPath);
    expect(await expose(fakeHost())).toBe(1);
    expect(output.join('\n')).toContain(envPath);
  });
});

describe('--revert', () => {
  test('restores the original lines, turns serve off and restarts', async () => {
    const host = fakeHost();
    await expose(host);
    host.calls.length = 0;

    expect(await expose(host, ['--revert'])).toBe(0);

    expect(readEnv()).toBe(ENV);
    expect(existsSync(statePath)).toBe(false);
    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([
      'tailscale serve --https=443 off',
      'tailscale serve --https=8443 off',
      'systemctl --user restart prdm-server.service',
    ]);
  });

  test('keeps a serve config that existed before the script ran', async () => {
    const host = fakeHost({ serveConfig: bothConfig() });
    await expose(host);

    expect(await expose(host, ['--revert'])).toBe(0);

    expect(host.calls.join('\n')).not.toMatch(/ off/);
    expect(readEnv()).toBe(ENV);
  });

  test('--dry-run changes nothing', async () => {
    const host = fakeHost();
    await expose(host);
    host.calls.length = 0;

    expect(await expose(host, ['--revert', '--dry-run'])).toBe(0);

    expect(host.calls.filter((call) => MUTATING.test(call))).toEqual([]);
    expect(readEnv()).toBe(EXPOSED_ENV);
    expect(existsSync(statePath)).toBe(true);
    expect(output.join('\n')).not.toContain(SECRET);
  });

  test('restores .env when tailscale is down, and turns serve off on the next run', async () => {
    const host = fakeHost();
    await expose(host);
    host.tailscaleDown();
    host.calls.length = 0;

    expect(await expose(host, ['--revert'])).toBe(1);

    expect(readEnv()).toBe(ENV);
    expect(host.calls).toContain('systemctl --user restart prdm-server.service');
    expect(existsSync(statePath)).toBe(true);
    expect(output.join('\n')).toMatch(/tailscale.*--revert/s);

    host.tailscaleDown(false);
    expect(await expose(host, ['--revert'])).toBe(0);
    expect(host.calls).toContain('tailscale serve --https=443 off');
    expect(readEnv()).toBe(ENV);
    expect(existsSync(statePath)).toBe(false);
  });

  test('fails without saved state', async () => {
    const host = fakeHost();
    expect(await expose(host, ['--revert'])).toBe(1);
    expect(host.calls).toEqual([]);
  });
});
