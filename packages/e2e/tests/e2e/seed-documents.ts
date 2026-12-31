/**
 * Published documents written straight into the journey's project, for a spec that needs them on screen
 * but is not about authoring them: `full-journey.spec.ts` publishes an FB and a BC through the editor.
 */
import { expect } from '@playwright/test';
import { mutationHeaders } from '../helpers/csrf.js';
import { PASSWORD, type Journey } from './harness.js';

/** `[docId, kind, title, published markdown]`. */
export type SeedDocument = readonly [string, string, string, string];

export async function seedDocuments(journey: Journey, documents: readonly SeedDocument[]): Promise<void> {
  const { app, baseUrl, org, project, alice } = journey;
  for (const [docId, kind, title, content] of documents) {
    await journey.pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, $3, $4, $5, $6, 'generated', 'published', $7)`,
      [org.id, project.id, docId, kind, title, `docs/${docId}.md`, content],
    );
  }
  // A new document has no baseline, so the first inspection reports it as changed: acknowledge it.
  const host = { host: new URL(baseUrl).host };
  const signIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: alice.email, password: PASSWORD }, headers: host });
  const cookie = (Array.isArray(signIn.headers['set-cookie']) ? signIn.headers['set-cookie'][0] : signIn.headers['set-cookie'])!.split(';')[0]!;
  const ack = await app.inject({
    method: 'POST',
    url: `/api/app/organizations/${org.slug}/projects/${project.slug}/drift/acknowledge`,
    headers: await mutationHeaders(app, host, baseUrl, cookie),
    payload: { target: 'all' },
  });
  expect(ack.statusCode).toBe(200);
}

/** A feedback that justifies one approved business case: the least that gives Planta a row. */
export const ONE_PLANTA_ROW: readonly SeedDocument[] = [
  ['FB-001', 'FB', 'La banda de la Planta precisa cinco KPIs', '---\nid: FB-001\ntype: FB\ntitle: "La banda de la Planta precisa cinco KPIs"\nstatus: triaged\ninforms: ["BC-001"]\n---\n\ncuerpo\n'],
  [
    'BC-001',
    'BC',
    'Caso de negocio: banda de la Planta',
    '---\nid: BC-001\ntype: BC\ntitle: "Caso de negocio: banda de la Planta"\nstatus: approved\njustified_by: ["FB-001"]\n---\n\n## Problema\n\nx\n\n## Impacto esperado\n\nx\n\n## Métrica de éxito\n\nx\n\n## Costo estimado\n\nx\n',
  ],
];
