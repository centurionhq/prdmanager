// The Node server with no database, for what needs none: `node node_site.mjs <dist> <publicUrl>`. Writes
// `<port> <commit of the plugin repository>` and serves until its stdin closes. Needs `npm run typecheck`.
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import pg from '../../../../node_modules/pg/lib/index.js';
import { buildServer } from '../../../../packages/server/dist/build-server.js';
import { preparePluginRepo } from '../../../../packages/server/dist/plugins/build-plugin-repo.js';

const [staticDir, publicUrl] = process.argv.slice(2);
const pluginsDir = fileURLToPath(new URL('../../../../plugins', import.meta.url));
const repo = preparePluginRepo({ pluginsDir, publicUrl }, (error) => {
  throw error;
});
const env = { nodeEnv: 'production', publicUrl, trustProxy: false, trustedOrigins: [publicUrl], betterAuthSecret: 's'.repeat(32), renderer: false, collabMaxPayloadBytes: 1048576, collabLimits: {}, agentQuotas: {}, designJobs: {} };
// Never connected: the routes asked here do not reach it.
const pool = new pg.Pool({ connectionString: 'postgres://prdm_app:x@127.0.0.1:1/prdm' });
const app = buildServer({ env, pool, mailer: { send: async () => {} }, staticDir, pluginRepoDir: repo.repoDir, logger: false });
await app.listen({ host: '127.0.0.1', port: 0 });
const commit = execFileSync('git', ['--git-dir', repo.repoDir, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
process.stdout.write(`${app.server.address().port} ${commit}\n`);
process.stdin.resume();
process.stdin.on('end', () => {
  repo.dispose();
  process.exit(0);
});
