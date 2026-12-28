/**
 * WO-943 (SDD-141): the design endpoints. The frontend and the server deploy separately, so every answer is
 * parsed with a schema instead of trusted by type.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/api/design.js';

const DESIGN = { id: 'd1', title: 'Panel', kind: 'dashboard', documentId: null, docId: null, sectionAnchor: null, revision: 1, createdAt: '2026-12-28T00:00:00Z', updatedAt: '2026-12-28T00:00:00Z' };
const JOB = { id: 'j1', designId: 'd1', status: 'running', attempt: 1, queuePosition: null, errorCode: null, createdAt: '2026-12-28T00:00:00Z', startedAt: '2026-12-28T00:00:01Z', finishedAt: null };
const BASE = '/api/app/organizations/acme/projects/web';

function answers(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    const csrf = String(input).endsWith('/csrf-token');
    return new Response(JSON.stringify(csrf ? { token: 't' } : body), { status: csrf ? 200 : status });
  });
  vi.stubGlobal('fetch', fetchMock);
  return () => fetchMock.mock.calls.filter(([url]) => !String(url).endsWith('/csrf-token'))[0]!;
}

afterEach(() => vi.unstubAllGlobals());

describe('design API (WO-943)', () => {
  it('lists the designs of a conversation', async () => {
    const call = answers({ designs: [DESIGN] });
    await expect(api.listDesigns('acme', 'web', 'conv 1')).resolves.toEqual([DESIGN]);
    expect(call()[0]).toBe(`${BASE}/designs?conversationId=conv+1`);
  });

  it('refuses an answer of another shape', async () => {
    answers({ designs: [{ ...DESIGN, kind: 'video' }] });
    await expect(api.listDesigns('acme', 'web', 'c')).rejects.toThrow('unexpected shape');
  });

  it('reads jobs with availability, quota and progress', async () => {
    const body = { jobs: [{ ...JOB, progress: { step: 2, total: 4, label: 'escribiendo panel.html' } }], availability: { enabled: true, reason: null }, quota: { chat: { used: 40, limit: 100 }, design: { used: 65, limit: 100 } } };
    answers(body);
    await expect(api.listDesignJobs('acme', 'web', 'c')).resolves.toEqual(body);
  });

  it('asks for the preview address of one screen and revision', async () => {
    const call = answers({ url: 'https://p.example.test/x' });
    await expect(api.requestDesignPreview('acme', 'web', 'd1', { path: 'panel.html', revision: 2 })).resolves.toEqual({ url: 'https://p.example.test/x' });
    expect(call()[0]).toBe(`${BASE}/designs/d1/preview`);
    expect(call()[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ path: 'panel.html', revision: 2 }) });
  });

  it('reads one file by its path', async () => {
    const call = answers({ file: { path: 'css/a.css', version: 1, content: 'a{}' } });
    await expect(api.getDesignFile('acme', 'web', 'd1', 'css/a.css')).resolves.toEqual({ path: 'css/a.css', version: 1, content: 'a{}' });
    expect(call()[0]).toBe(`${BASE}/designs/d1/file?path=css%2Fa.css`);
  });

  it.each([
    ['cancel', api.cancelDesignJob],
    ['retry', api.retryDesignJob],
  ])('posts to %s a job', async (action, send) => {
    const call = answers({});
    await send('acme', 'web', 'j1');
    expect(call()[0]).toBe(`${BASE}/design-jobs/j1/${action}`);
    expect(call()[1]?.method).toBe('POST');
  });

  it('rejects a swatch that is not a plain colour', async () => {
    answers({ systems: [{ id: 'x', name: 'X', category: 'Producto', theme: 'claro', swatches: ['url(//evil)'] }], activeId: 'x' });
    await expect(api.listDesignSystems('acme', 'web')).rejects.toThrow('unexpected shape');
  });
});
