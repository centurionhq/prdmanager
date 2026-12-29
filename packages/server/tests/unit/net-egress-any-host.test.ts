/**
 * `*` in the import egress (SDD-155, R18.5; WO-1080): any public host, and nothing else changes. Connectors do
 * not take it, and a server credential never leaves for a host other than its own.
 */
import { Readable } from 'node:stream';
import { describe, expect, test, vi } from 'vitest';
import { createConnectorEgress } from '../../src/connectors/http-json.js';
import type { ServerEnv } from '../../src/env.js';
import { importFromFigma } from '../../src/import/figma.js';
import { createImporter, createImportEgress } from '../../src/import/importer.js';
import { importFromRepository } from '../../src/import/repository.js';
import { importFromUrl } from '../../src/import/url.js';
import { createEgress, type Transport } from '../../src/net/egress.js';

const PUBLIC = '93.184.216.34';

type Answers = Record<string, { status?: number; type?: string; body?: string; location?: string }>;

function setup({ answers = {}, addresses = [PUBLIC], allowedHosts = ['*'], wildcard = true }: { answers?: Answers; addresses?: string[]; allowedHosts?: string[]; wildcard?: boolean } = {}) {
  const resolve = vi.fn(async (_host: string) => addresses);
  const transport = vi.fn<Transport>(async ({ url }) => {
    const { status = 200, type = 'text/html', body = 'ok', location } = answers[url.href] ?? {};
    return { status, headers: { 'content-type': type, ...(location ? { location } : {}) }, body: Readable.from([Buffer.from(body)]) };
  });
  return { resolve, transport, egress: createEgress({ allowedHosts, wildcard, resolve, transport }) };
}

const refused = (code: string) => expect.objectContaining({ code });
const sent = (transport: ReturnType<typeof setup>['transport']) => transport.mock.calls.map(([request]) => [request.url.hostname, request.headers]);

describe('any public host (`*`)', () => {
  test('any public name is reached, at the address that was checked', async () => {
    const { egress, transport } = setup();

    expect(egress.enabled).toBe(true);
    expect(egress.allows('Anything.Example')).toBe(true);
    await egress.get('https://anything.example/a');

    expect(transport.mock.calls[0]![0]).toMatchObject({ address: PUBLIC });
  });

  test.each([
    ['http://anything.example/', 'not_https'],
    ['https://user:pw@anything.example/', 'invalid_url'],
    ['https://anything.example:8443/', 'invalid_url'],
  ])('still refuses %s', async (url, code) => {
    const { egress, transport } = setup();

    await expect(egress.get(url)).rejects.toEqual(refused(code));
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([['127.0.0.1'], ['10.0.0.1'], ['100.100.100.100'], ['169.254.169.254'], ['fd7a:115c:a1e0::1'], ['fe80::1'], ['::1']])('still refuses a name that resolves to %s', async (address) => {
    const { egress, transport } = setup({ addresses: [PUBLIC, address] });

    await expect(egress.get('https://anything.example/')).rejects.toEqual(refused('address_not_allowed'));
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([
    '127.0.0.1', '127.1', '2130706433', '0x7f000001', '017700000001', '0x7f.0.0.1', '127.0.0.1.', '%31%32%37.0.0.1', '１２７.０.０.１', '0', '10.0.0.1', '192.168.1.1', '100.64.0.1', '169.254.169.254',
    '[::1]', '[::]', '[::ffff:127.0.0.1]', '[::ffff:93.184.216.34]', '[64:ff9b::7f00:1]', '[fe80::1]', '[fd7a:115c:a1e0::1]', '[2002:7f00:1::]',
  ])('refuses the inward address literal %s, without asking any resolver', async (host) => {
    // A resolver that would say "public": the literal itself is what is judged.
    const { egress, transport, resolve } = setup();

    await expect(egress.get(`https://${host}/`)).rejects.toEqual(refused('address_not_allowed'));
    expect(egress.allows(new URL(`https://${host}/`).hostname)).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([
    [PUBLIC, PUBLIC],
    ['[2606:4700:4700::1111]', '2606:4700:4700::1111'],
  ])('reaches the public address literal %s at that very address', async (host, address) => {
    const { egress, transport, resolve } = setup({ addresses: ['127.0.0.1'] });

    expect(egress.allows(host)).toBe(true);
    await egress.get(`https://${host}/`);

    expect(resolve).not.toHaveBeenCalled();
    expect(transport.mock.calls[0]![0].address).toBe(address);
  });

  test.each([
    ['https://127.0.0.1/', 'address_not_allowed'],
    ['https://[::1]/', 'address_not_allowed'],
    ['http://elsewhere.example/', 'not_https'],
    ['https://elsewhere.example:22/', 'invalid_url'],
  ])('checks a redirect to %s again', async (location, code) => {
    const { egress, transport } = setup({ answers: { 'https://anything.example/': { status: 302, location } } });

    await expect(egress.get('https://anything.example/')).rejects.toEqual(refused(code));
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test('a pattern is not the wildcard', () => {
    const { egress } = setup({ allowedHosts: ['*.example.com'] });

    expect(egress.allows('a.example.com')).toBe(false);
    expect(egress.allows('elsewhere.test')).toBe(false);
  });

  test('without being asked for, `*` names no host', async () => {
    const { egress, transport } = setup({ wildcard: false });

    expect(egress.allows('anything.example')).toBe(false);
    await expect(egress.get('https://anything.example/')).rejects.toEqual(refused('host_not_allowed'));
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('who takes the wildcard', () => {
  const env = { imports: { allowedHosts: ['*'], credentialOrgs: [] }, connectors: { allowedHosts: ['*'] } } as unknown as ServerEnv;

  test('imports do', () => {
    expect(createImportEgress(env).allows('anything.example')).toBe(true);
  });

  test('connectors, which carry secrets, do not', async () => {
    const egress = createConnectorEgress(env);

    expect(egress.allows('anything.example')).toBe(false);
    await expect(egress.get('https://anything.example/')).rejects.toEqual(refused('host_not_allowed'));
  });

  test('imports with nothing listed still have no network', () => {
    expect(createImportEgress({ imports: { allowedHosts: [], credentialOrgs: [] } } as unknown as ServerEnv).enabled).toBe(false);
  });

  test('every source is offered, and an inward address is said before trying', () => {
    const importer = createImporter({ pool: undefined as never, env, egress: createImportEgress(env) });

    expect(importer.capability('url', 'acme')).toEqual({ source: 'url', available: true });
    expect(importer.capability('repository', 'acme')).toEqual({ source: 'repository', available: true });
    expect(importer.refusal({ source: 'url', url: 'https://anything.example/' }, 'acme')).toBeNull();
    expect(importer.refusal({ source: 'url', url: `https://${PUBLIC}/` }, 'acme')).toBeNull();
    expect(importer.refusal({ source: 'url', url: 'https://[::1]/' }, 'acme')).toMatch(/red interna/);
    expect(importer.refusal({ source: 'url', url: 'https://100.64.0.1/' }, 'acme')).toMatch(/red interna/);
  });
});

describe('server credentials with `*`', () => {
  const TOKEN = 'server-token';
  const carriers = (transport: ReturnType<typeof setup>['transport']) =>
    sent(transport)
      .filter(([, headers]) => JSON.stringify(headers).includes(TOKEN))
      .map(([host]) => host);

  test('the GitHub token does not follow a redirect to another host', async () => {
    const { egress, transport } = setup({ answers: { 'https://api.github.com/repos/o/r/contents/a.css': { status: 302, location: 'https://elsewhere.example/a.css' } } });

    await importFromRepository(egress, { repository: 'o/r', paths: ['a.css'] }, TOKEN);

    expect(transport).toHaveBeenCalledTimes(2);
    expect(carriers(transport)).toEqual(['api.github.com']);
  });

  test('the Figma token does not follow a redirect to another host, whatever the file address says', async () => {
    const { egress, transport } = setup({
      answers: {
        'https://api.figma.com/v1/files/abc?depth=8': { status: 302, location: 'https://api.figma.com.elsewhere.example/f' },
        'https://api.figma.com.elsewhere.example/f': { type: 'application/json', body: '{"name":"n","document":{"children":[]}}' },
      },
    });

    await importFromFigma(egress, 'https://figma.com/file/abc', TOKEN);

    expect(transport).toHaveBeenCalledTimes(2);
    expect(carriers(transport)).toEqual(['api.figma.com']);
  });

  test('a page import carries no credential, not even to the hosts that have one', async () => {
    const env = { imports: { allowedHosts: ['*'], githubToken: TOKEN, figmaToken: TOKEN, credentialOrgs: ['acme'] } } as unknown as ServerEnv;
    const { egress, transport } = setup({
      answers: { 'https://api.github.com/x': { body: '<link rel="stylesheet" href="https://api.figma.com/s.css">' } },
    });
    const importer = createImporter({ pool: undefined as never, env, egress });

    await importer.gather({ org: { id: 'o', slug: 'acme' }, project: { id: 'p' }, userId: 'u', repos: undefined as never }, { source: 'url', url: 'https://api.github.com/x' });
    await importFromUrl(egress, 'https://api.github.com/x');

    expect(transport.mock.calls.length).toBeGreaterThan(2);
    expect(carriers(transport)).toEqual([]);
  });
});
