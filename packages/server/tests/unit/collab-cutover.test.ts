/** WO-1349: the order of `scripts/collab-cutover.sh`, against fakes of systemd, the owner switch and curl. */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { makeTmpDir, removeDir } from '@prdm/testkit';
import { afterEach, beforeEach, expect, test } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../../../../scripts/collab-cutover.sh');

let dir: string;

beforeEach(() => {
  dir = makeTmpDir();
  for (const [name, body] of [
    ['systemctl', 'echo "systemctl $*" >>"$LOG"; [ -z "$NO_COLLAB_UNIT" ] || case "$*" in *prdm-collab*) exit 1 ;; esac'],
    ['owner', 'echo "owner $*" >>"$LOG"; [ "$1" != "$OWNER_FAILS" ]'],
    ['curl', 'printf 401'],
  ] as const) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(join(dir, '.env'), `PRDM_COLLAB_INTERNAL_SECRET=${'s'.repeat(32)}\n`);
});

afterEach(() => removeDir(dir));

function run(target: string, extra: Record<string, string> = {}) {
  const result = spawnSync(SCRIPT, [target], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, LOG: join(dir, 'log'), SYSTEMCTL: join(dir, 'systemctl'), COLLAB_OWNER_CMD: join(dir, 'owner'), CURL: join(dir, 'curl'), UNIT_DIR: join(dir, 'units'), ENV_FILE: join(dir, '.env'), ...extra },
  });
  const calls = existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : [];
  return { status: result.status, calls, dropin: join(dir, 'units/prdm-gateway.service.d/collab.conf') };
}

const at = (calls: string[], call: string) => calls.findIndex((line) => line === call);

test('the cutover switches the owner only with Node stopped, and routes /collab to Rust', () => {
  const { status, calls, dropin } = run('rust');

  expect(status).toBe(0);
  expect(at(calls, 'systemctl stop prdm-server.service')).toBeLessThan(at(calls, 'owner rust'));
  expect(at(calls, 'owner rust')).toBeLessThan(at(calls, 'systemctl start prdm-server.service'));
  expect(readFileSync(dropin, 'utf8')).toContain('PRDM_GATEWAY_COLLAB_UPSTREAM=http://127.0.0.1:4612');
});

test('the rollback stops both writers before it switches, and removes the route', () => {
  run('rust');
  const { status, calls, dropin } = run('node');

  expect(status).toBe(0);
  const back = calls.slice(calls.lastIndexOf('owner status', calls.length - 2) + 1);
  expect(at(back, 'systemctl disable --now prdm-collab.service')).toBeLessThan(at(back, 'owner node'));
  expect(at(back, 'systemctl stop prdm-server.service')).toBeLessThan(at(back, 'owner node'));
  expect(existsSync(dropin)).toBe(false);
});

test('the rollback brings Node back when the Rust unit was never installed', () => {
  const { status, calls } = run('node', { NO_COLLAB_UNIT: '1' });

  expect(status).toBe(0);
  expect(calls).toContain('systemctl start prdm-server.service');
});

test('a switch that fails stops there, without starting Node on a half done cutover', () => {
  const { status, calls, dropin } = run('rust', { OWNER_FAILS: 'rust' });

  expect(status).not.toBe(0);
  expect(calls).not.toContain('systemctl start prdm-server.service');
  expect(existsSync(dropin)).toBe(false);
});

test('the live document routes are switched on for the gateway and Node together, and the rollback removes both', () => {
  expect(run('livedoc')).toMatchObject({ status: 1, calls: [] });
  run('rust');
  const on = run('livedoc');
  const files = ['prdm-gateway', 'prdm-server'].map((unit) => join(dir, `units/${unit}.service.d/livedoc.conf`));

  expect(on.status).toBe(0);
  for (const file of files) expect(readFileSync(file, 'utf8')).toContain('Environment=PRDM_GATEWAY_LIVEDOC=1');
  expect(on.calls.slice(-3)).toEqual(['systemctl daemon-reload', 'systemctl restart prdm-gateway.service', 'systemctl restart prdm-server.service']);

  expect(run('node').status).toBe(0);
  for (const file of files) expect(existsSync(file)).toBe(false);
});

test('without the shared secret nothing is touched', () => {
  writeFileSync(join(dir, '.env'), '');

  expect(run('rust')).toMatchObject({ status: 1, calls: [] });
});
