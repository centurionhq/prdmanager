/**
 * `SearchProvider` port (ADR-015 H5, WO-980): web search. The only implementation is the disabled one, which
 * answers with the reason. A real one needs the person to authorize a provider and its cost, and must go out
 * through the single network access with SSRF protection (PRD-046 R18.5).
 */
export interface SearchRequest {
  query: string;
  signal?: AbortSignal;
}

export interface SearchResult {
  status: 'disabled';
  /** Shown to the person as is. */
  reason: string;
}

export interface SearchProvider {
  search(request: SearchRequest): Promise<SearchResult>;
}

export const SEARCH_DISABLED_REASON = 'la búsqueda web está apagada: no hay un proveedor autorizado';

export function createDisabledSearchProvider(): SearchProvider {
  return {
    search: () => Promise.resolve({ status: 'disabled', reason: SEARCH_DISABLED_REASON }),
  };
}
