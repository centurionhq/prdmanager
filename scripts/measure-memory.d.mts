import type { CollectDeps, CopyDeps, ProcessDeps } from './memory-collect.mjs';

export interface CommandDeps extends CollectDeps, CopyDeps, ProcessDeps {
  platform: string;
  release: string;
  memoryBytes: number;
  repo: string;
  cwd: string;
  selfPid: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export declare function run(argv: string[], deps: CommandDeps): Promise<number>;
