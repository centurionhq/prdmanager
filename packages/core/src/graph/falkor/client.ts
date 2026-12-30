import { FalkorDB } from 'falkordb';

export interface FalkorConfig {
  host: string;
  port: number;
  password: string;
  /** Keeps the graphs of one user of a shared instance apart from the rest (test runs). */
  namespace?: string;
}

const PROJECT_KEY = /^prdm:(?:([^:{}]+):)?\{prj_[0-9a-f]{16}\}$/;

export const graphKey = (projectId: string, namespace?: string): string => `prdm:${namespace ? `${namespace}:` : ''}{${projectId}}`;

export const isProjectKey = (key: string, namespace?: string): boolean => {
  const match = PROJECT_KEY.exec(key);
  return match !== null && match[1] === (namespace || undefined);
};

type Param = null | string | number | boolean | Param[] | { [key: string]: Param };

/**
 * The client writes parameters into the query text: it escapes strings but not map keys, throws on `undefined`,
 * and a NUL character makes the query fail.
 */
export function cleanParam(value: unknown): Param {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.replaceAll('\0', '');
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(cleanParam);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => {
      if (!/^[A-Za-z_]\w*$/.test(key)) throw new Error(`invalid graph property name: ${JSON.stringify(key)}`);
      return [key, cleanParam(item)];
    }),
  );
}

const cleanParams = (params: Record<string, unknown>) => cleanParam(params) as Record<string, Param>;

const CONNECT_ATTEMPTS = 3;

/** One lazily opened connection shared by every project: `connect` stays synchronous for the callers. */
export class FalkorConnection {
  private opened: Promise<FalkorDB> | null = null;

  constructor(private readonly config: FalkorConfig) {}

  keyFor(projectId: string): string {
    return graphKey(projectId, this.config.namespace);
  }

  ownsKey(key: string): boolean {
    return isProjectKey(key, this.config.namespace);
  }

  db(): Promise<FalkorDB> {
    this.opened ??= this.open().catch((error: unknown) => {
      this.opened = null;
      throw error;
    });
    return this.opened;
  }

  private async open(): Promise<FalkorDB> {
    let ready = false;
    const db = await FalkorDB.connect({
      password: this.config.password,
      socket: {
        host: this.config.host,
        port: this.config.port,
        // Fail fast while first connecting; once connected, keep trying through a restart of the server.
        reconnectStrategy: (retries: number) => (!ready && retries >= CONNECT_ATTEMPTS ? new Error('FalkorDB is unreachable') : Math.min(retries * 100, 2000)),
      },
      // A command issued while disconnected fails instead of waiting in a queue.
      disableOfflineQueue: true,
    } as Parameters<typeof FalkorDB.connect>[0]);
    ready = true;
    // Failures reach the caller through the command that hit them; without a listener the event kills the process.
    db.on('error', () => {});
    return db;
  }

  /** Reads of a project that was never written have no graph to read: they return no rows. */
  async read<T>(key: string, query: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T[]> {
    const graph = (await this.db()).selectGraph(key);
    try {
      const reply = await graph.roQuery<T>(query, { params: cleanParams(params), ...(timeoutMs === undefined ? {} : { TIMEOUT: timeoutMs }) });
      return reply.data ?? [];
    } catch (error) {
      if (/empty key/.test((error as Error).message)) return [];
      throw error;
    }
  }

  async write(key: string, query: string, params: Record<string, unknown> = {}): Promise<void> {
    await (await this.db()).selectGraph(key).query(query, { params: cleanParams(params) });
  }

  async exists(key: string): Promise<boolean> {
    return (await (await this.db()).list()).includes(key);
  }

  async close(): Promise<void> {
    const opened = this.opened;
    this.opened = null;
    if (opened) await (await opened).close();
  }
}
