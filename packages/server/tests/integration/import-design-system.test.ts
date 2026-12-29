/**
 * A design system from a site or a repository (SDD-155, R10.5; WO-1086): asked for in the conversation, read
 * only after the person's click and only through the single egress, and always left as a draft.
 */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { designSystemFromImport } from '../../src/import/design-system.js';
import { importFromRepository } from '../../src/import/repository.js';
import { importFromUrl } from '../../src/import/url.js';
import { calls, says, toolResults, useConstruirServer, type SseEvent } from '../helpers/construir.js';
import { fakeEgress, type Answers } from '../helpers/egress.js';

const api = (path: string) => `https://api.github.com/repos/acme/web/contents/${path}`;

const SITE: Answers = {
  'https://site.test/': {
    body: '<!doctype html><html><head><title>Acme</title><link rel="stylesheet" href="/main.css"><style>:root{--space-1:4px}</style></head><body><p>Hola</p><script>steal()</script></body></html>',
  },
  'https://site.test/main.css': { type: 'text/css', body: ':root{--accent:#1F4FA0;--radius-1:8px;--bad:url(https://t.test/x)}' },
  'https://site.test/plain': { body: '<!doctype html><html><body>Sin variables</body></html>' },
  'https://site.test/moved': { status: 302, location: 'https://127.0.0.1/' },
  [api('tokens.css')]: { body: ':root{--accent:#0A7D3B}' },
  [api('DESIGN.md')]: { body: '# Acme\n\n## Voice\nDirecta y breve. Ver https://t.test/voz\n' },
};

describe('the document of a design system read from outside', () => {
  test('takes the custom properties of a page and its stylesheets, and nothing that asks the network', async () => {
    const imported = await importFromUrl(fakeEgress(SITE).egress, 'https://site.test/');

    const { document, unrecognized } = designSystemFromImport('Acme', imported);

    expect(document.name).toBe('Acme');
    expect(document.tokens.color.light['--accent']).toBe('#1F4FA0');
    expect(document.tokens.spacing['--space-1']).toBe('4px');
    expect(document.tokens.radius['--radius-1']).toBe('8px');
    expect(JSON.stringify(document)).not.toMatch(/t\.test|url\(|steal/);
    expect(Array.isArray(unrecognized)).toBe(true);
  });

  test('takes the tokens, rules and voice of the chosen files of a repository', async () => {
    const imported = await importFromRepository(fakeEgress(SITE).egress, { repository: 'acme/web', paths: ['tokens.css', 'DESIGN.md'] });

    const { document } = designSystemFromImport('Web', imported);

    expect(document.tokens.color.light['--accent']).toBe('#0A7D3B');
    expect(document.voice).toContain('Directa y breve');
    expect(document.voice).not.toContain('t.test');
  });

  test('refuses a source with no tokens, rules or voice to read', async () => {
    const imported = await importFromUrl(fakeEgress(SITE).egress, 'https://site.test/plain');

    expect(() => designSystemFromImport('Nada', imported)).toThrow(/no encontré/i);
  });
});

const propose = (args: object): LlmEvent[] => calls({ name: 'propose_design_system', args });
const cardOf = (events: readonly SseEvent[]) => events.find((event) => event.type === 'card')?.card as { id: string; title: string; change: Record<string, unknown> } | undefined;
const fromSite = (url: string) => ({ operation: 'from_source', name: 'Sitio de Acme', source: 'url', url });

describe('creating one from the conversation (WO-1086)', () => {
  const server = useConstruirServer();

  async function start(script: LlmEvent[][], egressOf = fakeEgress(SITE)) {
    const context = await server.setup(createFakeLlmClient(script), false, { egress: egressOf.egress });
    const url = `${context.projectUrl()}/design-systems`;
    const own = async () => (await context.get(url)).json().systems.filter((entry: { source: string }) => entry.source === 'project') as { id: string; name: string; status: string }[];
    const conversation = () => context.createConversation(context.editor.cookie);
    async function say(id: string, message: string) {
      const res = await context.post(`${context.base()}/${id}/messages`, { message }, context.editor.cookie);
      expect(res.statusCode).toBe(200);
      return res.payload.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)) as SseEvent);
    }
    const answer = (id: string, card: { id: string }, extra: object = {}) => context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true, ...extra }, context.editor.cookie);
    return { ...context, url, own, conversation, say, answer, requests: egressOf.requests };
  }

  test('nothing is read until the click, and what comes is a draft with the name the person left', async () => {
    const { conversation, say, answer, own, requests, get, url } = await start([propose(fromSite('https://site.test/')), says('Listo.')]);
    const id = await conversation();

    const card = cardOf(await say(id, 'armá un sistema desde https://site.test/'))!;

    expect(card.change).toEqual({ operation: 'from_source', request: { source: 'url', url: 'https://site.test/' } });
    expect(requests).toEqual([]);
    expect(await own()).toEqual([]);

    expect((await answer(id, card, { name: 'Acme público' })).statusCode).toBe(200);

    const [created] = await own();
    expect(created).toMatchObject({ name: 'Acme público', status: 'draft' });
    const detail = (await get(`${url}/${created!.id}`)).json();
    expect(detail.document.tokens.color.light['--accent']).toBe('#1F4FA0');
    expect(detail.origin).toMatchObject({ kind: 'import', ref: 'https://site.test/' });
  });

  test('from a repository, of the files the card names', async () => {
    const { conversation, say, answer, own, requests } = await start([
      propose({ operation: 'from_source', name: 'Repo', source: 'repository', repository: 'acme/web', paths: ['tokens.css'] }),
      says('Listo.'),
    ]);
    const id = await conversation();
    const card = cardOf(await say(id, 'armalo desde acme/web'))!;

    expect((await answer(id, card)).statusCode).toBe(200);

    expect(requests.map((request) => request.url.href)).toEqual([api('tokens.css')]);
    expect(await own()).toMatchObject([{ name: 'Repo', status: 'draft' }]);
  });

  test.each([
    ['a destination outside the list', 'https://other.test/'],
    ['an address of the internal network', 'https://127.0.0.1/'],
    ['the tailnet', 'https://100.101.102.103/'],
  ])('refuses %s before any card, without a request', async (_name, target) => {
    const { conversation, say, requests } = await start([propose(fromSite(target)), says('No puedo.')]);
    const id = await conversation();

    const events = await say(id, 'traelo');

    expect(cardOf(events)).toBeUndefined();
    expect(toolResults(events)[0]).toMatchObject({ ok: false });
    expect(requests).toEqual([]);
  });

  test.each([
    ['a redirect into the internal network', 'https://site.test/moved'],
    ['a page with nothing to read', 'https://site.test/plain'],
  ])('%s creates nothing and leaves the card to answer', async (_name, target) => {
    const { conversation, say, answer, own, requests, get, base } = await start([propose(fromSite(target)), says('.')]);
    const id = await conversation();
    const card = cardOf(await say(id, 'traelo'))!;

    const refused = await answer(id, card);

    expect(refused.statusCode).toBe(409);
    expect(await own()).toEqual([]);
    expect(requests.every((request) => request.url.hostname === 'site.test')).toBe(true);
    expect((await get(`${base()}/${id}`)).json().card.id).toBe(card.id);
  });

  test('a name that answers with a private address is not connected to', async () => {
    const egress = fakeEgress(SITE);
    const { createEgress } = await import('../../src/net/egress.js');
    const rebound = createEgress({ allowedHosts: ['site.test'], resolve: async () => ['10.0.0.5'], transport: async () => Promise.reject(new Error('must not connect')) });
    const { conversation, say, answer, own } = await start([propose(fromSite('https://site.test/')), says('.')], { egress: rebound, requests: egress.requests });
    const id = await conversation();
    const card = cardOf(await say(id, 'traelo'))!;

    expect((await answer(id, card)).statusCode).toBe(409);
    expect(await own()).toEqual([]);
  });
});
