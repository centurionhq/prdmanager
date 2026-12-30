import type { MemoryRow } from './memory-lib.mjs';

export interface CollectDeps {
  exec: (command: string, args: string[]) => Promise<string>;
  readFile: (path: string) => Promise<string>;
}

export declare function assertSupportedHost(deps: CollectDeps, platform: string): Promise<void>;
export declare function collectContainers(deps: CollectDeps, options: { copies: string[] }): Promise<MemoryRow[]>;

export interface CopyDeps {
  exec: CollectDeps['exec'];
  realpath: (path: string) => Promise<string>;
}
export interface ProcessDeps {
  readdir: (path: string) => Promise<string[]>;
  readFile: CollectDeps['readFile'];
  readlink: (path: string) => Promise<string>;
}
export interface CopyActivity { path: string; processes: number }

export declare function listCopies(deps: CopyDeps, options: { repo: string; roots: string[] }): Promise<string[]>;
export declare function collectProcesses(
  deps: ProcessDeps,
  options: { copies: string[]; selfPid: number },
): Promise<{ rows: MemoryRow[]; copies: CopyActivity[]; testsRunning: boolean }>;
