#!/usr/bin/env node
// SDD-006: bootstrap for the SaaS server. The only module in this package allowed to read `process.env`
// or call `.listen()` — everything else takes its dependencies injected (see build-server.ts).
import { existsSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { Neo4jGraphDatabase } from '@prdm/core';
import { createPool, reconcileSuperadminMemberships } from '@prdm/db';
import { buildServer } from './build-server.js';
import { createDeepSeekClient } from './agent/deepseek-client.js';
import { createRedactingLogger } from './agent/redacting-logger.js';
import type { LlmClient } from './agent/llm-client.js';
import { createDesignJobRunner } from './design/generate-job.js';
import { createExportJobRunner } from './export/export-job.js';
import { createRenderService } from './render/service.js';
import { installShutdown } from './shutdown.js';
import { DEFAULT_SERVER_HOST, resolveServerEnv } from './env.js';
import { buildLoggerOptions } from './logging.js';
import { NodemailerMailer } from './nodemailer-mailer.js';
import { preparePluginRepo } from './plugins/build-plugin-repo.js';
import { createProjectSource } from './connectors/project-source.js';
import { connectorFetcherFrom, createConnectorEgress } from './connectors/http-json.js';
import { createDataResolver } from './connectors/resolver.js';
import { createPreviewServer } from './preview/listener.js';
import { createScreenRenderer } from './render/renderer.js';

// `dist/main.js` and `../../app/dist` are resolved relative to this compiled file's own location — never
// `process.cwd()` — so `npm run server` works from any directory (mirrors `packages/web/src/server.ts`).
const APP_DIST = new URL('../../app/dist', import.meta.url);
const PLUGINS_DIR = new URL('../../../plugins', import.meta.url);

async function main(): Promise<void> {
  const env = resolveServerEnv(process.env);
  const pool = createPool({ connectionString: env.databaseUrl, maxConnections: env.databaseMaxConnections });
  const mailer = new NodemailerMailer(env.smtp);
  // SDD-007 "PgProjectEngine" (WO-137): connects lazily (the driver itself never opens a socket up
  // front) and applies the graph's own schema migrations, idempotent and safe on every boot exactly
  // like `packages/testkit`'s equivalent does for tests.
  const neo4j = Neo4jGraphDatabase.connect(env.neo4j);
  await neo4j.migrate();

  const staticDir = fileURLToPath(APP_DIST);
  if (!existsSync(staticDir)) {
    throw new Error(`app bundle not found at ${staticDir}; run "npm run build --workspace=@prdm/app" first`);
  }

  // SDD-009: the agent is only registered at all when a real DeepSeek key is configured (ADR-006 "no se
  // habilita por variable de entorno" refers to FakeLlmClient specifically — this is the one real
  // construction site for the production LlmClient, driven by the already-validated env, not a boolean
  // flag). A standalone pino instance (not the Fastify app's own — that doesn't exist until buildServer
  // returns) with the same redact paths as every other log line, plus createRedactingLogger's substring
  // scrub as defense in depth for the raw message text pino's path-based redact can't reach.
  const llmClient: LlmClient | undefined = env.deepseek
    ? createDeepSeekClient({
        apiKey: env.deepseek.apiKey,
        baseUrl: env.deepseek.baseUrl,
        model: env.deepseek.model,
        logger: createRedactingLogger(pino(buildLoggerOptions({ level: 'warn', name: 'deepseek-client' })), env.deepseek.apiKey),
      })
    : undefined;

  const pluginRepo = preparePluginRepo({ pluginsDir: fileURLToPath(PLUGINS_DIR), publicUrl: env.publicUrl }, (err) =>
    console.warn('[prdm-server] plugin marketplace disabled:', err instanceof Error ? err.message : err),
  );

  // SDD-155: one renderer for the routes, which say what it can do, and the exports, which use it.
  const renderer = createRenderService({ enabled: env.renderer !== false });
  // One fetcher for the API and the previews: both take turns from the same rows.
  let logEgress: (entry: unknown) => void = () => undefined;
  const connectorFetcher = connectorFetcherFrom(pool, env, createConnectorEgress(env, (entry) => logEgress(entry)));
  const app = buildServer({ env, pool, connectorFetcher, mailer, staticDir, neo4j, llmClient, pluginRepoDir: pluginRepo?.repoDir, renderer });

  // Security review #1 (WO-101): the superadmin-org-creation flow can't be one DB transaction (better-auth's
  // internal writes aren't composable), so a crash mid-flow can leave a superadmin holding a stray `member`
  // row. Idempotent and cheap — safe to run on every boot.
  const reconciled = await reconcileSuperadminMemberships(pool);
  if (reconciled > 0) app.log.warn({ reconciled }, '[prdm-server] removed stray superadmin organization memberships at startup');

  logEgress = (entry) => app.log.info({ egress: entry }, 'outbound request');

  // ADR-013 D1: designs are served by a listener of their own, on another port and so another origin.
  const preview = env.preview && createPreviewServer({ pool, secret: env.betterAuthSecret, appOrigin: new URL(env.publicUrl).origin, logger: app.log, data: createDataResolver({ pool, projectSource: createProjectSource({ pool, neo4j }), fetcher: connectorFetcher }) });
  // A busy port costs the previews, not the server.
  preview?.on('error', (error) => app.log.error({ error: error.name }, '[prdm-server] design previews are unavailable'));

  // ADR-012 D7: design generation runs in this process, and only when there is a model to run it.
  const screenRenderer = env.designRenderer && createScreenRenderer({ browserPath: env.designRenderer.browserPath, log: app.log });
  const designJobs = llmClient && createDesignJobRunner({ pool, neo4j, llmClient, env, renderer: screenRenderer, model: env.deepseek!.model, concurrency: env.designJobs.concurrency, logger: app.log });

  const exportJobs = createExportJobRunner({ pool, renderer, logger: app.log });

  installShutdown({
    run: async (signal) => {
      // Chat turns first, with everything else still up. Ctrl-C does not wait for them: it cuts and saves.
      await app.drainAgentTurns(signal === 'SIGINT' ? { graceMs: 0 } : undefined);
      preview?.close();
      // Before the pool closes: what was running goes back to the queue.
      await designJobs?.stop();
      await exportJobs.stop();
      await app.close();
      await neo4j.close();
      await pool.end();
      pluginRepo?.dispose();
    },
  });

  await app.listen({ host: DEFAULT_SERVER_HOST, port: env.serverPort });
  designJobs?.start();
  exportJobs.start();
  preview?.listen(env.preview!.port, DEFAULT_SERVER_HOST, () => app.log.info({ port: env.preview!.port }, '[prdm-server] design previews listening'));
}

main().catch((err: unknown) => {
  console.error('[prdm-server] fatal error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
