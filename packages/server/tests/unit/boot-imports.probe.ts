// Child process of boot-imports.test.ts: builds the server against closed ports and prints which of the
// heavy libraries were loaded by then.
import { registerHooks } from 'node:module';

const loaded = new Set<string>();
registerHooks({
  load(url, context, nextLoad) {
    const library = /node_modules\/(playwright-core)\//.exec(url)?.[1];
    if (library) loaded.add(library);
    return nextLoad(url, context);
  },
});

const { Neo4jGraphDatabase } = await import('@prdm/core');
const { createPool } = await import('@prdm/db');
const { buildServer } = await import('../../src/build-server.js');
const { resolveServerEnv } = await import('../../src/env.js');
const { createRenderService } = await import('../../src/render/service.js');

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
const app = buildServer({ env, pool, neo4j, mailer: {} as never, renderer: createRenderService() });
await app.ready();

console.log(`LOADED ${JSON.stringify([...loaded].sort())}`);
process.exit(0);
