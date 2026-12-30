// Child process of boot-imports.test.ts: builds the server against closed ports and prints which of the
// heavy libraries were loaded by then.
import { createRequire, registerHooks } from 'node:module';

const urls: string[] = [];
registerHooks({
  load(url, context, nextLoad) {
    urls.push(url);
    return nextLoad(url, context);
  },
});

const { FalkorGraphDatabase } = await import('@prdm/core');
const { createPool } = await import('@prdm/db');
const { buildServer } = await import('../../src/build-server.js');
const { resolveServerEnv } = await import('../../src/env.js');
const { createRenderService, playwrightHeadlessShell } = await import('../../src/render/service.js');
// The rest of what `main.ts` imports that reaches those libraries.
const { createDeepSeekClient } = await import('../../src/agent/deepseek-client.js');
await import('../../src/export/export-job.js');
const { NodemailerMailer } = await import('../../src/nodemailer-mailer.js');

const env = resolveServerEnv({
  PRDM_PUBLIC_URL: 'http://localhost:4999',
  PRDM_TRUSTED_ORIGINS: 'http://localhost:4999',
  BETTER_AUTH_SECRET: 'x'.repeat(48),
  DATABASE_URL: 'postgres://a:b@127.0.0.1:1/none',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM: 'a@b.co',
  PRDM_FALKORDB_PORT: '1',
  FALKORDB_PASSWORD: 'dummydummy',
});
const pool = createPool({ connectionString: env.databaseUrl });
const graphDb = FalkorGraphDatabase.connect(env.falkor);
const app = buildServer({ env, pool, graphDb, mailer: new NodemailerMailer(env.smtp), renderer: createRenderService(), llmClient: createDeepSeekClient({ apiKey: 'dummy' }) });
await app.ready();
// Finding the browser does not load the library here either: it happens on a request, not at boot (PRD-050).
playwrightHeadlessShell();

// The hook does not see every `require`; its cache does.
const files = [...urls, ...Object.keys(createRequire(import.meta.url).cache)];
const loaded = new Set(files.flatMap((file) => /node_modules\/(playwright-core|pptxgenjs|openai|nodemailer|@modelcontextprotocol\/sdk)\//.exec(file)?.[1] ?? []));
console.log(`LOADED ${JSON.stringify([...loaded].sort())}`);
process.exit(0);
