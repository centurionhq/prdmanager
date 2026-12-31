#!/usr/bin/env node
/**
 * `npm run dev`: `prdm-collab`, `prdm-server` and the app's Vite dev server, all from the sources, with the
 * configuration of the repository's `.env`. Ctrl+C stops the three.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

const COMMANDS = [
  // prdm-collab reads only the environment; node loads `.env` into it.
  ['cargo', ['run', '-p', 'prdm-server', '--bin', 'prdm-collab']],
  ['cargo', ['run', '-p', 'prdm-server', '--bin', 'prdm-server']],
  ['npm', ['run', 'dev', '--workspace=@prdm/app']],
];

try {
  process.loadEnvFile(resolve(ROOT, '.env'));
} catch (error) {
  console.error(`cannot read .env (see .env.example): ${error.message}`);
  process.exit(1);
}

const children = COMMANDS.map(([command, args]) => spawn(command, args, { cwd: ROOT, stdio: 'inherit' }));
const stop = () => {
  for (const child of children) child.kill('SIGTERM');
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
for (const child of children) {
  child.once('exit', (code) => {
    process.exitCode ||= code ?? 0;
    stop();
  });
}
