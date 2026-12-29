/** WO-1014 — the agent edits a design system: only drafts are written, on the version read; an approved one stays. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { calls, says, toolResults, useConstruirServer, type SseEvent } from '../helpers/construir.js';

const edit = (systemId: string, changes: object): LlmEvent[] => calls({ name: 'edit_design_system', args: { systemId, changes } });
const cardOf = (events: readonly SseEvent[]) => events.find((event) => event.type === 'card')?.card as { id: string; change: Record<string, unknown> } | undefined;
const accent = { color: { light: { '--accent': '#7A5A00' } } };

describe('editing a design system from the conversation (WO-1014)', () => {
  const server = useConstruirServer();

  async function start() {
    const script: LlmEvent[][] = [];
    const llm = createFakeLlmClient(script);
    const context = await server.setup(llm);
    const url = `${context.projectUrl()}/design-systems`;
    const admin = await context.user({ project: 'admin' });
    const system = (await context.post(url, { name: 'Portal', from: 'clean' })).json().id as string;
    const read = async (id = system) => (await context.get(`${url}/${id}`)).json();
    const conversation = await context.createConversation();
    async function propose(systemId: string, changes: object) {
      script.push(edit(systemId, changes), says('Listo.'));
      return context.send(conversation, 'cambiá el acento');
    }
    const confirm = async (card: { id: string }) => {
      const res = await context.post(`${context.base()}/${conversation}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });
      return { res, events: res.payload.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)) as SseEvent) };
    };
    return { ...context, llm, url, admin, system, read, propose, confirm, conversation };
  }

  test('a draft is written only after the click, as a new version that can be undone', async () => {
    const { propose, confirm, read, post, url, system } = await start();
    const before = (await read()).document.tokens.color.light['--accent'];

    const card = cardOf(await propose(system, accent))!;
    expect(card.change).toEqual({ operation: 'edit', systemId: system, version: 1, changes: accent });
    expect((await read()).version).toBe(1);

    await confirm(card);

    expect(await read()).toMatchObject({ version: 2, document: { tokens: { color: { light: { '--accent': '#7A5A00' } } } } });
    expect((await post(`${url}/${system}/undo`, { expectedVersion: 2 })).json().document.tokens.color.light['--accent']).toBe(before);
  });

  test('what a person saved in between is kept', async () => {
    const { propose, confirm, read, system } = await start();
    const card = cardOf(await propose(system, accent))!;
    await server.pg.ownerPool.query(
      `WITH next AS (INSERT INTO design_system_versions (system_id, version, org_id, project_id, document, created_by)
         SELECT system_id, 2, org_id, project_id, jsonb_set(document, '{voice}', '"a mano"'), created_by FROM design_system_versions WHERE system_id = $1 AND version = 1)
       UPDATE design_systems SET version = 2 WHERE id = $1`,
      [system],
    );

    const { events } = await confirm(card);

    expect(events.find((event) => event.type === 'design_system')).toMatchObject({ view: { view: 'history', id: system, newer: 2 } });
    expect(await read()).toMatchObject({ version: 2, document: { voice: 'a mano' } });
  });

  test('an approved system stays as it is: a draft copy takes the change', async () => {
    const { propose, confirm, read, post, url, system, admin, get } = await start();
    await post(`${url}/${system}/approve`, { version: 1 }, admin.cookie);
    const before = await read();

    const card = cardOf(await propose(system, accent))!;
    expect(card.change).toEqual({ operation: 'duplicate', systemId: system, changes: accent });
    await confirm(card);

    expect(await read()).toEqual(before);
    const copy = (await get(url)).json().systems.find((entry: { name: string }) => entry.name === 'Portal (copia)');
    expect(copy).toMatchObject({ status: 'draft' });
    expect((await read(copy.id)).document.tokens.color.light['--accent']).toBe('#7A5A00');
  });

  test('a shipped system is duplicated too', async () => {
    const { propose } = await start();

    expect(cardOf(await propose('clean', accent))!.change).toMatchObject({ operation: 'duplicate', systemId: 'clean' });
  });

  test('a value the grammar refuses opens no card', async () => {
    const { propose, system, read } = await start();

    const events = await propose(system, { color: { light: { '--accent': 'url(x)' } } });

    expect(toolResults(events)[0]!.ok).toBe(false);
    expect(cardOf(events)).toBeUndefined();
    expect((await read()).version).toBe(1);
  });
});
