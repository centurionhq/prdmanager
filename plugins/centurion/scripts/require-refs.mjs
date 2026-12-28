#!/usr/bin/env node
/**
 * PreToolUse hook on Bash (WO-861): in a repository linked to prdm (`.prdm.yaml`), blocks a `git commit` whose
 * message has no `Refs: WO-<n>` line. A message it cannot determine is let through with a notice, and so is
 * any failure of the hook itself. It neither runs the command nor touches the repository or its configuration.
 * https://code.claude.com/docs/en/hooks#pretooluse-decision-control
 */
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { inspectCommits } from './lib/commit-message.mjs';
import { findPrdmProject } from './lib/prdm-project.mjs';

const HINT = 'Agregá al final del mensaje una línea "Refs: WO-<número>" con la Work Order en la que estás trabajando.';
const BLOCKED = `No se puede hacer el commit: este repositorio está vinculado a Centurion y el mensaje no tiene la línea "Refs: WO-<número>". ${HINT}`;
const UNKNOWN = `Centurion no pudo determinar el mensaje de este commit, así que no lo bloquea ni lo verificó. Comprobá que tenga la línea "Refs: WO-<número>".`;

const linked = (dir) => findPrdmProject(dir).state === 'linked';

function judge(command, cwd) {
  let commits;
  try {
    commits = inspectCommits(command, cwd);
  } catch {
    return /\bgit\b[\s\S]*\bcommit\b/.test(command) && linked(cwd) ? 'unknown' : 'ok';
  }
  const verdicts = commits.map(({ dir, verdict }) => {
    // Without knowing the repository, only the session's own says whether this could be a prdm commit.
    if (dir === null) return verdict !== 'ok' && linked(cwd) ? 'unknown' : 'ok';
    return linked(dir) ? verdict : 'ok';
  });
  return ['missing', 'unknown'].find((verdict) => verdicts.includes(verdict)) ?? 'ok';
}

function emit(output) {
  process.stdout.write(JSON.stringify(output));
}

/** The hook's input; unreadable input has nothing to check. */
async function readInput() {
  try {
    return JSON.parse(await text(process.stdin)) ?? {};
  } catch {
    return {};
  }
}

const { cwd, tool_input: toolInput } = await readInput();
const command = toolInput?.command;
if (typeof command === 'string' && typeof cwd === 'string' && command.includes('commit')) {
  const verdict = judge(command, cwd);
  if (verdict === 'missing') {
    emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: BLOCKED } });
  } else if (verdict === 'unknown') {
    emit({ systemMessage: UNKNOWN, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: UNKNOWN } });
  }
}
