export declare function parseByteValue(text: string, label: string): number;
export declare function parseMemoryStat(text: string): { inactiveFile: number };
export declare function containerBytes(files: { current: string; stat: string; swap: string }): number;
export declare function parseSmapsRollup(text: string): number;

export type Component = 'server' | 'database' | 'graph' | 'test-services' | 'support' | 'other-node';
export type Metric = 'cgroup' | 'pss';
export type Scenario = 'idle' | 'tests' | 'copies';
export interface MemoryRow { component: Component; instance: string; metric: Metric; bytes: number }
export interface ProcessInfo { pid: number; ppid: number; exe: string | null; argv: string[]; cwd: string | null }
export interface ComponentTotal { component: Component; instances: number; metric: Metric; bytes: number }
export interface Totals { app: number; shared: number }
export interface Target { id: string; label: string; status: 'ok' | 'excede' | 'no aplica'; value: number; limit: number }

export declare const COMPONENTS: Component[];
export declare const MIN_ACTIVE_COPIES: number;
export declare function classifyContainer(service: string): Component | null;
export declare function isInside(root: string, path: string | null): boolean;
export declare function classifyProcesses(processes: ProcessInfo[], options: { copies: string[]; exclude: Set<number> }): { pid: number; component: Component }[];
export declare function measurementPids(processes: ProcessInfo[], selfPid: number): Set<number>;
export declare function testsRunning(processes: ProcessInfo[]): boolean;
export declare function aggregateSamples(samples: MemoryRow[][], mode: 'median' | 'max'): { components: ComponentTotal[]; totals: Totals };
export declare function evaluateTargets(
  scenario: Scenario,
  measured: { totals: Totals; components: ComponentTotal[] },
  context: { activeCopies: number; unmet: boolean },
): Target[];
