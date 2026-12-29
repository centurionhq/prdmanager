/**
 * WO-902/WO-903 — the card comes back only when nothing was created: once the draft or the feedback exists, a
 * failure in what follows must not invite a second click that would create it again.
 */
import { createTenantDb } from '@prdm/db';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, sseEvents, useConstruirServer } from '../helpers/construir.js';
import { injectDbFault, type DbFault } from '../helpers/db-fault.js';

const faulty = vi.hoisted(() => ({ requirements: false }));
vi.mock('../../src/agent/construir/requirements.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/agent/construir/requirements.js')>();
  return { ...original, checkRequirements: (...args: Parameters<typeof original.checkRequirements>) => (faulty.requirements ? Promise.reject(new Error('no requirements')) : original.checkRequirements(...args)) };
});

const DRAFT = calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } });
const FEEDBACK = calls({ name: 'propose_feedback', args: { title: 'El alta tarda', body: 'El alta tarda demasiado.' } });

describe('construir card effects (WO-902/WO-903)', () => {
  const server = useConstruirServer();
  const removals: (() => Promise<void>)[] = [];

  afterEach(async () => {
    faulty.requirements = false;
    for (const remove of removals.splice(0)) await remove();
  });

  const inject = async (fault: DbFault) => void removals.push(await injectDbFault(server.pg.ownerPool, fault));

  async function withCard(proposal: typeof DRAFT) {
    const context = await server.setup(createFakeLlmClient([proposal, says('Hecho.')]));
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero algo')).find((event) => event.type === 'card')!.card as { id: string };
    const confirm = () => context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });
    const count = async (kind: string) => (await server.pg.ownerPool.query(`SELECT count(*)::int AS total FROM documents WHERE kind = $1`, [kind])).rows[0].total as number;
    return { ...context, id, card, confirm, count };
  }

  test('a draft that could not be created gives the card back', async () => {
    const { confirm, detail, id, card, count } = await withCard(DRAFT);
    await inject({ on: 'BEFORE INSERT ON documents' });

    expect((await confirm()).statusCode).toBe(500);
    expect((await detail(id)).card).toEqual(card);
    expect(await count('BC')).toBe(0);
  });

  test('a failed audit after creating the draft does not undo the turn', async () => {
    const { confirm, detail, id, count } = await withCard(DRAFT);
    await inject({ on: 'BEFORE INSERT ON audit_log', when: "NEW.action = 'document.created'" });

    expect((await confirm()).statusCode).toBe(200);
    expect((await detail(id)).card).toBeNull();
    expect((await detail(id)).conversation.documentId).not.toBeNull();
    expect(await count('BC')).toBe(1);
  });

  test('requirements that cannot be checked are left out, nothing more', async () => {
    const { confirm } = await withCard(DRAFT);
    faulty.requirements = true;

    const res = await confirm();

    expect(res.statusCode).toBe(200);
    expect(sseEvents(res.payload).map((event) => event.type)).not.toContain('requirements');
  });

  test('a draft that cannot be attached is an error, and the card is not offered again', async () => {
    const { confirm, detail, id, count } = await withCard(DRAFT);
    await inject({ on: 'BEFORE UPDATE ON agent_conversations', when: 'NEW.document_id IS NOT NULL', body: 'RETURN NULL;' });

    const res = await confirm();

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toMatch(/BC-\d+ was created/);
    expect((await detail(id)).card).toBeNull();
    expect((await confirm()).statusCode).toBe(409);
    expect(await count('BC')).toBe(1);
  });

  test('a failed audit after registering the feedback does not offer it again', async () => {
    const { confirm, detail, id, count } = await withCard(FEEDBACK);
    await inject({ on: 'BEFORE INSERT ON audit_log', when: "NEW.action = 'feedback.submitted'" });

    expect((await confirm()).statusCode).toBe(200);
    expect((await detail(id)).card).toBeNull();
    expect(await count('FB')).toBe(1);
  });

  test.each([
    ['draft', DRAFT, 'Alta rápida', /^Confirmé: se creó el borrador BC-\d+ \(BC\)\.$/],
    ['feedback', FEEDBACK, 'El alta tarda', /^Confirmé: quedó registrado FB-\d+\.$/],
  ])('the title the model wrote for a %s is not part of the person’s confirmation', async (_kind, proposal, title, message) => {
    const { confirm, detail, id } = await withCard(proposal);

    await confirm();

    const stored = (await detail(id)).messages.filter((entry: { role: string }) => entry.role === 'user').at(-1);
    expect(stored.content).toMatch(message);
    expect(stored.content).not.toContain(title);
  });

  test('designs made in the conversation before the draft get its document (WO-1199)', async () => {
    const context = await withCard(DRAFT);
    const { designs } = createTenantDb(server.pg.appPool).forOrg(context.org.id);
    const make = (title: string, extra: { conversationId?: string; documentId?: string }) =>
      designs.create({ projectId: context.project.id, title, kind: 'web_prototype', createdBy: context.editor.id, ...extra });
    const loose = await make('Antes del borrador', { conversationId: context.id });
    const elsewhere = await make('De ninguna conversación', {});

    expect((await context.confirm()).statusCode).toBe(200);

    const documentId = (await context.detail(context.id)).conversation.documentId;
    const after = await server.pg.ownerPool.query<{ id: string; document_id: string | null }>('SELECT id, document_id FROM design_projects');
    const documentOf = new Map(after.rows.map((row) => [row.id, row.document_id]));
    expect(documentOf.get(loose.id)).not.toBeNull();
    expect((await server.pg.ownerPool.query('SELECT doc_id FROM documents WHERE id = $1', [documentOf.get(loose.id)])).rows[0]!.doc_id).toMatch(/^BC-/);
    expect(documentOf.get(elsewhere.id)).toBeNull();
  });
});

