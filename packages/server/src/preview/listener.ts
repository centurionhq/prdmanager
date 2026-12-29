/**
 * The preview listener (ADR-013, WO-924): a second origin that only serves designs. It has no session, never
 * reads or sets a cookie, only answers GET, and every answer carries the CSP that sandboxes what it serves.
 * Each request checks the signed link again, and that the person it was made for can still see the project.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { can, construirCardSchema } from '@prdm/contracts';
import { createTenantDb, type DesignsRepository, type DesignRevisionRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { requireMemberOrg } from '../api/require-member-org.js';
import { resolveVisibleProject } from '../api/projects.js';
import { withoutNotes } from '../design/deck.js';
import { bindData, boundSources, type SourceData } from '../connectors/bind.js';
import type { DataResolver } from '../connectors/resolver.js';
import { createShippedCatalog, type ShippedCatalog } from '../catalog/shipped.js';
import { findTemplate } from '../catalog/templates.js';
import { samplePage, projectEntry, projectTokensCss } from '../design/project-catalog.js';
import { withDesignTokens } from './design-tokens.js';
import { loadDesignImages } from '../design/assets.js';
import { embeddedReferences, sanitizeDesignHtml } from '../design/sanitize.js';
import { createShippedDesignSystems } from '../design/shipped-systems.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { HttpError } from '../errors.js';
import { busyPage, pageOffsets, withBridge } from './bridge.js';
import { verifyImportPreviewToken, type ImportPreviewClaims } from './import-token.js';
import { createLruCache, type LruCache, createRateWindow } from './limits.js';
import { verifySystemPreviewToken, type SystemPreviewClaims } from './system-token.js';
import { verifyTemplatePreviewToken, type TemplatePreviewClaims } from './template-token.js';
import { verifyPreviewToken, type PreviewClaims } from './token.js';

export const PREVIEW_PATH_PREFIX = '/d/';
/** A design system's sample: `/s/<token>`. */
export const SYSTEM_PREVIEW_PATH_PREFIX = '/s/';
/** A template's example: `/t/<token>`. */
export const TEMPLATE_PREVIEW_PATH_PREFIX = '/t/';
/** What a pending import card holds, before there is a design: `/i/<token>`. */
export const IMPORT_PREVIEW_PATH_PREFIX = '/i/';

export interface PreviewLimits {
  requestsPerMinutePerUser: number;
  concurrentRenders: number;
  /** How much rendered HTML is kept, in characters. */
  cacheChars: number;
  maxConnections: number;
}

export const PREVIEW_LIMITS: PreviewLimits = { requestsPerMinutePerUser: 120, concurrentRenders: 4, cacheChars: 32 * 1024 * 1024, maxConnections: 200 };

export interface PreviewServerOptions {
  pool: Pool;
  secret: string;
  /** The only origin that may frame a preview. */
  appOrigin: string;
  logger?: { error(data: Record<string, unknown>, message: string): void };
  now?: () => number;
  limits?: Partial<PreviewLimits>;
  designSystems?: DesignSystemCatalog;
  templates?: ShippedCatalog;
  /** Live data for the screens that bind it. Without it they say they have none. */
  data?: DataResolver;
}

/** The sample page of the system, if the person the link was made for can still see the project. */
async function systemSample(pool: Pool, catalog: DesignSystemCatalog, claims: SystemPreviewClaims): Promise<string | null> {
  const org = await requireMemberOrg(pool, claims.org, claims.user);
  const { project, subject } = await resolveVisibleProject(pool, org, claims.project, claims.user);
  if (!can(subject, 'view')) return null;
  const systems = createTenantDb(pool).forOrg(org.id).designSystems;
  const shipped = (await catalog.list()).find((entry) => entry.id === claims.system);
  // A draft is shown too: this is where a person looks before approving it.
  const own = shipped ? null : await systems.find(project.id, claims.system);
  const entry = shipped ?? (own ? await projectEntry(systems, project.id, claims.system, own.version) : null);
  if (!entry) return null;
  return sanitizeDesignHtml(samplePage(entry.name, entry.tokensCss ?? '', entry.components.values()), 'index.html');
}

/** The template's screen, if the person the link was made for can still see the project. */
async function templateSample(pool: Pool, catalog: ShippedCatalog, claims: TemplatePreviewClaims): Promise<string | null> {
  const org = await requireMemberOrg(pool, claims.org, claims.user);
  const { project, subject } = await resolveVisibleProject(pool, org, claims.project, claims.user);
  const template = can(subject, 'view') ? await findTemplate(catalog, createTenantDb(pool).forOrg(org.id), project.id, claims.template) : null;
  return template && sanitizeDesignHtml(template.html, 'index.html');
}

/** The entry screen of the pending card, sanitized again, if it is still the person's and still pending. */
async function importSample(pool: Pool, claims: ImportPreviewClaims, kept: LruCache<string>): Promise<string | null> {
  const org = await requireMemberOrg(pool, claims.org, claims.user);
  const { project, subject } = await resolveVisibleProject(pool, org, claims.project, claims.user);
  if (!can(subject, 'view')) return null;
  const conversation = await createTenantDb(pool).forOrg(org.id).agent.conversations.findById(claims.conversation);
  if (!conversation || conversation.ownerId !== claims.user || conversation.projectId !== project.id) return null;
  const card = construirCardSchema.safeParse(conversation.card);
  if (!card.success || card.data.kind !== 'confirm' || card.data.action !== 'create_imported_design' || card.data.id !== claims.card) return null;
  // A card never changes under its id: it is cleaned once, however often it is asked for.
  const known = kept.get(card.data.id);
  if (known !== undefined) return known;
  const files = new Map(card.data.files.map((file) => [file.path, file.content]));
  const entry = files.has('index.html') ? 'index.html' : [...files.keys()].filter((path) => path.endsWith('.html')).sort()[0];
  if (entry === undefined) return null;
  const html = sanitizeDesignHtml(files.get(entry)!, entry, new Map([...files].filter(([path]) => path !== entry)));
  kept.set(card.data.id, html);
  return html;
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
export function previewPage(sanitized: string, appOrigin: string, at?: number): { headers: Record<string, string>; body: string } {
  const nonce = newNonce();
  return { headers: { 'Content-Type': 'text/html; charset=utf-8', ...previewHeaders(nonce, appOrigin) }, body: withBridge(sanitized, { nonce, appOrigin, at }) };
}

function send(res: ServerResponse, status: number, { headers, body }: { headers: Record<string, string>; body: string }): void {
  res.writeHead(status, { ...headers, 'Content-Length': Buffer.byteLength(body, 'utf8') });
  res.end(body);
}

interface Screen {
  access: { orgSlug: string; projectSlug: string; userId: string };
  design: string;
  /** A deck's speaker notes are not part of what is shown. */
  deck: boolean;
  revision: number;
  requested: DesignRevisionRecord['files'][number];
  files: DesignRevisionRecord['files'];
  designs: DesignsRepository;
  /** The tokens of the approval, for a link to the approved version; otherwise the project's own apply. */
  pinnedCss?: string;
  images: (references: ReadonlySet<string>) => Promise<Map<string, string>>;
}

/** The design's screen, if the person the link was made for can still see it; `null` otherwise. */
async function findScreen(pool: Pool, claims: PreviewClaims, path: string): Promise<Screen | null> {
  const org = await requireMemberOrg(pool, claims.org, claims.user);
  const { project, subject } = await resolveVisibleProject(pool, org, claims.project, claims.user);
  if (!can(subject, 'view')) return null;
  const repos = createTenantDb(pool).forOrg(org.id);
  const designs = repos.designs;
  const design = await designs.findById(claims.design);
  if (!design || design.projectId !== project.id) return null;
  const revision = await designs.findRevision(design.id, claims.revision);
  const requested = revision?.files.find((file) => file.path === path);
  if (!revision || !requested || !path.endsWith('.html')) return null;
  const pin = claims.pinned ? await designs.pinOfRevision(design.id, revision.number) : null;
  if (claims.pinned && !pin) return null;
  return { access: { orgSlug: claims.org, projectSlug: claims.project, userId: claims.user }, ...(pin && { pinnedCss: pin.tokensCss }), design: design.id, deck: design.kind === 'deck', revision: revision.number, requested, files: revision.files, designs, images: (references) => loadDesignImages(repos, design, references) };
}

/** What a revision's screen is served as. It never changes, so it is worth keeping. */
interface Rendered {
  html: string;
  /** Where the bridge goes. */
  at: number;
  /** Where the head closes. */
  headEnd: number;
  /** An attached image can be removed, so a screen that names one is rendered each time. */
  keep: boolean;
  /** The data sources the screen binds. */
  sources: string[];
}

async function render({ design, deck, requested, files, designs, images }: Screen): Promise<Rendered | null> {
  const content = await designs.readFileVersion(design, requested.path, requested.version);
  if (content === null) return null;
  const referenced = embeddedReferences(content, requested.path);
  const resources = new Map<string, string>();
  for (const file of files) {
    if (file === requested) continue;
    // Another screen only has to exist, so that a link to it is kept; its content is not embedded.
    if (file.path.endsWith('.html')) resources.set(file.path, '');
    else if (referenced.has(file.path)) resources.set(file.path, (await designs.readFileVersion(design, file.path, file.version)) ?? '');
  }
  const keep = ![...referenced].some((reference) => reference.startsWith('assets/'));
  const sanitized = sanitizeDesignHtml(content, requested.path, resources, keep ? undefined : await images(referenced));
  const html = deck ? withoutNotes(sanitized) : sanitized;
  return { html, ...pageOffsets(html), keep, sources: [...boundSources(html)] };
}

class BusyError extends Error {}

/** Renders each screen once while it is kept, and never more than `max` at the same time. */
function createRenderer({ concurrentRenders, cacheChars }: Pick<PreviewLimits, 'concurrentRenders' | 'cacheChars'>) {
  const cache = createLruCache<Rendered>(cacheChars, (rendered) => rendered.html.length);
  const pending = new Map<string, Promise<Rendered | null>>();
  return async (found: Screen): Promise<Rendered | null> => {
    const key = `${found.design}:${found.revision}:${found.requested.path}`;
    const known = cache.get(key) ?? pending.get(key);
    if (known) return known;
    if (pending.size >= concurrentRenders) throw new BusyError();
    const work = render(found)
      .then((rendered) => {
        if (rendered?.keep) cache.set(key, rendered);
        return rendered;
      })
      .finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  };
}

/** The tokens of the project's design system, for whoever the link was made for. */
async function currentTokens(pool: Pool, catalog: DesignSystemCatalog, claims: PreviewClaims): Promise<string | null> {
  const org = await requireMemberOrg(pool, claims.org, claims.user);
  const { project } = await resolveVisibleProject(pool, org, claims.project, claims.user);
  return projectTokensCss(catalog, createTenantDb(pool).forOrg(org.id).designSystems, project.id);
}

/** The screen with the data its viewer may see written in, read on every request. */
async function withData(rendered: Rendered, access: Screen['access'], data: DataResolver | undefined, logger: PreviewServerOptions['logger']) {
  let values: SourceData = new Map();
  try {
    if (data && rendered.sources.length > 0) values = await data({ ...access, sources: rendered.sources });
  } catch (error: unknown) {
    logger?.error({ error: error instanceof Error ? error.name : 'unknown' }, 'the data of a preview failed');
  }
  const html = bindData(rendered.html, values);
  return html === rendered.html ? rendered : { html, ...pageOffsets(html) };
}

/** `/d/<token>/<path in the design>`. */
function parseUrl(url: string): { token: string; path: string } | null {
  const pathname = url.split('?')[0]!;
  if (!pathname.startsWith(PREVIEW_PATH_PREFIX)) return null;
  const rest = pathname.slice(PREVIEW_PATH_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash === -1 ? null : { token: rest.slice(0, slash), path: rest.slice(slash + 1) };
}

export function createPreviewServer({ pool, secret, appOrigin, logger, now = Date.now, limits = {}, designSystems = createShippedDesignSystems(), templates = createShippedCatalog(), data }: PreviewServerOptions): Server {
  const bounds = { ...PREVIEW_LIMITS, ...limits };
  const waitFor = createRateWindow({ max: bounds.requestsPerMinutePerUser, windowMs: 60_000, now });
  const renderScreen = createRenderer(bounds);
  const importScreens = createLruCache<string>(bounds.cacheChars, (html) => html.length);
  const reply = (res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) =>
    send(res, status, { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...previewHeaders(newNonce(), appOrigin), ...headers }, body: message });
  const tooMany = (res: ServerResponse, seconds: number) => {
    const nonce = newNonce();
    const headers = { 'Content-Type': 'text/html; charset=utf-8', ...previewHeaders(nonce, appOrigin), 'Retry-After': String(seconds) };
    send(res, 429, { headers, body: busyPage({ nonce, appOrigin, retryAfter: seconds }) });
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return reply(res, 405, 'method not allowed');
    if (req.url?.startsWith(SYSTEM_PREVIEW_PATH_PREFIX)) {
      const claims = verifySystemPreviewToken(req.url.slice(SYSTEM_PREVIEW_PATH_PREFIX.length).split('?')[0]!, secret, now());
      if (!claims) return reply(res, 404, 'not found');
      const wait = waitFor(claims.user);
      if (wait > 0) return tooMany(res, wait);
      const html = await systemSample(pool, designSystems, claims);
      return html === null ? reply(res, 404, 'not found') : send(res, 200, previewPage(html, appOrigin));
    }
    if (req.url?.startsWith(TEMPLATE_PREVIEW_PATH_PREFIX)) {
      const claims = verifyTemplatePreviewToken(req.url.slice(TEMPLATE_PREVIEW_PATH_PREFIX.length).split('?')[0]!, secret, now());
      if (!claims) return reply(res, 404, 'not found');
      const wait = waitFor(claims.user);
      if (wait > 0) return tooMany(res, wait);
      const html = await templateSample(pool, templates, claims);
      return html === null ? reply(res, 404, 'not found') : send(res, 200, previewPage(html, appOrigin));
    }
    if (req.url?.startsWith(IMPORT_PREVIEW_PATH_PREFIX)) {
      const claims = verifyImportPreviewToken(req.url.slice(IMPORT_PREVIEW_PATH_PREFIX.length).split('?')[0]!, secret, now());
      if (!claims) return reply(res, 404, 'not found');
      const wait = waitFor(claims.user);
      if (wait > 0) return tooMany(res, wait);
      const html = await importSample(pool, claims, importScreens);
      return html === null ? reply(res, 404, 'not found') : send(res, 200, previewPage(html, appOrigin));
    }
    const request = parseUrl(req.url ?? '/');
    const claims = request && verifyPreviewToken(request.token, secret, now());
    if (!claims) return reply(res, 404, 'not found');
    const wait = waitFor(claims.user);
    if (wait > 0) return tooMany(res, wait);
    // Access is checked on every request; only the rendering is kept.
    const found = await findScreen(pool, claims, request.path);
    const rendered = found && (await renderScreen(found));
    if (!rendered) return reply(res, 404, 'not found');
    // Read on every request, unlike the rendering: a token changes without the design changing (R10.4).
    const filled = await withData(rendered, found!.access, data, logger);
    const themed = withDesignTokens(filled, found!.pinnedCss ?? (await currentTokens(pool, designSystems, claims)));
    send(res, 200, previewPage(themed.html, appOrigin, themed.at));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (error instanceof BusyError) return tooMany(res, 1);
      // Losing access is one more "not found". Nothing of the URL is logged: it carries the token.
      if (error instanceof HttpError) return reply(res, 404, 'not found');
      logger?.error({ error: error instanceof Error ? error.name : 'unknown' }, 'a design preview failed');
      reply(res, 500, 'the preview failed');
    });
  });
  server.maxConnections = bounds.maxConnections;
  return server;
}
