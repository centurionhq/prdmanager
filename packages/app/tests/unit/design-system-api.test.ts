/** WO-1015 (SDD-153): the requests of a design system, as the server takes them. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/api/design-system.js';

const BASE = '/api/app/organizations/acme/projects/web/design-systems';
const RECORD = { id: 's1', name: 'Portal', status: 'draft', version: 2, approvedVersion: null, document: null };
const DOCUMENT = { name: 'x', category: '', rules: '', voice: '', imageRules: '', tokens: { color: { light: {}, dark: {} }, typography: {}, spacing: {}, radius: {}, shadow: {} }, components: [] };
const LIST = { systems: [], categories: [], activeId: null };

/** Answers the CSRF handshake and then `body`, and returns the last call made. */
function answers(body: unknown) {
  const fetched = vi.fn(async (url: string, _init?: RequestInit) => new Response(JSON.stringify(url.endsWith('/csrf-token') ? { token: 't' } : body)));
  vi.stubGlobal('fetch', fetched);
  return () => {
    const [url, init] = fetched.mock.calls.at(-1)!;
    return [url, init?.method, init?.body === undefined ? undefined : JSON.parse(init.body as string)];
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('design system api', () => {
  it.each([
    ['list', () => api.listSystems('acme', 'web'), LIST, [BASE, 'GET', undefined]],
    ['read', () => api.getSystem('acme', 'web', 's1'), RECORD, [`${BASE}/s1`, 'GET', undefined]],
    ['preview', () => api.previewSystem('acme', 'web', 's1'), { url: 'https://p.example.test/s/x' }, [`${BASE}/s1/preview`, 'POST', {}]],
    ['activate', () => api.activateSystem('acme', 'web', 's1'), { activeId: 's1' }, [`${BASE}/active`, 'PUT', { id: 's1' }]],
    ['change', () => api.changeSystem('acme', 'web', 's1', 2, { voice: 'v' }), RECORD, [`${BASE}/s1`, 'PATCH', { expectedVersion: 2, voice: 'v' }]],
    ['versions', () => api.listSystemVersions('acme', 'web', 's1'), { versions: [] }, [`${BASE}/s1/versions`, 'GET', undefined]],
    ['undo', () => api.undoSystem('acme', 'web', 's1', 3), RECORD, [`${BASE}/s1/undo`, 'POST', { expectedVersion: 3 }]],
    ['restore', () => api.undoSystem('acme', 'web', 's1', 3, 1), RECORD, [`${BASE}/s1/undo`, 'POST', { expectedVersion: 3, version: 1 }]],
    ['what an archive brings', () => api.analyzeArchive('acme', 'web', 'UEs='), { document: DOCUMENT }, [`${BASE}/import`, 'POST', { archive: 'UEs=', dryRun: true }]],
    ['what files give', () => api.analyzeFiles('acme', 'web', 'N', []), { files: [], document: DOCUMENT }, [`${BASE}/from-files`, 'POST', { name: 'N', files: [], dryRun: true }]],
  ])('sends %s', async (_name, send, body, sent) => {
    const last = answers(body);
    await send();
    expect(last()).toEqual(sent);
  });

  it('refuses a document that is not one of the contract', async () => {
    answers({ ...RECORD, document: { name: 'x', tokens: { color: { light: { '--a': 'url(//evil)' } } } } });
    await expect(api.getSystem('acme', 'web', 's1')).rejects.toThrow('unexpected shape');
  });
});
