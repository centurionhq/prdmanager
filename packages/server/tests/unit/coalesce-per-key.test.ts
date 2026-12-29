import { describe, expect, test, vi } from 'vitest';
import { coalescePerKey } from '../../src/engine/coalesce-per-key.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

describe('coalescePerKey', () => {
  test('callers arriving before the run starts share it', async () => {
    const coalesce = coalescePerKey<number>();
    const run = vi.fn(async () => 7);

    await expect(Promise.all([coalesce('a', run), coalesce('a', run), coalesce('a', run)])).resolves.toEqual([7, 7, 7]);

    expect(run).toHaveBeenCalledTimes(1);
  });

  test('callers arriving during a run share a single later one', async () => {
    const coalesce = coalescePerKey<void>();
    const gate = deferred();
    const first = vi.fn(() => gate.promise);
    const second = vi.fn(async () => undefined);

    const running = coalesce('a', first);
    await Promise.resolve();
    const late = [coalesce('a', second), coalesce('a', second)];
    expect(second).not.toHaveBeenCalled();
    gate.resolve();
    await Promise.all([running, ...late]);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  test('keys do not wait for each other', async () => {
    const coalesce = coalescePerKey<string>();
    const gate = deferred();
    const blocked = coalesce('a', () => gate.promise.then(() => 'a'));

    await expect(coalesce('b', async () => 'b')).resolves.toBe('b');

    gate.resolve();
    await expect(blocked).resolves.toBe('a');
  });

  test('a failed run rejects its callers only, and the next one runs', async () => {
    const coalesce = coalescePerKey<string>();

    await expect(coalesce('a', async () => Promise.reject(new Error('down')))).rejects.toThrow('down');

    await expect(coalesce('a', async () => 'ok')).resolves.toBe('ok');
  });
});
