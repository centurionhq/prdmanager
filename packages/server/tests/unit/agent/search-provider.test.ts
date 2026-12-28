/** WO-980 — web search is a port with no provider: it says why and never touches the network. */
import { describe, expect, test, vi } from 'vitest';
import { createDisabledSearchProvider, SEARCH_DISABLED_REASON } from '../../../src/agent/search-provider.js';

describe('disabled SearchProvider (WO-980, ADR-015 H5)', () => {
  test('answers with the reason and makes no request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(createDisabledSearchProvider().search({ query: 'precios de la competencia' })).resolves.toEqual({ status: 'disabled', reason: SEARCH_DISABLED_REASON });

    expect(SEARCH_DISABLED_REASON.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
