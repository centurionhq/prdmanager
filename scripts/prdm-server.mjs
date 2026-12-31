#!/usr/bin/env node
/**
 * Runs a `prdm-server` command (`migrate`, `bootstrap-superadmin`, ...) from the sources with the
 * repository's `.env` loaded. Variables already in the environment win; without `.env` only those are used.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const envFile = resolve(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { status, error } = spawnSync('cargo', ['run', '-p', 'prdm-server', '--', ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (error) console.error(`cannot run cargo: ${error.message}`);
process.exit(status ?? 1);
