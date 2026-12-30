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

const { Neo4jGraphDatabase } = await import('@prdm/core');
const { createPool } = await import('@prdm/db');
const { buildServer } = await import('../../src/build-server.js');
const { resolveServerEnv } = await import('../../src/env.js');
const { createRenderService } = await import('../../src/render/service.js');
// The rest of what `main.ts` imports that reaches those libraries.
const { createDeepSeekClient } = await import('../../src/agent/deepseek-client.js');
await import('../../src/export/export-job.js');

const env = resolveServerEnv({
  PRDM_PUBLIC_URL: 'http://localhost:4999',
  PRDM_TRUSTED_ORIGINS: 'http://localhost:4999',
  BETTER_AUTH_SECRET: 'x'.repeat(48),
  DATABASE_URL: 'postgres://a:b@127.0.0.1:1/none',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM: 'a@b.co',
  NEO4J_URI: 'bolt://127.0.0.1:1',
  NEO4J_USERNAME: 'n',
  NEO4J_PASSWORD: 'dummydummy',
  NEO4J_DATABASE: 'neo4j',
});
const pool = createPool({ connectionString: env.databaseUrl });
const neo4j = Neo4jGraphDatabase.connect(env.neo4j);
const app = buildServer({ env, pool, neo4j, mailer: {} as never, renderer: createRenderService(), llmClient: createDeepSeekClient({ apiKey: 'dummy' }) });
await app.ready();

// The hook does not see every `require`; its cache does.
const files = [...urls, ...Object.keys(createRequire(import.meta.url).cache)];
const loaded = new Set(files.flatMap((file) => /node_modules\/(playwright-core|pptxgenjs|openai)\//.exec(file)?.[1] ?? []));
console.log(`LOADED ${JSON.stringify([...loaded].sort())}`);
process.exit(0);
