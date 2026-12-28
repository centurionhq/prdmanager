/**
 * Read-only git smart-HTTP for the plugin marketplace repository (WO-853): the two `upload-pack`
 * endpoints a clone/fetch needs, and an explicit 403 for everything that would write. Public by design
 * (the repository holds only the published plugin), so it is defensive instead: fixed routes (no
 * request value ever becomes a path or an argument), no shell, bounded body, output, runtime and
 * concurrency, and a per-IP rate limit.
 */
import { execFile } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ForbiddenError, HttpError, RateLimitedError, ValidationError } from '../errors.js';
import { isolatedGitEnv } from '../plugins/build-plugin-repo.js';
import { createKeyedRateLimiter, type KeyedRateLimiter } from '../rate-limit/keyed-rate-limit.js';

export const PLUGIN_GIT_PATH = '/plugins/centurion.git';

/** A fetch request is a list of object ids; even a large negotiation stays far below this. */
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const UPLOAD_PACK_TIMEOUT_MS = 30_000;
const MAX_CONCURRENT_UPLOAD_PACKS = 8;
/** `key=value` items separated by `:` (gitprotocol-http); anything else is dropped, not forwarded. */
const GIT_PROTOCOL_PATTERN = /^version=[0-2](:[a-z0-9-]+(=[a-z0-9._-]+)?){0,8}$/;

/** A clone costs about three requests, and a whole team can share one IP (NAT, or a proxy without
 * `PRDM_TRUST_PROXY`), so this is looser than the public form endpoints: 300 per 15 minutes. */
export function buildPluginGitRateLimiter(app: FastifyInstance): KeyedRateLimiter {
  return createKeyedRateLimiter(app, { max: 300, timeWindowMs: 15 * 60_000 });
}

class PayloadTooLargeError extends HttpError {
  constructor() {
    super('payload_too_large', 'request body exceeds the allowed limit for this endpoint');
  }
}

export interface PluginGitRouteOptions {
  repoDir: string;
  rateLimiter: KeyedRateLimiter;
}

function gitProtocolOf(req: FastifyRequest): string | undefined {
  const header = req.headers['git-protocol'];
  return typeof header === 'string' && GIT_PROTOCOL_PATTERN.test(header) ? header : undefined;
}

function decodeBody(req: FastifyRequest): Buffer {
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const encoding = req.headers['content-encoding'] ?? 'identity';
  if (encoding === 'identity') return body;
  if (encoding !== 'gzip' && encoding !== 'x-gzip') throw new ValidationError('unsupported content-encoding');
  try {
    return gunzipSync(body, { maxOutputLength: MAX_REQUEST_BYTES });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new PayloadTooLargeError();
    throw new ValidationError('invalid gzip body');
  }
}

/** Runs `git upload-pack --stateless-rpc`. A non-zero exit that still produced output is passed through
 * (as `git http-backend` does: protocol v0 ends a shallow negotiation round that way). */
function createUploadPackRunner(repoDir: string) {
  let running = 0;
  return async function uploadPack(flags: string[], protocol: string | undefined, input: Buffer): Promise<Buffer> {
    if (running >= MAX_CONCURRENT_UPLOAD_PACKS) throw new RateLimitedError('too many concurrent fetches');
    running += 1;
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        const child = execFile(
          'git',
          ['upload-pack', '--strict', '--stateless-rpc', ...flags, repoDir],
          {
            env: isolatedGitEnv(protocol ? { GIT_PROTOCOL: protocol } : {}),
            encoding: 'buffer',
            maxBuffer: MAX_RESPONSE_BYTES,
            timeout: UPLOAD_PACK_TIMEOUT_MS,
          },
          (err, stdout) => {
            if (!err) resolve(stdout);
            else if (typeof err.code === 'number' && stdout.length > 0) resolve(stdout);
            else if (typeof err.code === 'number') reject(new ValidationError('invalid upload-pack request'));
            else reject(err);
          },
        );
        // git may exit before reading all of its input; the exit code above is what reports that.
        child.stdin?.on('error', () => {});
        child.stdin?.end(input);
      });
    } finally {
      running -= 1;
    }
  };
}

function sendGit(reply: FastifyReply, contentType: string, body: Buffer): FastifyReply {
  return reply.header('cache-control', 'no-cache').type(contentType).send(body);
}

export function registerPluginGitRoutes(app: FastifyInstance, { repoDir, rateLimiter }: PluginGitRouteOptions): void {
  const uploadPack = createUploadPackRunner(repoDir);
  const onRequest = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const limit = await rateLimiter.check(req, undefined);
    if (limit.allowed) return;
    reply.header('retry-after', String(limit.retryAfterSeconds));
    throw new RateLimitedError();
  };
  const route = { config: { access: { public: true as const } }, onRequest };

  // Encapsulated so that the raw-buffer body parser never applies to any other route of the server.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_REQUEST_BYTES }, (_req, body, done) => done(null, body));

    scope.get(`${PLUGIN_GIT_PATH}/info/refs`, { ...route, exposeHeadRoute: false }, async (req, reply) => {
      if ((req.query as { service?: unknown }).service !== 'git-upload-pack') throw new ForbiddenError('this repository is read-only');
      const protocol = gitProtocolOf(req);
      const advertisement = await uploadPack(['--advertise-refs'], protocol, Buffer.alloc(0));
      // Same rule as `git http-backend`: protocol v2 has no `# service=` preamble.
      const preamble = protocol?.startsWith('version=2') ? '' : '001e# service=git-upload-pack\n0000';
      return sendGit(reply, 'application/x-git-upload-pack-advertisement', Buffer.concat([Buffer.from(preamble), advertisement]));
    });

    scope.post(`${PLUGIN_GIT_PATH}/git-upload-pack`, { ...route, bodyLimit: MAX_REQUEST_BYTES }, async (req, reply) => {
      if (req.headers['content-type'] !== 'application/x-git-upload-pack-request') throw new ValidationError('unsupported content-type');
      const result = await uploadPack([], gitProtocolOf(req), decodeBody(req));
      return sendGit(reply, 'application/x-git-upload-pack-result', result);
    });

    scope.post(`${PLUGIN_GIT_PATH}/git-receive-pack`, route, async () => {
      throw new ForbiddenError('this repository is read-only');
    });
  });
}
