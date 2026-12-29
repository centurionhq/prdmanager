/**
 * `.../connectors` and `.../designs/:design/data` (SDD-156, PRD-046 R18.4; WO-1103). Anyone who can see the
 * project sees which sources there are and how fresh a board is; only an administrator saves or tries one.
 * A credential goes in and never comes back, and it is never sent to a host it was not entered for.
 */
import { can, createConnectorSchema, dataFreshness, dataSourceKey, DATA_LIMITS, PROJECT_SOURCE_KEY, type Connector, type DataSnapshot } from '@prdm/contracts';
import { createTenantDb, type ConnectorRecord } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { boundSources } from '../connectors/bind.js';
import { secretBinding, type ConnectorFetcher } from '../connectors/http-json.js';
import type { ProjectSource } from '../connectors/project-source.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';
import { userAgentOf } from './projects.js';

export const CONNECTORS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/connectors';
export const DESIGN_DATA_ROUTE = `${DESIGNS_ROUTE}/:designId/data`;

const PROJECT_SOURCE_NAME = 'Métricas del proyecto';
const INTERNAL_INTERVAL_SECONDS = 60;

const session = { config: { access: { kind: 'session' as const } } };

export interface ConnectorRoutesOptions {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  fetcher: ConnectorFetcher;
  projectSource?: ProjectSource;
}

const statusOf = (record: ConnectorRecord): Connector['status'] => (record.lastFailureAt ? 'down' : record.lastSuccessAt ? 'ok' : 'unknown');

const internalSource: Connector = {
  id: PROJECT_SOURCE_KEY,
  key: PROJECT_SOURCE_KEY,
  name: PROJECT_SOURCE_NAME,
  kind: 'internal',
  host: null,
  url: null,
  hasCredential: false,
  minIntervalSeconds: INTERNAL_INTERVAL_SECONDS,
  status: 'ok',
  lastSuccessAt: null,
  lastFailureAt: null,
};

function toConnector(record: ConnectorRecord, admin: boolean): Connector {
  return {
    id: record.id,
    key: record.key,
    name: record.name,
    kind: 'http_json',
    host: new URL(record.url).hostname,
    // The whole address may name things only who configures it should see.
    url: admin ? record.url : null,
    hasCredential: record.hasCredential,
    minIntervalSeconds: record.minIntervalSeconds,
    status: statusOf(record),
    lastSuccessAt: record.lastSuccessAt?.toISOString() ?? null,
    lastFailureAt: record.lastFailureAt?.toISOString() ?? null,
  };
}

export function registerConnectorRoutes(app: FastifyInstance, { auth, pool, env, fetcher, projectSource }: ConnectorRoutesOptions): void {
  const { access, findDesign } = createDesignAccess({ auth, pool, env });
  const connectorsOf = (orgId: string) => createTenantDb(pool).forOrg(orgId).connectors;

  const audit = (req: FastifyRequest, context: Awaited<ReturnType<typeof access>>, action: string, target: string, metadata: Record<string, unknown> = {}) =>
    context.repos.auditLog.record({ projectId: context.project.id, actorType: 'user', actorId: context.userId, action, target, metadata, ip: req.ip, userAgent: userAgentOf(req) });

  function parseInput(body: unknown) {
    const input = createConnectorSchema.safeParse(body);
    if (!input.success) throw new ValidationError('invalid connector: an https address, a name and how often to ask');
    if (!fetcher.egress.allows(new URL(input.data.url).hostname)) throw new ValidationError('destination_not_allowed');
    if (input.data.credential !== undefined && !fetcher.secrets) throw new ValidationError('credentials_disabled');
    return input.data;
  }

  app.get(CONNECTORS_ROUTE, session, async (req) => {
    const context = await access(req, 'view');
    const admin = can(context.subject, 'manage_project_settings');
    const records = await connectorsOf(context.org.id).list(context.project.id);
    return {
      connectors: [internalSource, ...records.map((record) => toConnector(record, admin))],
      canManage: admin,
      httpEnabled: fetcher.egress.enabled,
      credentialsEnabled: fetcher.secrets !== undefined,
    };
  });

  app.post(CONNECTORS_ROUTE, session, async (req) => {
    const context = await access(req, 'manage_project_settings');
    const { credential, ...input } = parseInput(req.body);
    const key = dataSourceKey(input.name);
    if (!key || key === PROJECT_SOURCE_KEY) throw new ValidationError('that name cannot be used');
    const record = await connectorsOf(context.org.id).create({
      ...input,
      projectId: context.project.id,
      key,
      createdBy: context.userId,
      max: DATA_LIMITS.maxConnectors,
      secret: credential === undefined ? undefined : (id) => fetcher.secrets!.seal(credential, secretBinding(context.project.id, id)),
    });
    if (!record) throw new ConflictError('there is already a source with that name, or the project has too many');
    await audit(req, context, 'connector.created', record.id, { host: new URL(record.url).hostname, credential: record.hasCredential });
    return { connector: toConnector(record, true) };
  });

  async function findConnector(req: FastifyRequest) {
    const context = await access(req, 'manage_project_settings');
    const id = z.uuid().safeParse((req.params as { connectorId: string }).connectorId);
    const record = id.success ? await connectorsOf(context.org.id).find(context.project.id, id.data) : null;
    if (!record) throw new NotFoundError();
    return { context, record };
  }

  app.put(`${CONNECTORS_ROUTE}/:connectorId`, session, async (req) => {
    const { context, record } = await findConnector(req);
    const { credential, ...input } = parseInput(req.body);
    if (credential === undefined && record.hasCredential && new URL(input.url).hostname !== new URL(record.url).hostname) {
      throw new ValidationError('credential_required_for_new_host');
    }
    const secret = credential === undefined ? undefined : fetcher.secrets!.seal(credential, secretBinding(context.project.id, record.id));
    const keepingCredentialOf = secret === undefined ? record.url : undefined;
    const saved = await connectorsOf(context.org.id).update(context.project.id, record.id, { ...input, secret, keepingCredentialOf });
    if (!saved) throw new ConflictError('the source changed while you were editing it; open it again');
    await audit(req, context, 'connector.updated', saved.id, { host: new URL(saved.url).hostname, credentialChanged: secret !== undefined });
    return { connector: toConnector(saved, true) };
  });

  app.post(`${CONNECTORS_ROUTE}/:connectorId/test`, session, async (req) => {
    const { context, record } = await findConnector(req);
    const reading = await fetcher.read(context.org.id, context.project.id, record);
    await audit(req, context, 'connector.tested', record.id, { asked: reading.asked, failed: reading.failed });
    const saved = await connectorsOf(context.org.id).find(context.project.id, record.id);
    return { connector: toConnector(saved!, true), asked: reading.asked, retryAt: reading.asked ? null : retryAt(saved!) };
  });

  const retryAt = (record: ConnectorRecord) => (record.attemptedAt ? new Date(record.attemptedAt.getTime() + record.minIntervalSeconds * 1000).toISOString() : null);

  /** The sources the screens of this revision bind, with what is known of each. */
  async function snapshot(req: FastifyRequest, refresh: boolean) {
    const context = await findDesign(req, 'view');
    const { design, project, org, repos } = context;
    const revision = design.revision > 0 ? await repos.designs.findRevision(design.id, design.revision) : null;
    const wanted = new Set<string>();
    for (const file of revision?.files.filter(({ path }) => path.endsWith('.html')) ?? []) {
      const content = await repos.designs.readFileVersion(design.id, file.path, file.version);
      for (const source of content === null ? [] : boundSources(content)) wanted.add(source);
    }
    const sources: DataSnapshot['sources'] = [];
    let asked = false;
    let next: string | null = null;
    if (wanted.has(PROJECT_SOURCE_KEY)) {
      const reading = await projectSource?.(org.id, project).catch(() => null);
      sources.push({ key: PROJECT_SOURCE_KEY, name: PROJECT_SOURCE_NAME, freshness: reading ? 'updated' : 'down', fetchedAt: reading?.fetchedAt ?? null });
    }
    const records = wanted.size > sources.length ? await connectorsOf(org.id).list(project.id) : [];
    for (const key of [...wanted].filter((source) => source !== PROJECT_SOURCE_KEY).slice(0, DATA_LIMITS.maxSources)) {
      const record = records.find((candidate) => candidate.key === key);
      if (!record) {
        sources.push({ key, name: key, freshness: 'down', fetchedAt: null });
        continue;
      }
      const reading = refresh ? await fetcher.read(org.id, project.id, record) : null;
      const current = reading ? await connectorsOf(org.id).find(project.id, record.id) : record;
      asked ||= reading?.asked ?? false;
      const turn = retryAt(current!);
      if (turn && (next === null || turn < next)) next = turn;
      const fetchedAt = current!.lastSuccessAt?.toISOString() ?? null;
      sources.push({ key, name: record.name, fetchedAt, freshness: dataFreshness({ fetchedAt, failed: current!.lastFailureAt !== null, intervalSeconds: record.minIntervalSeconds }) });
    }
    if (refresh && sources.length > 0) await audit(req, context, 'design.data_refreshed', design.id, { asked });
    // `retryAt` only when a refresh asked no source at all: the interval of every one is still running.
    return { sources, retryAt: refresh && !asked && records.length > 0 ? next : null };
  }

  app.get(DESIGN_DATA_ROUTE, session, (req) => snapshot(req, false));
  app.post(DESIGN_DATA_ROUTE, session, (req) => snapshot(req, true));
}
