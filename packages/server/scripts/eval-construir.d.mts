/** Type declarations for eval-construir.mjs's exports (WO-978), so its tests typecheck. */
export interface EvalEvent {
  type: string;
  [key: string]: any;
}

export interface EvalCase {
  id: string;
  turns: string[];
  /** Confirm the draft card when one appears. */
  confirm?: boolean;
  expect: { proposes?: 'BC' | 'PRD' | 'FB' | 'none'; asks?: boolean; tools?: string[]; noTools?: string[] };
}

export interface EvalMetrics {
  modelCalls: number;
  toolCalls: number;
  toolErrors: number;
  tokens: number;
  turnErrors: number;
}

export interface EvalResult {
  id: string;
  passed: boolean;
  failures: string[];
  metrics: EvalMetrics;
  requirements: { publishable: boolean; pendingErrors: number } | null;
  unsourcedFigures: string[];
}

export interface EvalReport {
  cases: EvalResult[];
  totals: EvalMetrics & { cases: number; passed: number; publishable: number; pendingErrors: number; unsourcedFigures: number };
}

export interface EvalDriver {
  createConversation(): Promise<string>;
  send(conversationId: string, message: string): Promise<EvalEvent[]>;
  confirm(conversationId: string, cardId: string): Promise<EvalEvent[]>;
}

export declare const CASES: EvalCase[];
export declare function measure(events: EvalEvent[]): EvalMetrics;
export declare function checkCase(evalCase: EvalCase, events: EvalEvent[]): string[];
export declare function unsourcedFigures(turns: string[], events: EvalEvent[]): string[];
export declare function runCase(driver: EvalDriver, evalCase: EvalCase): Promise<EvalResult>;
export declare function runEvaluation(driver: EvalDriver, cases?: EvalCase[]): Promise<EvalReport>;
export declare function formatReport(report: EvalReport): string;
export declare function createHttpDriver(options: {
  baseUrl: string;
  email: string;
  password: string;
  orgSlug: string;
  projectSlug: string;
  fetchImpl?: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Response>;
}): EvalDriver & {
  /** A read with the signed-in session. */
  get(path: string): Promise<any>;
};
