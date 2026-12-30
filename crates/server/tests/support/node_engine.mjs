// What Node answers over the same database: `node node_engine.mjs <mode> <appUrl> <orgId> <projectId>
// [falkorUrl namespace]`, mode `inspect`, `refresh` or `publish`. Needs `npm run typecheck` (it builds dist).
import pg from '../../../../node_modules/pg/lib/index.js';
import { createPgProjectEngine } from '../../../../packages/server/dist/engine/pg-project-engine.js';
import { buildProjectSettings } from '../../../../packages/server/dist/engine/pg-project-settings.js';
import { FalkorGraphDatabase } from '../../../../packages/core/dist/index.js';

const [mode, connectionString, orgId, projectId, falkorUrl, namespace] = process.argv.slice(2);
const pool = new pg.Pool({ connectionString, max: 4 });
const { rows } = await pool.query('select set_config($1, $2, false)', ['app.org_id', orgId]).then(() =>
  pool.query('select name, graph_project_id as "graphProjectId", settings from projects where id = $1', [projectId]),
);
const settings = buildProjectSettings({ id: projectId, ...rows[0] });
let database;
let store = { writeSnapshot: async () => {} };
if (falkorUrl) {
  const url = new URL(falkorUrl);
  database = FalkorGraphDatabase.connect({ host: url.hostname, port: Number(url.port), password: url.password, namespace });
  store = database.forProject(settings.project);
}
const engine = createPgProjectEngine({ pool, orgId, projectId, settings, store });
if (mode === 'publish') await engine.republish();
else process.stdout.write(JSON.stringify(await engine[mode]()));
await database?.close();
await pool.end();
