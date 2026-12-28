/** WO-944 (SDD-141): a design's revisions. Restoring one creates a new revision, it never rewrites history. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/api/design-revisions.js';

const REVISION = { number: 2, origin: 'agent', summary: 'Agrega el botón', createdBy: 'u1', createdAt: '2026-12-28T10:00:00Z', files: [{ path: 'panel.html', version: 2, bytes: 10 }] };
const BASE = '/api/app/organizations/acme/projects/web/designs/d1/revisions';

function answers(body: unknown) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    return new Response(JSON.stringify(String(input).endsWith('/csrf-token') ? { token: 't' } : body));
  });
  vi.stubGlobal('fetch', fetchMock);
  return () => fetchMock.mock.calls.filter(([url]) => !String(url).endsWith('/csrf-token'))[0]!;
}

afterEach(() => vi.unstubAllGlobals());

describe('design revisions API', () => {
  it('lists them', async () => {
    const call = answers({ revisions: [REVISION] });
    await expect(api.listDesignRevisions('acme', 'web', 'd1')).resolves.toEqual([REVISION]);
    expect(call()[0]).toBe(BASE);
  });

  it('restores one against the revision the person was looking at', async () => {
    const call = answers({ revision: { ...REVISION, number: 3, origin: 'restore' } });
    await expect(api.restoreDesignRevision('acme', 'web', 'd1', 1, 2)).resolves.toMatchObject({ number: 3, origin: 'restore' });
    expect(call()[0]).toBe(`${BASE}/1/restore`);
    expect(call()[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ expectedRevision: 2 }) });
  });
});
