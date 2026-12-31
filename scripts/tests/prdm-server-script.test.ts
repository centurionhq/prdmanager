import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../prdm-server.mjs');
let root = '';

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs the launcher from a copy of the repository layout, with a `cargo` that only reports what it got. */
function run(env: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), 'prdm-launcher-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'bin'));
  copyFileSync(SCRIPT, join(root, 'scripts', 'prdm-server.mjs'));
  writeFileSync(join(root, '.env'), 'PRDM_FROM_FILE=file\nPRDM_ALREADY_SET=file\n');
  writeFileSync(join(root, 'bin', 'cargo'), '#!/bin/sh\necho "$* $PRDM_FROM_FILE $PRDM_ALREADY_SET"\n');
  chmodSync(join(root, 'bin', 'cargo'), 0o755);
  return execFileSync(process.execPath, [join(root, 'scripts', 'prdm-server.mjs'), 'migrate'], {
    env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, ...env },
    encoding: 'utf8',
  }).trim();
}

describe('scripts/prdm-server.mjs', () => {
  it('passes the command to prdm-server with .env loaded, and what is already set wins', () => {
    expect(run({ PRDM_ALREADY_SET: 'shell' })).toBe('run -p prdm-server -- migrate file shell');
  });
});
