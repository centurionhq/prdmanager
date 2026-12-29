/** WO-1193 (SDD-167) — MRD, FR, SDD, ADR and ART proposed in the chat: their links are checked when the
 * model proposes and again when the person confirms. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { calls, says, seedApprovedBusinessCase, seedApprovedPrd, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

const propose = (args: Record<string, unknown>) => calls({ name: 'propose_draft', args });

describe('construir proposes every document kind (WO-1193)', () => {
  const server = useConstruirServer();

  async function start(script: LlmEvent[][]) {
    const context = await server.setup(createFakeLlmClient(script));
    const scope = { orgId: context.org.id, projectId: context.project.id };
    await seedApprovedBusinessCase(server.pg, scope);
    await seedApprovedPrd(server.pg, scope);
    const id = await context.createConversation();
    const events = await context.send(id, 'quiero');
    const card = events.find((event) => event.type === 'card')?.card as { id: string } | undefined;
    const confirm = () => context.post(`${context.base()}/${id}/card`, { cardId: card!.id, kind: 'confirm', confirmed: true });
    const markdown = async () => {
      const { docId } = (await context.detail(id)).conversation as { docId: string };
      return (await context.get(`${context.projectUrl()}/documents/${docId}`)).json().document.latestVersion.renderedMarkdown as string;
    };
    const documents = async () => ((await context.get(`${context.projectUrl()}/documents`)).json().documents as { kind: string; title: string }[]).filter((doc) => doc.title === 'Nuevo');
    return { ...context, id, events, card, confirm, markdown, documents };
  }

  test.each<[string, Record<string, unknown>, string[]]>([
    ['MRD', {}, ['type: "MRD"']],
    ['MRD', { justifiedBy: ['FB-901'] }, ['justified_by: ["FB-901"]']],
    ['FR', { initiativeId: 'BC-901', prdId: 'PRD-901' }, ['justified_by: ["BC-901","PRD-901"]']],
    ['FR', { initiativeId: 'BC-901', passageException: 'Es un solo cambio de texto.' }, ['justified_by: ["BC-901"]', '## Excepción de pasaje\n\nEs un solo cambio de texto.']],
    ['SDD', { architects: ['PRD-901'], impactsPaths: ['packages/app/src/**'] }, ['architects: ["PRD-901"]', 'impacts_paths: ["packages/app/src/**"]']],
    ['ADR', { architects: ['PRD-901'], impactsPaths: ['packages/db/**'] }, ['architects: ["PRD-901"]', 'impacts_paths: ["packages/db/**"]']],
    ['ART', {}, ['type: "ART"']],
    ['ART', { providesContextFor: ['PRD-901'] }, ['provides_context_for: ["PRD-901"]']],
  ])('%s %j is proposed with a card and born on the click with its links', async (documentKind, links, expected) => {
    const { card, confirm, markdown, documents } = await start([propose({ documentKind, title: 'Nuevo', ...links }), says('Creado.')]);
    expect(card).toMatchObject({ action: 'create_draft', documentKind, ...links });
    expect(await documents()).toEqual([]);

    expect((await confirm()).statusCode).toBe(200);

    expect(await documents()).toEqual([expect.objectContaining({ kind: documentKind })]);
    const written = await markdown();
    for (const text of expected) expect(written).toContain(text);
  });

  test.each<[string, Record<string, unknown>, string]>([
    ['FR', {}, 'initiative_not_approved'],
    ['FR', { initiativeId: 'BC-901' }, 'prd_required'],
    ['FR', { initiativeId: 'BC-901', prdId: 'PRD-999' }, 'prd_not_approved'],
    ['FR', { initiativeId: 'PRD-901', prdId: 'PRD-901' }, 'initiative_not_approved'],
    ['FR', { initiativeId: 'BC-901', prdId: 'PRD-901', passageException: 'x' }, 'unexpected_field'],
    ['SDD', { impactsPaths: ['a'] }, 'architects_required'],
    ['SDD', { architects: ['BC-901'], impactsPaths: ['a'] }, 'feature_not_approved'],
    ['ADR', { architects: ['PRD-901'] }, 'impacts_paths_required'],
    ['MRD', { justifiedBy: ['BC-901'] }, 'evidence_not_found'],
    ['ART', { providesContextFor: ['FR-999'] }, 'feature_not_approved'],
    ['BC', { architects: ['PRD-901'] }, 'unexpected_field'],
    ['PRD', { initiativeId: 'BC-901', prdId: 'PRD-901' }, 'unexpected_field'],
    ['SDD', { architects: ['PRD-901'], impactsPaths: ['a'], initiativeId: 'BC-901' }, 'unexpected_field'],
  ])('%s %j is refused (%s) and leaves no card', async (documentKind, links, code) => {
    const { events, documents } = await start([propose({ documentKind, title: 'Nuevo', ...links }), says('No.')]);

    expect(toolResults(events)[0]!.result.error.code).toBe(code);
    expect(events.some((event) => event.type === 'card')).toBe(false);
    expect(await documents()).toEqual([]);
  });

  test.each(['SDD', 'ADR'])('the %s born in the chat takes its tasks and can then be checked (WO-1194)', async (documentKind) => {
    const write = calls({ name: 'edit_draft', args: { summary: 'Tareas', edits: [{ expectedText: '## Tareas', replacement: '## Tareas\n\n- [ ] Avisar el atraso' }] } });
    const { confirm, markdown, send, id } = await start([propose({ documentKind, title: 'Nuevo', architects: ['PRD-901'], impactsPaths: ['packages/app/**'] }), calls({ name: 'record_evidence', args: { records: [] } }), says('Creado.'), write, calls({ name: 'check_requirements' }), says('Listo.')]);
    await confirm();
    expect(await markdown()).toContain('## Tareas');

    const results = toolResults(await send(id, 'escribí las tareas'));

    expect(results.map((entry) => entry.ok)).toEqual([true, true]);
    expect(results[1]!.result).toMatchObject({ publishable: true });
  });

  test('the links are checked again on the click: a PRD that is no longer approved blocks it', async () => {
    const { confirm, documents } = await start([propose({ documentKind: 'SDD', title: 'Nuevo', architects: ['PRD-901'], impactsPaths: ['a'] }), says('ok')]);
    await server.pg.ownerPool.query(`UPDATE "documents" SET published_raw = replace(published_raw, 'status: approved', 'status: draft') WHERE doc_id = 'PRD-901'`);

    expect((await confirm()).statusCode).toBe(409);
    expect(await documents()).toEqual([]);
  });

  test('a person who lost the editor role cannot confirm', async () => {
    const { confirm, documents, editor } = await start([propose({ documentKind: 'MRD', title: 'Nuevo' }), says('ok')]);
    await server.pg.ownerPool.query(`UPDATE "project_members" SET role = 'viewer' WHERE user_id = $1`, [editor.id]);

    expect((await confirm()).statusCode).toBe(403);
    await server.pg.ownerPool.query(`UPDATE "project_members" SET role = 'editor' WHERE user_id = $1`, [editor.id]);
    expect(await documents()).toEqual([]);
  });
});
