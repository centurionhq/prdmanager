/** Published, approved documents that others hang from. Free of Vitest, so the Playwright journeys use it too. */
import type { PgTestDb } from '@prdm/testkit';

async function insertPublished(pg: PgTestDb, scope: { orgId: string; projectId: string }, docId: string, kind: string, title: string, raw: string): Promise<void> {
  await pg.ownerPool.query(
    `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
     VALUES ($1, $2, $3, $4, $5, $6, 'collab', 'published', $7)`,
    [scope.orgId, scope.projectId, docId, kind, title, `docs/${kind.toLowerCase()}/${docId}.md`, raw],
  );
}

/** A published, approved PRD hanging from {@link seedApprovedBusinessCase}'s BC. */
export async function seedApprovedPrd(pg: PgTestDb, scope: { orgId: string; projectId: string }): Promise<void> {
  await insertPublished(pg, scope, 'PRD-901', 'PRD', 'Aviso', '---\nid: PRD-901\ntype: PRD\ntitle: "Aviso"\nstatus: approved\nimplements: []\njustified_by: ["BC-901"]\ntags: []\n---\n\n## Problema\n\nNadie se entera.\n');
}

/** A published, approved BC (and the FB that justifies it): what a PRD can hang from. */
export async function seedApprovedBusinessCase(pg: PgTestDb, scope: { orgId: string; projectId: string }): Promise<void> {
  const insert = (docId: string, kind: string, title: string, raw: string) => insertPublished(pg, scope, docId, kind, title, raw);
  await insert('FB-901', 'FB', 'Se atrasan las órdenes', '---\nid: FB-901\ntype: FB\ntitle: "Se atrasan las órdenes"\nstatus: new\nroot: true\n---\n\nNadie se entera.\n');
  await insert(
    'BC-901',
    'BC',
    'Avisar atrasos',
    '---\nid: BC-901\ntype: BC\ntitle: "Avisar atrasos"\nstatus: approved\njustified_by: ["FB-901"]\ntags: []\n---\n\n## Problema\n\nNadie se entera.\n\n## Impacto esperado\n\nSe destraba antes.\n\n## Métrica de éxito\n\nDías hasta el aviso.\n\n## Costo estimado\n\nUna iteración.\n',
  );
}
