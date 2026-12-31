/** The binaries the journeys run, built by `scripts/run-db-tests.mjs`. */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const DEBUG = resolve(ROOT, process.env.CARGO_TARGET_DIR || 'target', 'debug');

export function binary(name: string): string {
  const path = resolve(DEBUG, name);
  if (!existsSync(path)) throw new Error(`${path} not found; run "cargo build -p prdm-server --bins --example e2e_seed" first`);
  return path;
}

/** Only what is named: nothing of this machine's `.env` reaches a process of a journey. */
export function onlyEnv(env: Record<string, string>): Record<string, string> {
  const inherited = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
  return { ...Object.fromEntries(inherited.flatMap((key) => (process.env[key] ? [[key, process.env[key]!]] : []))), ...env };
}

/** One request to `crates/server/examples/e2e_seed.rs`. */
export function seedCommand<T = Record<string, never>>(request: Record<string, unknown>): T {
  const output = execFileSync(binary('examples/e2e_seed'), { input: JSON.stringify(request), env: onlyEnv({}), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(output) as T;
}
