import { Command, CommanderError } from 'commander';
import { register as registerCheckCommands } from './commands/check.js';
import { register as registerHooksCommands } from './commands/hooks.js';
import { register as registerLinkCommands } from './commands/link.js';
import { register as registerLoginCommands } from './commands/login.js';
import { register as registerMcpProxyCommands } from './commands/mcp-proxy.js';
import { register as registerSyncCommands } from './commands/sync.js';
import { CliError, messageOf } from './errors.js';

export interface CliDeps {
  root: string;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const REGISTRARS = [registerCheckCommands, registerHooksCommands, registerLinkCommands, registerLoginCommands, registerMcpProxyCommands, registerSyncCommands];

export function createProgram(deps: CliDeps): Command {
  const program = new Command();
  program
    .name('prdm')
    .description('prdm CLI: links a repository to its remote project and enforces its commit policy')
    .exitOverride()
    .configureOutput({
      writeOut: (str) => deps.stdout(str),
      writeErr: (str) => deps.stderr(str),
    });

  for (const registrar of REGISTRARS) registrar(program, deps);

  return program;
}

function handleCliError(err: unknown, deps: CliDeps): number {
  if (err instanceof CommanderError) return err.exitCode;
  deps.stderr(messageOf(err));
  return err instanceof CliError ? err.exitCode : 1;
}

export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const program = createProgram(deps);
  try {
    await program.parseAsync(argv as string[]);
    return 0;
  } catch (err) {
    return handleCliError(err, deps);
  }
}
