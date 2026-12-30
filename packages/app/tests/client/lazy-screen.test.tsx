import { afterEach, describe, expect, test, vi } from 'vitest';
import { importOrReload } from '../../src/lib/lazy-screen.js';

/** SDD-173 (WO-1248): after a deploy, an open tab asks for chunks that are no longer on the server. */
describe('importOrReload', () => {
  const gone = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
  const settled = (promise: Promise<unknown>) =>
    Promise.race([promise.then(() => 'resolved', () => 'rejected'), new Promise((done) => setTimeout(() => done('pending'), 0))]);

  afterEach(() => {
    sessionStorage.clear();
  });

  test('reloads the page for a missing chunk, and only once: the second failure reaches the error screen', async () => {
    const reload = vi.fn();

    expect(await settled(importOrReload('construir', gone, reload))).toBe('pending');
    await expect(importOrReload('construir', gone, reload)).rejects.toThrow('dynamically imported');

    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('a chunk that loaded again may reload again after the next deploy', async () => {
    const reload = vi.fn();
    await settled(importOrReload('construir', gone, reload));

    await expect(importOrReload('construir', () => Promise.resolve('module'), reload)).resolves.toBe('module');
    await settled(importOrReload('construir', gone, reload));

    expect(reload).toHaveBeenCalledTimes(2);
  });
});
