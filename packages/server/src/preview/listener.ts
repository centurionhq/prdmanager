/**
 * The preview listener (ADR-013, WO-924): a second origin that only serves designs. It has no session, never
 * reads or sets a cookie, only answers GET, and every answer carries the CSP that sandboxes what it serves.
 * Each request checks the signed link again, and that the person it was made for can still see the project.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { can } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { Pool } from 'pg';
import { requireMemberOrg } from '../api/require-member-org.js';
import { resolveVisibleProject } from '../api/projects.js';
import { sanitizeDesignHtml } from '../design/sanitize.js';
import { HttpError } from '../errors.js';
import { withBridge } from './bridge.js';
import { verifyPreviewToken, type PreviewClaims } from './token.js';

export const PREVIEW_PATH_PREFIX = '/d/';

export interface PreviewServerOptions {
  pool: Pool;
  secret: string;
  /** The only origin that may frame a preview. */
  appOrigin: string;
  logger?: { error(data: Record<string, unknown>, message: string): void };
  now?: () => number;
}

/** ADR-013 D3. `sandbox` repeats the iframe's, for a preview URL opened on its own. */
export function previewContentSecurityPolicy(nonce: string, appOrigin: string): string {
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    'media-src data:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${appOrigin}`,
  ].join('; ');
}

/** A design asks for none of the device: nothing it could be granted through the frame. */
const PERMISSIONS_POLICY = ['accelerometer', 'camera', 'display-capture', 'fullscreen', 'geolocation', 'gyroscope', 'magnetometer', 'microphone', 'midi', 'payment', 'publickey-credentials-get', 'screen-wake-lock', 'serial', 'usb']
  .map((feature) => `${feature}=()`)
  .join(', ');

export function previewHeaders(nonce: string, appOrigin: string): Record<string, string> {
  return {
    'Content-Security-Policy': previewContentSecurityPolicy(nonce, appOrigin),
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'X-DNS-Prefetch-Control': 'off',
  };
}

const newNonce = (): string => randomBytes(16).toString('base64');

/** What goes out for a sanitized screen: the bridge in it, under the only nonce its headers allow. */
export function previewPage(sanitized: string, appOrigin: string): { headers: Record<string, string>; body: string } {
  const nonce = newNonce();
  return { headers: { 'Content-Type': 'text/html; charset=utf-8', ...previewHeaders(nonce, appOrigin) }, body: withBridge(sanitized, { nonce, appOrigin }) };
}

function send(res: ServerResponse, status: number, { headers, body }: { headers: Record<string, string>; body: string }): void {
  res.writeHead(status, { ...headers, 'Content-Length': Buffer.byteLength(body, 'utf8') });
  res.end(body);
}

/** The design's screen, if the person the link was made for can still see it; `null` otherwise. */
async function screen(pool: Pool, claims: PreviewClaims, path: string): Promise<string | null> {
  const org = await requireMemberOrg(pool, claims.org, claims.user);
  const { project, subject } = await resolveVisibleProject(pool, org, claims.project, claims.user);
  if (!can(subject, 'view')) return null;
  const designs = createTenantDb(pool).forOrg(org.id).designs;
  const design = await designs.findById(claims.design);
  if (!design || design.projectId !== project.id) return null;
  const revision = await designs.findRevision(design.id, claims.revision);
  const requested = revision?.files.find((file) => file.path === path);
  if (!revision || !requested || !path.endsWith('.html')) return null;

  const embedded = revision.files.filter((file) => file !== requested && /\.(css|svg|html)$/.test(file.path));
  const resources = new Map<string, string>();
  for (const file of embedded) {
    // Another screen only has to exist, so that a link to it is kept; its content is not embedded.
    resources.set(file.path, file.path.endsWith('.html') ? '' : ((await designs.readFileVersion(design.id, file.path, file.version)) ?? ''));
  }
  const content = await designs.readFileVersion(design.id, requested.path, requested.version);
  return content === null ? null : sanitizeDesignHtml(content, path, resources);
}

/** `/d/<token>/<path in the design>`. */
function parseUrl(url: string): { token: string; path: string } | null {
  const pathname = url.split('?')[0]!;
  if (!pathname.startsWith(PREVIEW_PATH_PREFIX)) return null;
  const rest = pathname.slice(PREVIEW_PATH_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash === -1 ? null : { token: rest.slice(0, slash), path: rest.slice(slash + 1) };
}

export function createPreviewServer({ pool, secret, appOrigin, logger, now = Date.now }: PreviewServerOptions): Server {
  const reply = (res: ServerResponse, status: number, message: string) =>
    send(res, status, { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...previewHeaders(newNonce(), appOrigin) }, body: message });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return reply(res, 405, 'method not allowed');
    const request = parseUrl(req.url ?? '/');
    const claims = request && verifyPreviewToken(request.token, secret, now());
    const html = claims ? await screen(pool, claims, request.path) : null;
    if (html === null) return reply(res, 404, 'not found');
    send(res, 200, previewPage(html, appOrigin));
  }

  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      // Losing access is one more "not found". Nothing of the URL is logged: it carries the token.
      if (error instanceof HttpError) return reply(res, 404, 'not found');
      logger?.error({ error: error instanceof Error ? error.name : 'unknown' }, 'a design preview failed');
      reply(res, 500, 'the preview failed');
    });
  });
}
