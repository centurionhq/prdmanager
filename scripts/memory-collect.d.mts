import type { MemoryRow } from './memory-lib.mjs';

export interface CollectDeps {
  exec: (command: string, args: string[]) => Promise<string>;
  readFile: (path: string) => Promise<string>;
}

export declare function assertSupportedHost(deps: CollectDeps, platform: string): Promise<void>;
export declare function collectContainers(deps: CollectDeps, options: { copies: string[] }): Promise<MemoryRow[]>;
