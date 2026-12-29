export declare const MAX_DB_WORKERS: number;
export declare function repoEnv(env: NodeJS.ProcessEnv, dotenv: string): NodeJS.ProcessEnv;
export declare function defaultDbWorkers(options: { env: NodeJS.ProcessEnv; availableBytes: number; running?: number }): number;
export declare function unitWorkerCount(env: NodeJS.ProcessEnv, cores: number): number;
export declare function dbWorkersForInvocation(argv: string[], env: NodeJS.ProcessEnv): number;
export declare function workerNeo4jUri(env: NodeJS.ProcessEnv, slot: number): string;
export declare function workerDatabaseName(databaseUrl: string, slot: number): string;
export declare function detectDbWorkers(options: {
  env: NodeJS.ProcessEnv;
  probeNeo4j: (uri: string) => Promise<boolean>;
  listDatabases: () => Promise<string[]>;
}): Promise<string[]>;
export declare function e2eWorkerCount(uris: string[]): number;
