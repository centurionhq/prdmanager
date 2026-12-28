#!/usr/bin/env node
/**
 * PreToolUse hook on the MCP tool `complete_work_order` (WO-842): blocks the call unless `commit_sha` names a
 * commit of the repository in the session's cwd whose message references the Work Order in a `Refs:` line.
 * Read-only, dependency-free. https://code.claude.com/docs/en/hooks#pretooluse-decision-control
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SHA_PATTERN = /^[0-9a-f]{7,40}$/;
const WORK_ORDER_PATTERN = /^WO-\d+$/;
const GIT_TIMEOUT_MS = 10_000;

/** A reason to deny the tool call, worded for the agent and the user. */
class Denial extends Error {}

/** Runs a read-only git command in `cwd`. Inherited GIT_DIR/GIT_WORK_TREE would override the cwd, so they go. */
async function git(cwd, args) {
  const { GIT_DIR, GIT_WORK_TREE, ...env } = process.env;
  const { stdout } = await run('git', ['--no-replace-objects', ...args], { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 });
  return stdout;
}

/** Same rule as the server's `parseRefs` (packages/core/src/sync/git.ts), so both accept the same commits. */
function references(message, id) {
  return message.split('\n').some((line) => {
    const trimmed = line.trimStart();
    if (trimmed.slice(0, 5).toLowerCase() !== 'refs:') return false;
    return trimmed
      .slice(5)
      .split(/[\s,;]+/)
      .some((token) => token.replace(/[.,;:)]+$/, '') === id);
  });
}

async function assertRepository(cwd) {
  if (typeof cwd !== 'string' || !existsSync(cwd)) throw new Denial('no se encontró el directorio de la sesión, así que no se puede verificar el commit.');
  try {
    await git(cwd, ['rev-parse', '--git-dir']);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Denial('git no está disponible (no se encontró el ejecutable en el PATH), así que no se puede verificar el commit.');
    throw new Denial(`${cwd} no es un repositorio git utilizable, así que no se puede verificar el commit. ${String(error.stderr ?? error.message).trim()}`);
  }
}

/** Resolves `sha` to a full commit sha. The prefix check rejects a branch or tag that merely looks like hex. */
async function resolveCommit(cwd, sha) {
  const missing = new Denial(`el commit ${sha} no existe en el repositorio de ${cwd} (o el sha abreviado es ambiguo). Hacé el commit y pasá su sha.`);
  let full;
  try {
    full = (await git(cwd, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`])).trim();
  } catch {
    throw missing;
  }
  if (!full.startsWith(sha)) throw missing;
  return full;
}

async function verify(input) {
  const { id, commit_sha: sha } = input.tool_input ?? {};
  if (typeof id !== 'string' || !WORK_ORDER_PATTERN.test(id)) throw new Denial('id de Work Order inválido: se espera el formato WO-<número>.');
  if (sha === undefined || sha === null || sha === '') {
    throw new Denial(`falta commit_sha. Hacé un commit con el trailer "Refs: ${id}" y pasá su sha para cerrar la orden.`);
  }
  if (typeof sha !== 'string' || !SHA_PATTERN.test(sha)) throw new Denial('commit_sha inválido: se esperan de 7 a 40 caracteres hexadecimales en minúscula.');

  await assertRepository(input.cwd);
  const full = await resolveCommit(input.cwd, sha);
  const message = await git(input.cwd, ['log', '-1', '--no-show-signature', '--format=%B', full, '--']);
  if (!references(message, id)) {
    throw new Denial(`el commit ${sha} no referencia ${id}. Agregale al mensaje el trailer "Refs: ${id}" (o pasá el sha del commit que ya lo tiene).`);
  }
}

async function readInput() {
  try {
    const input = JSON.parse(await text(process.stdin));
    if (input !== null && typeof input === 'object') return input;
  } catch {
    // Falls through to the denial below.
  }
  throw new Denial('no se pudo leer la entrada del hook.');
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `No se puede cerrar la Work Order: ${reason}` },
    }),
  );
}

try {
  await verify(await readInput());
} catch (error) {
  deny(error instanceof Denial ? error.message : `error inesperado al verificar el commit: ${error.message}`);
}
