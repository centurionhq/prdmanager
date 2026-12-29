export interface DesignEvalCase {
  id: string;
  kind: string;
  message: string;
}
export interface DesignEvalResult {
  id: string;
  passed: boolean;
  failures: string[];
  tokens: number;
  files: number;
  bytes: number;
  seconds: number;
}
export interface DesignEvalDriver {
  createConversation(): Promise<string>;
  send(conversationId: string, message: string): Promise<any[]>;
  confirm(conversationId: string, cardId: string): Promise<any[]>;
  jobs(conversationId: string): Promise<{ jobs: { designId: string; status: string; errorCode: string | null }[]; quota: { design: { used: number } } | null }>;
  files(designId: string): Promise<{ path: string; bytes: number }[]>;
}
export interface DesignEvalReport {
  cases: DesignEvalResult[];
  totals: { cases: number; passed: number; tokens: number; seconds: number };
}
export const CASES: DesignEvalCase[];
export const SKILL_CASES: (DesignEvalCase & { skill: string })[];
export const SKILL_INDEX_BUDGET_BYTES: number;
export function runCase(driver: DesignEvalDriver, evalCase: DesignEvalCase, timing?: { pollMs: number; timeoutMs: number }): Promise<DesignEvalResult>;
export function runEvaluation(driver: DesignEvalDriver, cases?: DesignEvalCase[], timing?: { pollMs: number; timeoutMs: number }): Promise<DesignEvalReport>;
export function formatReport(report: DesignEvalReport): string;
export function createDesignDriver(options: { baseUrl: string; email: string; password: string; orgSlug: string; projectSlug: string; fetchImpl?: (url: string, init?: any) => Promise<Response> }): DesignEvalDriver;
