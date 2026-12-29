import { afterEach, describe, expect, test, vi } from 'vitest';
import { errorMessage } from '../../src/api/error-message.js';
import { getMetrics, METRICS_REQUEST_TIMEOUT_MS } from '../../src/api/metrics.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('getMetrics', () => {
  test('gives up with a readable error when the server never answers', async () => {
    const expired = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(expired.signal);
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason))));
    vi.stubGlobal('fetch', fetchMock);

    const pending = getMetrics('org', 'proj');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expired.abort(new DOMException('timed out', 'TimeoutError'));

    const error = await pending.catch((e: unknown) => e);
    expect(timeout).toHaveBeenCalledWith(METRICS_REQUEST_TIMEOUT_MS);
    expect(errorMessage(error)).toBe('El servidor tardó demasiado en responder. Probá de nuevo.');
  }, 2000);
});
