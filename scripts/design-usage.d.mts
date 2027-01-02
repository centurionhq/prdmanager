export interface UsageRow {
  job: string;
  status: string;
  createdAt: string;
  /** `null` for a job that never called the model. */
  finish: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  cacheHitTokens?: number | null;
  reasoningTokens?: number | null;
}

export interface Options {
  since?: string;
  until?: string;
  save?: string;
  container?: string;
}

export interface Distribution {
  min: number;
  median: number;
  mean: number;
  max: number;
}

export interface JobUsage {
  status: string;
  createdAt: string;
  calls: number;
  truncatedCalls: number;
  maxConsecutiveTruncated: number;
  promptTokens: number;
  cacheHitTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface Total extends Omit<JobUsage, 'status' | 'createdAt'> {
  jobs: number;
  jobsByStatus: Record<string, number>;
  jobsWithoutCalls: number;
  truncatedPercent: number;
  reasoningPercentOfOutput: number;
  tokensPerJob: Distribution;
  callsPerJob: Distribution;
}

export declare function parseArgs(argv: string[]): Options;
export declare function buildQuery(options?: Options): string;
export declare function summarize(rows: UsageRow[]): { jobs: JobUsage[]; total: Total };
export declare function report(rows: UsageRow[], window?: Options): { window: { since: string | null; until: string | null; firstJob: string | null; lastJob: string | null }; total: Total };
