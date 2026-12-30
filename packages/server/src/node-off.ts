import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * PRD-050, `PRDM_NODE_OFF=ported`: what the Rust gateway serves whole with `PRDM_GATEWAY_AUTH=1` and
 * `PRDM_GATEWAY_STATIC=1` answers 501 here, so that nothing can depend on Node for it unnoticed.
 *
 * Taken from the routers of `crates/server`. Not listed, because the gateway forwards them on purpose:
 * the writes of `writes/` (with its GET context, inbox and candidates) and of `sync/`, `/mcp`,
 * `/api/health`, and the reads of the agent (they exist there only with `DEEPSEEK_API_KEY`).
 */
const ORG = '/api/app/organizations/:';
const PROJECT = `${ORG}/projects/:`;

/** `<method> <route pattern>`, every parameter written `:`. */
export const PORTED_ROUTES: ReadonlySet<string> = new Set([
  // files.rs
  `GET ${PROJECT}/construir/conversations/:/attachments`,
  `GET ${PROJECT}/construir/conversations/:/attachments/:/content`,
  `GET ${PROJECT}/designs/:/exports/:/download`,
  `GET ${PROJECT}/designs/:/file`,
  `GET ${PROJECT}/designs/:/revisions`,
  // graph_reads.rs
  ...['full', 'tree', 'search', 'work-orders', 'node/:', 'branch/:'].map((path) => `GET ${PROJECT}/graph/${path}`),
  // documents.rs
  `GET ${PROJECT}/documents`,
  `GET ${PROJECT}/documents/:`,
  `GET ${PROJECT}/documents/:/versions`,
  `GET ${PROJECT}/documents/:/versions/:/diff`,
  // history.rs
  `GET ${PROJECT}/audit-log`,
  `GET ${ORG}/audit-log`,
  `GET ${PROJECT}/audit-log/facets`,
  `GET ${ORG}/audit-log/facets`,
  `GET ${PROJECT}/commits`,
  `GET ${PROJECT}/drift/reports`,
  // derived/code_refs.rs
  `GET ${PROJECT}/code-refs`,
  // designs.rs
  `GET ${PROJECT}/designs`,
  `GET ${PROJECT}/designs/:`,
  `GET ${PROJECT}/designs/:/locks`,
  `GET ${PROJECT}/designs/:/share`,
  `GET ${PROJECT}/construir-metrics`,
  `GET ${PROJECT}/catalog/own`,
  `GET ${PROJECT}/catalog/own/:`,
  // orgs.rs
  'GET /api/app/organizations',
  `GET ${ORG}/members`,
  'GET /api/app/admin/organizations',
  `GET ${ORG}/projects`,
  `GET ${PROJECT}`,
  `GET ${PROJECT}/members`,
  `GET ${ORG}/invitations`,
  `GET ${ORG}/access-requests`,
  'GET /api/app/profile',
  'GET /api/app/tokens',
  `GET ${PROJECT}/ci-tokens`,
  // derived/
  `GET ${PROJECT}/line-board`,
  `GET ${PROJECT}/metrics`,
  `GET ${PROJECT}/documents/:/closure-readiness`,
  `GET ${PROJECT}/drift`,
  `GET ${PROJECT}/drift/issues`,
  `GET ${PROJECT}/drift/reports/:`,
  `GET ${ORG}/projects/overview`,
  // sync/: the two that never forward
  'GET /api/v1/projects/:/governance',
  `GET ${PROJECT}/documents/:/impacts-paths/drift`,
  // accounts/
  `POST ${ORG}/projects`,
  `PATCH ${PROJECT}/settings`,
  `POST ${PROJECT}/archive`,
  `POST ${PROJECT}/unarchive`,
  `POST ${PROJECT}/members`,
  `DELETE ${PROJECT}/members/:`,
  `PATCH ${PROJECT}/members/:`,
  `POST ${PROJECT}/ci-tokens`,
  `POST ${PROJECT}/ci-tokens/:/revoke`,
  'POST /api/app/tokens',
  'POST /api/app/tokens/:/revoke',
  'POST /api/app/profile/handle',
  'POST /api/app/profile/work-profile',
  'GET /api/v1/me',
  'POST /api/app/admin/organizations',
  'POST /api/app/organizations/active',
  `DELETE ${ORG}/members/:`,
  `PATCH ${ORG}/members/:`,
  `POST ${ORG}/invitations`,
  `POST ${ORG}/invitations/:/revoke`,
  `POST ${ORG}/invitations/:/resend`,
  'POST /api/app/invitations/:/accept',
  `POST ${ORG}/access-requests`,
  `POST ${ORG}/access-requests/:/approve`,
  `POST ${ORG}/access-requests/:/reject`,
  // public_site/plugin_git.rs
  'GET /plugins/centurion.git/info/refs',
  'POST /plugins/centurion.git/git-upload-pack',
  'POST /plugins/centurion.git/git-receive-pack',
]);

const DOCUMENT = `${PROJECT}/documents/:`;

/** livedoc/: the gateway serves them only with `PRDM_GATEWAY_LIVEDOC=1`; without it, it forwards them here. */
export const LIVEDOC_ROUTES: ReadonlySet<string> = new Set([
  ...['request-review', 'archive', 'versions', 'versions/:/restore', 'comments', 'close', 'force-close'].map((path) => `POST ${DOCUMENT}/${path}`),
  ...['replies', 'resolve', 'reopen'].map((path) => `POST ${DOCUMENT}/comments/:/${path}`),
  ...['accept', 'reject'].map((path) => `POST ${DOCUMENT}/agent/proposals/:/${path}`),
  `GET ${DOCUMENT}/blame`,
  `GET ${DOCUMENT}/comments`,
  `DELETE ${DOCUMENT}/comments/:/messages/:`,
]);

/** As `serves` of `public_site/mod.rs`: what is under these stays with Node, its 404 included. */
function isPlatformPath(url: string): boolean {
  const path = url.split('?')[0]!;
  let decoded = path;
  try {
    decoded = decodeURI(path);
  } catch {
    // Not decodable: judged as it came.
  }
  return [path, decoded].some((each) => each.startsWith('/api/') || each.startsWith('/collab') || each.startsWith('/mcp'));
}

function isPorted(request: FastifyRequest, liveDoc: boolean): boolean {
  const pattern = request.routeOptions.url;
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  // auth/routes: every method.
  if (pattern === '/api/auth/*') return true;
  // public_site/spa.rs
  if (pattern === '/*') return method === 'GET' && !isPlatformPath(request.url);
  const route = `${method} ${pattern?.replace(/:[^/]+/g, ':')}`;
  return PORTED_ROUTES.has(route) || (liveDoc && LIVEDOC_ROUTES.has(route));
}

/** Must run before the routes are registered. Logs carry the route pattern, never the URL. */
export function installNodeOff(app: FastifyInstance, { liveDoc }: { liveDoc: boolean }): void {
  const off = new WeakSet<FastifyRequest>();
  app.addHook('onRequest', async (request, reply) => {
    if (!isPorted(request, liveDoc)) return;
    off.add(request);
    request.log.warn(`[node-off] ${request.method} ${request.routeOptions.url} 501`);
    const message = 'Node no longer serves this route (PRDM_NODE_OFF=ported): the Rust gateway does';
    return reply.code(501).send({ error: { code: 'not_implemented', message } });
  });
  app.addHook('onResponse', async (request, reply) => {
    if (off.has(request)) return;
    request.log.info(`[node-off] served by Node: ${request.method} ${request.routeOptions.url ?? '(unmatched)'} ${reply.statusCode}`);
  });
}
