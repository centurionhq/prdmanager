export declare const MAX_DB_WORKERS: number;
export declare function repoEnv(env: NodeJS.ProcessEnv, dotenv: string): NodeJS.ProcessEnv;
export declare function defaultDbWorkers(env: NodeJS.ProcessEnv, cores: number): number;
export declare function unitWorkerCount(env: NodeJS.ProcessEnv, cores: number): number;
export declare function dbWorkersForInvocation(argv: string[], env: NodeJS.ProcessEnv): number;
export declare function workerDatabaseName(databaseUrl: string, slot: number): string;
export declare function detectDbWorkers(options: { env: NodeJS.ProcessEnv; listDatabases: () => Promise<string[]> }): Promise<number>;
export declare function e2eWorkerCount(workers: number): number;
