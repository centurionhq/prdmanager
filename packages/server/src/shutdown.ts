/**
 * Stops the process on SIGINT/SIGTERM. It always exits: once `run` ends, or at `deadlineMs`, which stays
 * under systemd's stop timeout (90 s by default).
 *
 * The listeners stay: under `tsx`, a signal with no listener left kills the process at once, and a stop can
 * deliver it twice (systemd signals the whole control group).
 */
export const SHUTDOWN_DEADLINE_MS = 80_000;

export interface InstallShutdownOptions {
  signals?: { on: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown };
  run: (signal: 'SIGINT' | 'SIGTERM') => Promise<void>;
  exit?: (code: number) => void;
  deadlineMs?: number;
  log?: (message: string) => void;
}

export function installShutdown({ signals = process, run, exit = (code) => process.exit(code), deadlineMs = SHUTDOWN_DEADLINE_MS, log = (message) => console.error(message) }: InstallShutdownOptions): void {
  let closing = false;
  const stop = (signal: 'SIGINT' | 'SIGTERM'): void => {
    if (closing) return;
    closing = true;
    setTimeout(() => {
      log(`[prdm-server] shutdown did not end in ${deadlineMs} ms; exiting`);
      exit(1);
    }, deadlineMs).unref();
    run(signal).then(
      () => exit(0),
      (error: unknown) => {
        log(`[prdm-server] shutdown failed: ${error instanceof Error ? error.name : typeof error}`);
        exit(1);
      },
    );
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) signals.on(signal, () => stop(signal));
}
