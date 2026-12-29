/**
 * Handing designs to whoever builds, asked in the chat (SDD-168; WO-1210, 1211, 1212; canvas
 * `Construir-Entrega*.dc.html`): the agent only leaves a card or shows something; the person's click associates,
 * publishes or approves, with their own permissions.
 */
import * as Y from 'yjs';
import { createTenantDb, designSystemStamp, DesignsChangedError } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { approveSystem, blankDocument, createSystem } from '../../src/design/project-systems.js';
import { createCollabPersistenceExtension } from '../../src/collab/persistence.js';
import { createDesignStore } from '../../src/design/store.js';
import { createAndSubmitDocument } from '../../src/documents/create-and-submit.js';
import { liveBody, typeByHand } from '../helpers/live-body.js';
import { calls, says, seedApprovedBusinessCase, sseEvents, toolResults, useConstruirServer, type SseEvent } from '../helpers/construir.js';

const server = useConstruirServer();
const screen = (title: string) => `<!doctype html>\n<html><head></head><body><main data-cn-id="main"><h1 data-cn-id="titulo">${title}</h1></main></body></html>\n`;
const cardOf = (events: readonly SseEvent[]) => events.filter((event) => event.type === 'card').at(-1)?.card as any;

/** `turns` gets the design's id, which only exists once the setup made it. */
async function setup(turns: (ids: { designId: string }) => FakeLlmScript, options: { as?: 'admin' | 'editor' } = {}) {
  const script: Extract<FakeLlmScript, readonly unknown[]>[number][] = [];
  const llm = createFakeLlmClient(script);
  const ctx = await server.setup(llm);
  await seedApprovedBusinessCase(server.pg, { orgId: ctx.org.id, projectId: ctx.project.id });
  const person = options.as === 'editor' ? ctx.editor : await ctx.user({ project: 'admin' });
  const repos = createTenantDb(server.pg.appPool).forOrg(ctx.org.id);
  const { documents } = repos.forProject(ctx.project.id);
  const created = await createAndSubmitDocument(
    { documents },
    { kind: 'PRD', title: 'Avisar atrasos', createdBy: person.id, submitForReview: false, fields: { justified_by: ['BC-901'] } },
  );
  const docId = created.document.docId;
  const conversationId = await ctx.createConversation(person.cookie);
  await repos.agent.conversations.attachDocument(conversationId, created.document.id);
  const design = await repos.designs.create({ projectId: ctx.project.id, conversationId, title: 'Panel de atrasos', kind: 'web_prototype', createdBy: person.id });
  const store = createDesignStore(server.pg.appPool, ctx.org.id);
  const write = (path: string, content: string, expectedVersion: number | null) => store.writeFile(design.id, { path, content, expectedVersion }, { createdBy: person.id, origin: 'agent', summary: 's' });
  await write('index.html', screen('Alta'), null);
  script.push(...turns({ designId: design.id }));

  const send = async (message: string) => {
    const res = await ctx.post(`${ctx.base()}/${conversationId}/messages`, { message }, person.cookie);
    expect(res.statusCode, res.payload).toBe(200);
    return sseEvents(res.payload);
  };
  const answer = async (cardId: string, confirmed: boolean, extra: Record<string, unknown> = {}) => {
    const res = await ctx.post(`${ctx.base()}/${conversationId}/card`, { cardId, kind: 'confirm', confirmed, ...extra }, person.cookie);
    return { status: res.statusCode, body: res.payload, events: sseEvents(res.payload) };
  };
  const said = async () => (await ctx.get(`${ctx.base()}/${conversationId}`, person.cookie)).json().messages.findLast((message: any) => message.role === 'user').content as string;
  const linked = async () => (await repos.designs.findById(design.id))!;
  const link = () => repos.designs.setDocument(design.id, created.document.id, 'alcance');
  const designs = async () => (await ctx.get(`${ctx.projectUrl()}/designs?conversationId=${conversationId}`, person.cookie)).json().designs as any[];
  const pins = async () => (await server.pg.ownerPool.query<{ revision: number }>('SELECT revision FROM design_pins ORDER BY seq')).rows.map((row) => row.revision);
  const audit = async () => (await server.pg.ownerPool.query<{ action: string }>(`SELECT action FROM audit_log WHERE action LIKE 'design.%' OR action = 'document.published' ORDER BY created_at, action`)).rows.map((row) => row.action);
  const state = async () => (await server.pg.ownerPool.query('SELECT workflow_state FROM documents WHERE id = $1', [created.document.id])).rows[0]!.workflow_state as string;
  const preview = async () => (await ctx.get(`${ctx.projectUrl()}/documents/${docId}/design-pins`, person.cookie)).json();
  const card = async (message: string) => cardOf(await send(message));
  /** As opening it in the editor does: the working copy starts from what is written. */
  const open = () => createCollabPersistenceExtension({ pool: server.pg.appPool }).onLoadDocument({ documentName: `${ctx.project.id}:${created.document.id}`, document: new Y.Doc({ gc: false }) });
  const type = (text: string) => typeByHand(server.pg, ctx.org.id, created.document.id, (body) => body.insert(body.length, `\n${text}\n`), person.id);
  const publishedText = async () => (await server.pg.ownerPool.query('SELECT published_raw FROM documents WHERE id = $1', [created.document.id])).rows[0]!.published_raw as string;
  const otherSystem = async () => {
    const document = { ...blankDocument('Acme'), tokens: { ...blankDocument('x').tokens, color: { light: { '--bg': '#123456' }, dark: {} } } };
    const system = await createSystem(repos.designSystems, ctx.project.id, { document, origin: { kind: 'manual' }, createdBy: person.id });
    await approveSystem(repos.designSystems, ctx.project.id, system.id, 1, person.id);
    await repos.designSystems.setActive(ctx.project.id, system.id, person.id);
  };
  return { ...ctx, card, open, type, publishedText, otherSystem, person, llm, docId, documentRowId: created.document.id, conversationId, designId: design.id, repos, write, send, answer, said, linked, link, designs, pins, audit, state, preview };
}

describe('associating a design from the chat (WO-1210)', () => {
  test('the card names the design, the document and the section, and only the click associates it', async () => {
    const h = await setup(({ designId }) => [calls({ name: 'propose_design_link', args: { designId, sectionAnchor: 'alcance' } }), says('Listo.')]);

    const card = cardOf(await h.send('asociá el diseño'));

    expect(card).toMatchObject({ kind: 'confirm', action: 'link_design', title: 'Panel de atrasos', designId: h.designId, docId: h.docId, sectionAnchor: 'alcance' });
    expect((await h.linked()).documentId).toBeNull();
    const res = await h.answer(card.id, true);
    expect(res.status, res.body).toBe(200);
    expect(await h.linked()).toMatchObject({ documentId: h.documentRowId, sectionAnchor: 'alcance' });
    expect(await h.said()).toBe(`Confirmé: se asoció el diseño ${h.designId}.`);
    expect(await h.audit()).toEqual(['design.document_linked']);
  });

  test('«Elegir otra sección» associates nothing and says so', async () => {
    const h = await setup(({ designId }) => [calls({ name: 'propose_design_link', args: { designId } }), says('¿Cuál?')]);
    const card = cardOf(await h.send('asociá el diseño'));

    await h.answer(card.id, false, { otherSection: true });

    expect((await h.linked()).documentId).toBeNull();
    expect(await h.said()).toBe('Quiero elegir otra sección.');
  });

  test('taking it off says what stays recorded, and leaves the approval in place', async () => {
    const h = await setup(({ designId }) => [calls({ name: 'propose_design_unlink', args: { designId } }), says('Listo.')]);
    await h.link();
    await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`, [h.documentRowId]);
    await h.repos.designs.approveDocumentDesigns({ projectId: h.project.id, documentId: h.documentRowId, designSystem: null, pinnedBy: h.person.id });
    expect((await h.designs())[0]!.approval).toMatchObject({ revision: 1, approvedByName: expect.any(String), documentVersion: 1 });

    const card = cardOf(await h.send('sacalo del PRD'));
    expect(card).toMatchObject({ action: 'unlink_design', docId: h.docId, approved: { revision: 1, approvedAt: expect.any(String) } });
    await h.answer(card.id, true);

    expect((await h.linked()).documentId).toBeNull();
    expect((await h.designs())[0]).toMatchObject({ docId: null, approval: null });
    expect(await h.pins()).toEqual([1]);
    expect(await h.audit()).toEqual(['design.document_unlinked']);
  });

  test('another conversation’s design cannot be reached', async () => {
    const h = await setup(() => [calls({ name: 'propose_design_link', args: { designId: '00000000-0000-4000-8000-000000000000' } }), says('No.')]);

    const events = await h.send('asociá ese');

    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'unknown_design' } } }]);
    expect(cardOf(events)).toBeUndefined();
  });
});

describe('publishing from the chat with the designs listed (WO-1211)', () => {
  test('the card lists what will be fixed, and the click publishes and fixes exactly that', async () => {
    const h = await setup(() => [calls({ name: 'propose_publish' }), says('Listo.')]);
    await h.link();
    await h.repos.designs.create({ projectId: h.project.id, conversationId: h.conversationId, documentId: h.documentRowId, title: 'Exploración', kind: 'deck', createdBy: h.person.id });

    expect(await h.preview()).toEqual({
      designs: [{ designId: h.designId, title: 'Panel de atrasos', revision: 1, generating: false, screens: 1, sectionAnchor: 'alcance', designSystem: expect.any(String) }],
      skipped: ['Exploración'],
    });
    const card = cardOf(await h.send('publicalo'));
    expect(card).toMatchObject({ action: 'publish_document', docId: h.docId, designs: [{ designId: h.designId, revision: 1 }], skipped: ['Exploración'] });
    expect(await h.state()).toBe('draft');

    const res = await h.answer(card.id, true);

    expect(res.status, res.body).toBe(200);
    expect(await h.state()).toBe('published');
    expect(await h.pins()).toEqual([1]);
    expect(await h.said()).toMatch(new RegExp(`^Confirmé: se publicó ${h.docId} versión \\d+ con 1 diseño fijado\\.$`));
    expect(await h.audit()).toContain('document.published');
  });

  test('a design that changed since the card was shown is not fixed: nothing is published', async () => {
    const h = await setup(() => [calls({ name: 'propose_publish' })]);
    await h.link();
    const card = cardOf(await h.send('publicalo'));
    await h.write('index.html', screen('Cambiada'), 1);

    const res = await h.answer(card.id, true);

    expect(res.status).toBe(409);
    expect(await h.state()).toBe('draft');
    expect(await h.pins()).toEqual([]);
  });

  test('with a generation running it says which one is fixed, and waiting publishes nothing', async () => {
    const h = await setup(() => [calls({ name: 'propose_publish' }), says('Esperamos.')]);
    await h.link();
    await server.pg.ownerPool.query(`INSERT INTO agent_jobs (org_id, design_id, requested_by, status, request, started_at) VALUES ($1, $2, $3, 'running', '{}', now())`, [h.org.id, h.designId, h.person.id]);
    await h.write('b.css', 'b{}', null);

    const card = cardOf(await h.send('publicalo'));
    expect(card.designs).toMatchObject([{ revision: 1, generating: true }]);
    await h.answer(card.id, false);

    expect(await h.state()).toBe('draft');
    expect(await h.said()).toBe('Prefiero esperar a que termine la generación.');
  });

  test('without the permission to publish no card is left', async () => {
    const h = await setup(() => [calls({ name: 'propose_publish' }), says('No podés.')], { as: 'editor' });
    await h.link();

    const events = await h.send('publicalo');

    expect(toolResults(events)).toMatchObject([{ ok: false }]);
    expect(cardOf(events)).toBeUndefined();
  });

  test('with no design to fix there is no card: publishing stays in the editor', async () => {
    const h = await setup(() => [calls({ name: 'propose_publish' }), says('Desde el editor.')]);

    const events = await h.send('publicalo');

    expect(toolResults(events)).toMatchObject([{ ok: false, result: { error: { code: 'no_designs' } } }]);
  });
});

describe('comparing and approving from the chat (WO-1212)', () => {
  /** Published with revision 1 approved, then changed: one screen modified, one added. */
  async function changed(turns: Parameters<typeof setup>[0], options: Parameters<typeof setup>[1] = {}) {
    const h = await setup(turns, options);
    await h.link();
    await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`, [h.documentRowId]);
    await h.repos.designs.approveDocumentDesigns({ projectId: h.project.id, documentId: h.documentRowId, designSystem: null, pinnedBy: h.person.id });
    await h.write('index.html', screen('Cambiada'), 1);
    await h.write('filtros.html', screen('Filtros'), null);
    return h;
  }

  test('lays the approved revision beside the current one, saying which screens changed', async () => {
    const h = await changed(({ designId }) => [calls({ name: 'compare_with_approved', args: { designId } }), says('Las puse.')]);

    const events = await h.send('compará con lo aprobado');

    expect(events.find((event) => event.type === 'design_approval_compare')).toMatchObject({
      designId: h.designId,
      approved: 1,
      current: 3,
      screens: [{ path: 'filtros.html', change: 'added' }, { path: 'index.html', change: 'modified' }],
    });
  });

  test('shows the approved revision, to be looked at only', async () => {
    const h = await changed(({ designId }) => [calls({ name: 'show_approved_design', args: { designId } }), says('Ahí está.')]);

    const events = await h.send('mostrame lo aprobado');

    expect(events.find((event) => event.type === 'design_version')).toMatchObject({ designId: h.designId, path: 'index.html', revision: 1, compare: false, approved: true });
  });

  test('the card says what changes, and the click approves and says who did', async () => {
    const h = await changed(() => [calls({ name: 'propose_design_approval' }), says('Listo.')]);

    const card = cardOf(await h.send('aprobá la versión actual'));
    expect(card).toMatchObject({ action: 'approve_designs', docId: h.docId, designs: [{ designId: h.designId, revision: 3, replaces: 1, changes: { modified: 1, added: 1, removed: 0 } }] });
    const res = await h.answer(card.id, true);

    expect(res.status, res.body).toBe(200);
    expect(await h.pins()).toEqual([1, 3]);
    expect(await h.said()).toBe(`Confirmé: se aprobó la versión 3 sobre ${h.docId} versión 1.`);
    expect(await h.audit()).toContain('design.version_approved');
  });

  test('without the permission to publish it says so, with no button', async () => {
    const h = await changed(() => [calls({ name: 'propose_design_approval' })], { as: 'editor' });

    const card = cardOf(await h.send('aprobá la versión actual'));

    expect(card).toMatchObject({ action: 'approval_denied', approved: 1 });
    expect((await h.answer(card.id, true)).status).toBe(403);
    expect(await h.pins()).toEqual([1]);
  });

  test('a design that changed since the card was shown is not approved', async () => {
    const h = await changed(() => [calls({ name: 'propose_design_approval' })]);
    const card = cardOf(await h.send('aprobá'));
    await h.write('index.html', screen('Otra vez'), 2);

    expect((await h.answer(card.id, true)).status).toBe(409);
    expect(await h.pins()).toEqual([1]);
  });
});

/** While `run`, the design gets a new revision the moment the document is sent to review: after the card's check. */
async function revisedWhileSubmitting<T>(designId: string, run: () => Promise<T>): Promise<T> {
  await server.pg.ownerPool.query(`
    CREATE FUNCTION test_revise() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
      INSERT INTO design_revisions SELECT (jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid(), 'number', r.number + 1))).*
        FROM design_revisions r WHERE r.design_id = '${designId}' ORDER BY r.number DESC LIMIT 1;
      UPDATE design_projects SET revision = revision + 1 WHERE id = '${designId}';
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_revise AFTER UPDATE ON documents FOR EACH ROW WHEN (NEW.workflow_state = 'in_review') EXECUTE FUNCTION test_revise();`);
  try {
    return await run();
  } finally {
    await server.pg.ownerPool.query('DROP TRIGGER test_revise ON documents; DROP FUNCTION test_revise()');
  }
}

describe('a card never publishes or approves what the person did not see', () => {
  const publishing = () => setup(() => [calls({ name: 'propose_publish' }), says('Listo.')]);

  test('what was typed by hand before asking is what gets published', async () => {
    const h = await publishing();
    await h.link();
    await h.open();
    await h.type('Escrito a mano');
    expect(await liveBody(server.pg, h.org.id, h.documentRowId)).toContain('Escrito a mano');
    const card = await h.card('publicalo');

    const res = await h.answer(card.id, true);

    expect(res.status, res.body).toBe(200);
    expect(await h.publishedText()).toContain('Escrito a mano');
  });

  test('a version saved from outside the editor is what gets published, not the older working copy', async () => {
    const h = await publishing();
    await h.link();
    await h.open();
    const { documents } = h.repos.forProject(h.project.id);
    const current = (await documents.findByDocId(h.docId))!.latestVersion!;
    await documents.saveVersion(h.docId, { renderedMarkdown: `${current.renderedMarkdown}\nGuardado por el MCP\n`, contentHash: 'mcp', frontmatter: current.frontmatter as Record<string, unknown>, createdBy: h.person.id });
    const card = await h.card('publicalo');

    const res = await h.answer(card.id, true);

    expect(res.status, res.body).toBe(200);
    expect(await h.publishedText()).toContain('Guardado por el MCP');
  });

  test('a text typed after the card was shown stops the publication', async () => {
    const h = await publishing();
    await h.link();
    await h.open();
    const card = await h.card('publicalo');
    await h.type('Agregado después');

    const res = await h.answer(card.id, true);

    expect(res.status, res.body).toBe(409);
    expect(await h.state()).toBe('draft');
    expect(await h.pins()).toEqual([]);
  });

  test('a revision made while the publication is under way is not fixed: nothing is published', async () => {
    const h = await publishing();
    await h.link();
    const card = await h.card('publicalo');

    const res = await revisedWhileSubmitting(h.designId, () => h.answer(card.id, true));

    expect(res.status, res.body).toBe(409);
    expect(await h.state()).toBe('in_review');
    expect(await h.pins()).toEqual([]);
  });

  test('another design system since the card was shown stops the publication', async () => {
    const h = await publishing();
    await h.link();
    const card = await h.card('publicalo');
    await h.otherSystem();

    const res = await h.answer(card.id, true);

    expect(res.status, res.body).toBe(409);
    expect(await h.state()).toBe('draft');
    expect(await h.pins()).toEqual([]);
  });

  test('approving fixes exactly the revisions listed, all or none', async () => {
    const h = await setup(() => []);
    await h.link();
    await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`, [h.documentRowId]);
    const approve = (designs: { designId: string; revision: number }[]) =>
      h.repos.designs.approveDocumentDesigns({ projectId: h.project.id, documentId: h.documentRowId, designSystem: null, pinnedBy: h.person.id, expected: { designs, exact: false, designSystem: designSystemStamp(null) } });
    const listed = { designId: h.designId, revision: 1 };

    await expect(approve([listed, { designId: '00000000-0000-4000-8000-000000000000', revision: 1 }])).rejects.toBeInstanceOf(DesignsChangedError);
    await expect(approve([{ ...listed, revision: 2 }])).rejects.toBeInstanceOf(DesignsChangedError);
    expect(await h.pins()).toEqual([]);

    await approve([listed]);
    expect(await h.pins()).toEqual([1]);
  });

  test('a design moved since the card was shown is not taken off', async () => {
    const h = await setup(({ designId }) => [calls({ name: 'propose_design_unlink', args: { designId } }), says('Listo.')]);
    await h.link();
    const card = await h.card('sacalo');
    const { document } = await h.repos.forProject(h.project.id).documents.createDraft({ kind: 'PRD', title: 'Otro', createdBy: h.person.id, buildContent: (docId) => ({ sourcePath: `docs/prd/${docId}.md`, renderedMarkdown: '# Otro', contentHash: 'h' }) });
    await h.repos.designs.setDocument(h.designId, document.id, null);

    expect((await h.answer(card.id, true)).status).toBe(409);
    expect((await h.linked()).documentId).toBe(document.id);
  });

  test('the audit says what was sent to review and which revisions a publication approved', async () => {
    const h = await publishing();
    await h.link();
    const card = await h.card('publicalo');

    await h.answer(card.id, true);

    const { rows } = await server.pg.ownerPool.query(`SELECT action, metadata FROM audit_log WHERE action IN ('document.review_requested', 'document.published') ORDER BY created_at`);
    expect(rows).toMatchObject([
      { action: 'document.review_requested', metadata: { via: 'construir' } },
      { action: 'document.published', metadata: { via: 'construir', designs: [{ designId: h.designId, revision: 1 }] } },
    ]);
  });
});
