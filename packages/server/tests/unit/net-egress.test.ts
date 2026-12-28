/** The server's single way out to the network for imports (SDD-155, R18.5; WO-1080). */
import { Readable } from 'node:stream';
import { describe, expect, test, vi } from 'vitest';
import { createEgress, EgressError, isPublicAddress, type Transport } from '../../src/net/egress.js';

const PUBLIC = '93.184.216.34';

interface Answer {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer[];
}

function setup({ answers = [{}], addresses = [[PUBLIC]], ...options }: { answers?: Answer[]; addresses?: string[][] } & Parameters<typeof createEgress>[0] = {}) {
  const resolved = [...addresses];
  const served = [...answers];
  const resolve = vi.fn(async (_host: string) => (resolved.length > 1 ? resolved.shift()! : resolved[0]!));
  const transport = vi.fn<Transport>(async () => {
    const { status = 200, headers = {}, body = 'ok' } = served.shift()!;
    return { status, headers, body: Readable.from(Array.isArray(body) ? body : [Buffer.from(body)]) };
  });
  const log = vi.fn();
  return { resolve, transport, log, egress: createEgress({ allowedHosts: ['example.com', 'other.test'], resolve, transport, log, ...options }) };
}

const get = (egress: ReturnType<typeof createEgress>, url = 'https://example.com/a?q=secret') => egress.get(url);
const refused = (code: string) => expect.objectContaining({ code });

describe('isPublicAddress', () => {
  test.each([
    '0.0.0.0', '10.1.2.3', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.0.0.1', '192.0.2.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '100.64.0.1', '100.127.255.254', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:93.184.216.34', '::127.0.0.1', 'fe80::1', 'fc00::1', 'fd7a:115c:a1e0::1', 'ff02::1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', '100::1',
    'not-an-address', '1.2.3', '0177.0.0.1',
  ])('refuses %s', (address) => expect(isPublicAddress(address)).toBe(false));

  test.each([PUBLIC, '8.8.8.8', '100.128.0.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4003::200e'])('accepts %s', (address) => expect(isPublicAddress(address)).toBe(true));
});

describe('egress (WO-1080)', () => {
  test('with no allowed host nothing is resolved or connected', async () => {
    const { egress, resolve, transport } = setup({ allowedHosts: [] });

    expect(egress.enabled).toBe(false);
    await expect(get(egress)).rejects.toEqual(refused('network_disabled'));
    expect(resolve).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([
    ['http://example.com/', 'not_https'],
    ['ftp://example.com/', 'not_https'],
    ['https://user:pw@example.com/', 'invalid_url'],
    ['https://example.com:8443/', 'invalid_url'],
    ['nonsense', 'invalid_url'],
    ['https://evil.test/', 'host_not_allowed'],
    ['https://example.com.evil.test/', 'host_not_allowed'],
    ['https://sub.example.com/', 'host_not_allowed'],
    ['https://127.0.0.1/', 'host_not_allowed'],
  ])('refuses %s before connecting', async (url, code) => {
    const { egress, transport } = setup();

    await expect(get(egress, url)).rejects.toEqual(refused(code));
    expect(transport).not.toHaveBeenCalled();
  });

  test('connects to the address it checked, and no other', async () => {
    const { egress, transport } = setup({ addresses: [[PUBLIC], ['127.0.0.1']] });

    const response = await get(egress);

    expect(response.body.toString()).toBe('ok');
    expect(transport.mock.calls[0]![0]).toMatchObject({ address: PUBLIC, url: expect.objectContaining({ hostname: 'example.com' }) });
  });

  test.each([[['127.0.0.1']], [[PUBLIC, '10.0.0.1']], [['::ffff:192.168.0.1']], [['100.100.100.100']], [[]]])('refuses a name that resolves to %o', async (addresses) => {
    const { egress, transport } = setup({ addresses: [addresses] });

    await expect(get(egress)).rejects.toEqual(refused('address_not_allowed'));
    expect(transport).not.toHaveBeenCalled();
  });

  test('every redirect is checked again, host and address', async () => {
    const toEvil = setup({ answers: [{ status: 302, headers: { location: 'https://evil.test/' } }] });
    await expect(get(toEvil.egress)).rejects.toEqual(refused('host_not_allowed'));

    const toPlain = setup({ answers: [{ status: 301, headers: { location: 'http://other.test/' } }] });
    await expect(get(toPlain.egress)).rejects.toEqual(refused('not_https'));

    // The same name, resolving inward the second time.
    const rebound = setup({ answers: [{ status: 302, headers: { location: '/b' } }, {}], addresses: [[PUBLIC], ['169.254.169.254']] });
    await expect(get(rebound.egress)).rejects.toEqual(refused('address_not_allowed'));
    expect(rebound.transport).toHaveBeenCalledTimes(1);
  });

  test('follows a few redirects and drops the credential when the host changes', async () => {
    const { egress, transport } = setup({ answers: [{ status: 302, headers: { location: 'https://other.test/b' } }, { body: 'fin' }] });

    const response = await egress.get('https://example.com/a', { headers: { 'x-ok': '1' }, secretHeaders: { authorization: 'Bearer t' } });

    expect(response).toMatchObject({ url: 'https://other.test/b', status: 200 });
    expect(transport.mock.calls[0]![0].headers).toMatchObject({ authorization: 'Bearer t', 'x-ok': '1' });
    expect(transport.mock.calls[1]![0].headers).not.toHaveProperty('authorization');
  });

  test('gives up after too many redirects', async () => {
    const loop = { status: 302, headers: { location: '/again' } };
    const { egress } = setup({ answers: [loop, loop, loop, loop, loop] });

    await expect(get(egress)).rejects.toEqual(refused('too_many_redirects'));
  });

  test('cuts a body at the size cap, whatever it declares', async () => {
    const declared = setup({ answers: [{ headers: { 'content-length': '999999' } }], maxBytes: 10 });
    await expect(get(declared.egress)).rejects.toEqual(refused('too_large'));

    const streamed = setup({ answers: [{ body: [Buffer.alloc(8), Buffer.alloc(8)] }], maxBytes: 10 });
    await expect(get(streamed.egress)).rejects.toEqual(refused('too_large'));
  });

  test('refuses a compressed answer and a failing status', async () => {
    await expect(get(setup({ answers: [{ headers: { 'content-encoding': 'gzip' } }] }).egress)).rejects.toEqual(refused('unsupported_encoding'));
    await expect(get(setup({ answers: [{ status: 404 }] }).egress)).rejects.toEqual(refused('bad_status'));
  });

  test('has one deadline for the whole request', async () => {
    const { egress } = setup({ timeoutMs: 50, transport: () => new Promise<never>(() => undefined) });

    await expect(get(egress)).rejects.toEqual(refused('timeout'));
  });

  test('records every request without its query or credentials', async () => {
    const { egress, log } = setup();
    await get(egress);
    await get(egress, 'https://evil.test/x?token=1').catch(() => undefined);

    expect(log.mock.calls.map(([entry]) => entry)).toEqual([
      { host: 'example.com', path: '/a', outcome: 'ok', status: 200, bytes: 2 },
      { host: 'evil.test', path: '/x', outcome: 'host_not_allowed' },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|token/);
  });

  test('the real transport never connects to a loopback answer', async () => {
    const egress = createEgress({ allowedHosts: ['localhost'] });

    await expect(egress.get('https://localhost/')).rejects.toBeInstanceOf(EgressError);
    await expect(egress.get('https://localhost/')).rejects.toEqual(refused('address_not_allowed'));
  });
});
