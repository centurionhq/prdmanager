/**
 * Registers `/mcp` and `/mcp/:graphProjectId`. What answers them is in `./mcp-remote.js` and is loaded by the first
 * request, so an idle server does not hold the MCP SDK and its tools (SDD-177).
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { McpRouteParams, RegisterMcpRemoteRoutesOptions } from './mcp-remote.js';

/** SDD-010 doesn't pin an exact number here — a judgment call, generous enough for a normal
 * implement-a-work-order session, tight enough to bound abuse of a single leaked token. */
export const DEFAULT_MCP_TOOL_RATE_LIMIT_PER_MINUTE = 120;

const METHOD_NOT_ALLOWED_BODY = { jsonrpc: '2.0' as const, error: { code: -32000, message: 'Method not allowed.' }, id: null };

/** `GET`/`DELETE` never reach the transport, which would otherwise open an SSE stream for `GET`. */
function sendMethodNotAllowed(reply: FastifyReply): void {
  void reply.code(405).send(METHOD_NOT_ALLOWED_BODY);
}

export function registerMcpRemoteRoutes(app: FastifyInstance, opts: RegisterMcpRemoteRoutesOptions): void {
  const config = { access: { kind: 'bearer' as const, scope: 'any' as const } };

  app.post<{ Params: McpRouteParams }>('/mcp/:graphProjectId', { config }, async (req, reply) => {
    const { handleProjectMcpPost } = await import('./mcp-remote.js');
    return handleProjectMcpPost(req, reply, opts);
  });
  app.post('/mcp', { config }, async (req, reply) => {
    const { handleBareMcpPost } = await import('./mcp-remote.js');
    return handleBareMcpPost(req, reply, opts);
  });
  for (const url of ['/mcp/:graphProjectId', '/mcp']) {
    app.get(url, { config }, (_req, reply) => sendMethodNotAllowed(reply));
    app.delete(url, { config }, (_req, reply) => sendMethodNotAllowed(reply));
  }
}
