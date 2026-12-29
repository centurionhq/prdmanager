/** The real transport, to an address literal: no name is announced in TLS, and the certificate is checked against the address. */
import { beforeEach, describe, expect, test, vi } from 'vitest';

const request = vi.fn((..._args: unknown[]) => ({ on: () => undefined, end: () => undefined }));
vi.mock('node:https', () => ({ request }));

const { httpsTransport } = await import('../../src/net/egress.js');

describe('httpsTransport server name', () => {
  beforeEach(() => request.mockClear());

  test.each([
    ['https://example.com/', '93.184.216.34', 'example.com'],
    ['https://93.184.216.34/', '93.184.216.34', ''],
    ['https://[2606:4700:4700::1111]/', '2606:4700:4700::1111', ''],
  ])('of %s', (url, address, servername) => {
    void httpsTransport({ url: new URL(url), address, headers: {}, signal: new AbortController().signal });

    expect(request.mock.calls[0]![1]).toMatchObject({ servername });
  });
});
