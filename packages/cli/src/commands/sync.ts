import type { Command } from 'commander';
import { detectProjectFileMode, type RemoteProjectFile } from '@prdm/core';
import { CliError } from '../errors.js';
import type { CliDeps } from '../program.js';
import { runRemoteAck, runRemoteSync } from '../remote/sync.js';

/** Drift is the server's to detect: without a linked project there is nothing to ask. */
function remoteProject(deps: CliDeps): RemoteProjectFile {
  const mode = detectProjectFileMode(deps.root);
  if (mode.kind !== 'remote') throw new CliError('this repository is not linked to a remote project; run `prdm link <org>/<project> --server <url>`');
  return mode.file;
}

export function register(program: Command, deps: CliDeps): void {
  const sync = program
    .command('sync')
    .description('report the code of this repository to its project and show the drift')
    .option('--check', 'exit with a non-zero status when blocking issues are found')
    .option('--json', 'print the refresh report as JSON')
    .action((options: { check?: boolean; json?: boolean }) => runRemoteSync(deps.root, remoteProject(deps), options, { stdout: deps.stdout, env: process.env }));

  sync
    .command('ack')
    .description('acknowledge a node (or "all") as the new baseline')
    .argument('<target>', 'node id or "all"')
    .option('--reason <text>', 'why this re-baseline is correct (required)')
    .action((target: string, options: { reason?: string }) => runRemoteAck(deps.root, remoteProject(deps), target, options, { stdout: deps.stdout, env: process.env }));
}
