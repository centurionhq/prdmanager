/**
 * WO-1361: what the Node server makes of the designs `design_routes.rs` wrote through the gateway, and what
 * its own store does over a twin of one of them. Test data only.
 */
import { createTenantDb } from '@prdm/db';
import pg from 'pg';
import { createMcpDesigns } from '../../../../packages/server/src/api/mcp-designs.js';
import { publicationPreview } from '../../../../packages/server/src/design/approval.js';
import { pinnedDesignSystem } from '../../../../packages/server/src/design/pins.js';
import { createShippedDesignSystems } from '../../../../packages/server/src/design/shipped-systems.js';
import { toComments } from '../../../../packages/server/src/api/design-comments.js';
import { projectCards } from '../../../../packages/server/src/catalog/project-cards.js';
import { createShippedCatalog } from '../../../../packages/server/src/catalog/shipped.js';
import { findSystem } from '../../../../packages/server/src/design/project-systems.js';
import { createDesignStore } from '../../../../packages/server/src/design/store.js';

const [databaseUrl, request] = process.argv.slice(2) as [string, string];
const { org, project, design, twin, system, edits } = JSON.parse(request);
const pool = new pg.Pool({ connectionString: databaseUrl });
const repos = createTenantDb(pool).forOrg(org);
const store = createDesignStore(pool, org);

const outcomes: string[] = [];
for (const { path, operations } of edits) {
  const file = (await repos.designs.readFile(twin, path))!;
  try {
    await store.editFile(twin, { path, expectedVersion: file.version, operations }, { createdBy: 'u' });
    outcomes.push('ok');
  } catch (error: unknown) {
    outcomes.push((error as { code?: string }).code ?? 'error');
  }
}

const files = async (id: string) => Promise.all((await repos.designs.listFiles(id)).map(async ({ path }) => [path, (await repos.designs.readFile(id, path))!.content]));

const catalog = createShippedDesignSystems();
const mcp = createMcpDesigns({ pool, orgId: org, projectId: project, catalog, userId: 'u' });
const document = (await repos.forProject(project).documents.findByDocId('PRD-001'))!.document;

const fencedData = (value: unknown) => JSON.parse(JSON.stringify(value));
const cards = await projectCards(createShippedCatalog(), repos, project);

console.log(
  JSON.stringify({
    mcp: {
      list: await mcp.list('PRD-001'),
      get: await mcp.get(design),
      content: (await mcp.readFile(design, 'index.html'))!.content.slice(0, 40),
      diff: await mcp.diff(design, 1),
      issues: await mcp.validate(design),
      comments: await mcp.comments(design),
      skills: fencedData(await mcp.loadSkill(undefined)),
      skill: fencedData(await mcp.loadSkill('deck')),
      seed: fencedData(await mcp.readSkillFile({ skill: 'deck', path: 'seed.html' })),
    },
    catalog: cards.map((card) => card.entry),
    preview: await publicationPreview({ repos, catalog, projectId: project }, document.id),
    tokensCss: (await pinnedDesignSystem(catalog, repos.designSystems, project))!.tokensCss,
    shippedCss: (await catalog.list()).find((entry) => entry.id === 'centurion')!.tokensCss,
    outcomes,
    files: await files(design),
    twin: await files(twin),
    comments: await toComments(repos.designs, design, await repos.designComments.list(design)),
    system: await findSystem(repos.designSystems, project, system),
  }),
);
await pool.end();
