/** The process stops on a signal within a bound, whatever hangs, and a repeated signal changes nothing. */
import { EventEmitter } from 'node:events';
import { describe, expect, test, vi } from 'vitest';
import { installShutdown } from '../../src/shutdown.js';

describe('installShutdown', () => {
  const install = (run: (signal: string) => Promise<void>, deadlineMs = 5_000) => {
    const signals = new EventEmitter();
    const exit = vi.fn();
    installShutdown({ signals, run, exit, deadlineMs, log: () => {} });
    return { signals, exit };
  };

  test('runs once and exits 0, and keeps a listener so a second signal does not kill the process', async () => {
    const run = vi.fn(async () => {});
    const { signals, exit } = install(run);

    signals.emit('SIGTERM', 'SIGTERM');
    expect(signals.listenerCount('SIGTERM')).toBe(1);
    signals.emit('SIGTERM', 'SIGTERM');

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('exits 1 when the shutdown hangs or fails', async () => {
    const hung = install(() => new Promise(() => {}), 10);
    const failed = install(async () => {
      throw new Error('no');
    });

    hung.signals.emit('SIGTERM', 'SIGTERM');
    failed.signals.emit('SIGINT', 'SIGINT');

    await vi.waitFor(() => expect(hung.exit).toHaveBeenCalledWith(1));
    await vi.waitFor(() => expect(failed.exit).toHaveBeenCalledWith(1));
  });
});
