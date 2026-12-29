/**
 * The server's only way out to the network for what a person asks to import (SDD-155, R18.5; WO-1080). Off
 * unless hosts are allowed. Only https on 443; the name is resolved here, every address it gives must be
 * public, and the connection is made to the address that was checked, so a second answer cannot move it.
 * Every redirect goes through the same checks. One deadline and one size cap; every request is recorded.
 */
import { lookup } from 'node:dns/promises';
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, isIPv4 } from 'node:net';
import type { Readable } from 'node:stream';

export type EgressErrorCode =
  | 'network_disabled'
  | 'invalid_url'
  | 'not_https'
  | 'host_not_allowed'
  | 'address_not_allowed'
  | 'too_many_redirects'
  | 'bad_status'
  | 'unsupported_encoding'
  | 'too_large'
  | 'timeout'
  | 'failed';

export class EgressError extends Error {
  constructor(
    public readonly code: EgressErrorCode,
    /** Of a `bad_status`. */
    public readonly status?: number,
  ) {
    super(`network: ${code}`);
    this.name = 'EgressError';
  }
}

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier NAT, and the tailnet
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(address, prefix, 'ipv4');
}
/** Of IPv6 only global unicast is reachable, which already leaves out loopback, mapped, link and local ones. */
const globalUnicast = new BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 23], // IETF assignments, Teredo among them
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4 carries an IPv4 address inside
  ['3fff::', 20],
] as const) {
  blocked.addSubnet(address, prefix, 'ipv6');
}

/** A url's host without the brackets an IPv6 literal comes in. */
const unbracketed = (host: string): string => (host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host);

export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !blocked.check(address, 'ipv4');
  if (isIP(address) !== 6 || address.includes('%')) return false;
  return globalUnicast.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export interface TransportRequest {
  url: URL;
  /** The address to connect to; the url's host is only for the TLS name and the `Host` header. */
  address: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Readable;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

export const httpsTransport: Transport = ({ url, address, headers, signal }) =>
  new Promise((resolve, reject) => {
    const family = isIPv4(address) ? 4 : 6;
    const request = httpsRequest(
      url,
      {
        method: 'GET',
        headers,
        signal,
        // No pool: a kept connection would skip the check of the next request.
        agent: false,
        // An address is not a server name (RFC 6066); the certificate is then checked against the address.
        servername: isIP(unbracketed(url.hostname)) ? '' : url.hostname,
        lookup: (_host, options, callback) =>
          options.all ? (callback as (error: null, addresses: { address: string; family: number }[]) => void)(null, [{ address, family }]) : callback(null, address, family),
      },
      (response) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response }),
    );
    request.on('error', reject);
    request.end();
  });

export interface EgressLogEntry {
  host: string;
  path: string;
  outcome: 'ok' | EgressErrorCode;
  status?: number;
  bytes?: number;
}

export interface EgressOptions {
  /** Exact host names. Empty, the default, means nothing goes out. */
  allowedHosts?: readonly string[];
  /**
   * Whether `*` among the hosts stands for any public one; every other check stays. Off, the default, it names
   * nothing: only imports turn it on, never a way out that carries whatever credential a person saved.
   */
  wildcard?: boolean;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  log?: (entry: EgressLogEntry) => void;
  /** Test-only. */
  resolve?: (host: string) => Promise<string[]>;
  transport?: Transport;
}

export interface EgressGetOptions {
  headers?: Record<string, string>;
  /** A credential: sent to the first host only, never to one a redirect names. */
  secretHeaders?: Record<string, string>;
  maxBytes?: number;
}

export interface EgressResponse {
  /** After redirects: what relative references are resolved against. */
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
}

export interface Egress {
  enabled: boolean;
  allows(host: string): boolean;
  get(url: string, options?: EgressGetOptions): Promise<EgressResponse>;
}

const resolveAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function createEgress({
  allowedHosts = [],
  wildcard = false,
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 15_000,
  maxRedirects = 3,
  log = () => undefined,
  resolve = resolveAll,
  transport = httpsTransport,
}: EgressOptions = {}): Egress {
  const hosts = new Set(allowedHosts.map((host) => host.toLowerCase()));
  const anyHost = wildcard && hosts.has('*');

  function check(target: string): URL {
    if (!URL.canParse(target)) throw new EgressError('invalid_url');
    const url = new URL(target);
    if (url.protocol !== 'https:') throw new EgressError('not_https');
    if (url.username || url.password || (url.port && url.port !== '443')) throw new EgressError('invalid_url');
    if (!anyHost && !hosts.has(url.hostname)) throw new EgressError('host_not_allowed');
    return url;
  }

  async function address(url: URL): Promise<string> {
    // With any host, an address written in the url is judged as it is: there is no name to resolve.
    const literal = unbracketed(url.hostname);
    const addresses = anyHost && isIP(literal) ? [literal] : await resolve(url.hostname);
    // One inward answer condemns the name: which one a connection would use is not ours to choose.
    if (addresses.length === 0 || !addresses.every(isPublicAddress)) throw new EgressError('address_not_allowed');
    return addresses[0]!;
  }

  async function read(response: TransportResponse, cap: number): Promise<Buffer> {
    const encoding = response.headers['content-encoding'];
    if (encoding && encoding !== 'identity') throw new EgressError('unsupported_encoding');
    if (Number(response.headers['content-length'] ?? 0) > cap) throw new EgressError('too_large');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += (chunk as Buffer).length;
      if (size > cap) throw new EgressError('too_large');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async function fetch(target: string, options: EgressGetOptions, signal: AbortSignal): Promise<EgressResponse> {
    let url = check(target);
    const firstHost = url.hostname;
    for (let hop = 0; ; hop += 1) {
      const headers = {
        'user-agent': 'centurion-import',
        ...options.headers,
        'accept-encoding': 'identity',
        ...(url.hostname === firstHost ? options.secretHeaders : {}),
      };
      const response = await transport({ url, address: await address(url), headers, signal });
      try {
        if (REDIRECTS.has(response.status) && response.headers.location) {
          if (hop >= maxRedirects) throw new EgressError('too_many_redirects');
          if (!URL.canParse(response.headers.location, url.href)) throw new EgressError('invalid_url');
          url = check(new URL(response.headers.location, url).href);
          continue;
        }
        if (response.status !== 200) throw new EgressError('bad_status', response.status);
        return { url: url.href, status: response.status, contentType: String(response.headers['content-type'] ?? ''), body: await read(response, options.maxBytes ?? maxBytes) };
      } finally {
        response.body.destroy();
      }
    }
  }

  return {
    enabled: hosts.size > 0,
    // An inward address is not offered by the wildcard: it would only be refused when asked for.
    allows: (host) => {
      const name = host.toLowerCase();
      const literal = unbracketed(name);
      return hosts.has(name) || (anyHost && (!isIP(literal) || isPublicAddress(literal)));
    },
    async get(target, options = {}) {
      const asked = URL.canParse(target) ? new URL(target) : null;
      const where = { host: asked?.hostname ?? '', path: asked?.pathname.slice(0, 200) ?? '' };
      if (hosts.size === 0) {
        log({ ...where, outcome: 'network_disabled' });
        throw new EgressError('network_disabled');
      }
      const controller = new AbortController();
      let deadline: NodeJS.Timeout | undefined;
      const expired = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(new EgressError('timeout'));
        }, timeoutMs);
      });
      try {
        const response = await Promise.race([fetch(target, options, controller.signal), expired]);
        log({ ...where, outcome: 'ok', status: response.status, bytes: response.body.length });
        return response;
      } catch (error: unknown) {
        const failure = error instanceof EgressError ? error : new EgressError(controller.signal.aborted ? 'timeout' : 'failed');
        log({ ...where, outcome: failure.code, ...(failure.status ? { status: failure.status } : {}) });
        throw failure;
      } finally {
        clearTimeout(deadline);
      }
    },
  };
}
