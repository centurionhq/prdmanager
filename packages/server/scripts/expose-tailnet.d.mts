/** Declaraciones de expose-tailnet.mjs. */
export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface ExposeTailnetOptions {
  argv?: string[];
  envPath?: string;
  statePath?: string;
  run?: (command: string, args: string[]) => CommandResult;
  fetchImpl?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;
  sleep?: (ms: number) => Promise<void>;
  log?: { info: (line: string) => void; error: (line: string) => void };
}

/** Devuelve el código de salida: 0 ok, 1 falló (sin cambios o ya revertido), 2 argumentos inválidos. */
export declare function runExposeTailnet(options?: ExposeTailnetOptions): Promise<number>;
