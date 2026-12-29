/** WO-1111 — the reviewer (H4) and the internal research (H5) as sub-turns of a Construir turn. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent, StreamChatInput } from '../../src/agent/llm-client.js';
import { calls, says, seedApprovedBusinessCase, sseEvents, useConstruirServer } from '../helpers/construir.js';

const REVIEWER = /You review a product document/;
const RESEARCHER = /You research one question/;
const write = (expectedText: string, replacement: string) => ({ name: 'edit_draft', args: { summary: 'Completa', edits: [{ expectedText, replacement }] } });
const firstWrite = write('## Problema', '## Problema\n\nNadie se entera.');
const usage = (totalTokens: number): LlmEvent => ({ type: 'usage', promptTokens: totalTokens - 1, completionTokens: 1, totalTokens });
const spending = (totalTokens: number, events: LlmEvent[]): LlmEvent[] => [usage(totalTokens), ...events];
const findings = spending(700, says(JSON.stringify({ findings: [{ rule: 'unsourced_claim', quote: 'Nadie se entera.', why: 'No nombra fuente.' }] })));

type Server = ReturnType<typeof useConstruirServer>;

async function charged(server: Server, orgId: string): Promise<number> {
  const { rows } = await server.pg.ownerPool.query(`SELECT total_tokens FROM llm_usage WHERE org_id = $1 AND bucket = 'chat'`, [orgId]);
  return Number(rows[0]?.total_tokens ?? 0);
}

const callsTo = (llm: { calls: StreamChatInput[] }, who: RegExp) => llm.calls.filter((call) => who.test(call.messages[0]!.content));
const messagesWith = (call: StreamChatInput, pattern: RegExp) => call.messages.filter((message) => pattern.test(message.content));

/** A conversation whose draft was proposed and confirmed; `script` covers everything after the proposal. */
async function withDraft(server: Server, script: FakeLlmScript, { evidence = false } = {}) {
  const llm = createFakeLlmClient([calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }), ...script]);
  const context = await server.setup(llm);
  if (evidence) await seedApprovedBusinessCase(server.pg, { orgId: context.org.id, projectId: context.project.id });
  const id = await context.createConversation();
  const card = (await context.send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };
  const confirm = async () => sseEvents((await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
  return { ...context, llm, id, confirm };
}

describe('construir document review, off by default (WO-1111)', () => {
  const server = useConstruirServer();

  test('a turn that writes makes no review call', async () => {
    const draft = await withDraft(server, [says('Creado.'), calls(firstWrite), says('Listo.')]);
    await draft.confirm();
    await draft.send(draft.id, 'completalo');

    expect(callsTo(draft.llm, REVIEWER)).toHaveLength(0);
    expect(draft.llm.calls).toHaveLength(4);
  });
});

describe('construir document review, switched on (WO-1111)', () => {
  const server = useConstruirServer({ documentReview: true });

  async function turnAfterDraft(...script: FakeLlmScript) {
    const draft = await withDraft(server, [says('Creado.'), ...script]);
    await draft.confirm();
    const before = await charged(server, draft.org.id);
    const events = await draft.send(draft.id, 'completalo');
    return { ...draft, events, spent: (await charged(server, draft.org.id)) - before };
  }

  test('reads the written document in a clean context and hands the findings to the model, unsaved', async () => {
    const { llm, detail, id } = await turnAfterDraft(calls(firstWrite), findings, says('Corrijo.'));

    const [review] = callsTo(llm, REVIEWER);
    expect(review!.tools).toEqual([]);
    expect(review!.messages).toHaveLength(2);
    expect(review!.messages[1]!.content).toContain('Nadie se entera.');
    const [note] = messagesWith(llm.calls.at(-1)!, /No nombra fuente/);
    expect(note!.content).toContain('<review_');
    expect(JSON.stringify((await detail(id)).messages)).not.toContain('No nombra fuente');
  });

  test('runs one round however many writes the turn makes', async () => {
    const { llm } = await turnAfterDraft(calls(firstWrite), findings, calls(write('Nadie se entera.', 'Nadie se entera a tiempo.')), says('Listo.'));
    expect(callsTo(llm, REVIEWER)).toHaveLength(1);
  });

  test('counts what the review spent against the quota', async () => {
    const { spent } = await turnAfterDraft(spending(100, calls(firstWrite)), findings, spending(200, says('Listo.')));
    expect(spent).toBe(1_000);
  });

  test('does not review when the write failed', async () => {
    const { llm } = await turnAfterDraft(calls(write('no está', 'y')), says('No pude.'));
    expect(callsTo(llm, REVIEWER)).toHaveLength(0);
  });

  test('does not review a turn that ends waiting for the person', async () => {
    const { llm } = await turnAfterDraft(calls(firstWrite, { name: 'ask_user', args: { questions: [{ id: 'q1', prompt: '¿Cuánto cuesta?' }] } }));
    expect(callsTo(llm, REVIEWER)).toHaveLength(0);
  });

  test('a review that falls over leaves the turn as it was, and is still charged', async () => {
    const broken = (): never => {
      throw new Error('provider down');
    };
    const { events, spent } = await turnAfterDraft(spending(100, calls(firstWrite)), broken, spending(200, says('Listo.')));

    expect(events.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' });
    expect(spent).toBeGreaterThan(300);
  });
});

describe('construir internal research (WO-1111)', () => {
  const server = useConstruirServer();
  const record = spending(900, calls({ name: 'record_evidence', args: { records: [{ claim: 'Los atrasos no se avisan', sourceId: 'FB-901', quote: 'Nadie se entera.', confidence: 'medium' }] } }));
  const EVIDENCE = /Los atrasos no se avisan/;

  test('is launched by the server when the draft is created, and its record reaches the model fenced', async () => {
    const draft = await withDraft(server, [record, spending(50, says('Creado.'))], { evidence: true });
    const before = await charged(server, draft.org.id);
    const events = await draft.confirm();

    const [research] = callsTo(draft.llm, RESEARCHER);
    expect(research!.messages[1]!.content).toContain('Alta rápida');
    expect(research!.tools.map((tool) => tool.name)).not.toContain('edit_draft');
    const [note] = messagesWith(draft.llm.calls.at(-1)!, EVIDENCE);
    expect(note!.content).toContain('<evidence_');
    expect(draft.llm.calls.at(-1)!.messages.at(-2)).toEqual(note);
    expect((await charged(server, draft.org.id)) - before).toBe(950);
    expect(events.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' });
    expect(JSON.stringify((await draft.detail(draft.id)).messages)).not.toMatch(EVIDENCE);
  });

  test('is kept for the following turns without researching again', async () => {
    const draft = await withDraft(server, [record, says('Creado.'), says('Sigo.')], { evidence: true });
    await draft.confirm();
    await draft.send(draft.id, 'completalo');

    expect(callsTo(draft.llm, RESEARCHER)).toHaveLength(1);
    expect(messagesWith(draft.llm.calls.at(-1)!, EVIDENCE)).toHaveLength(1);
  });

  test('is not launched when the project holds no feedback or artifacts', async () => {
    const draft = await withDraft(server, [says('Creado.')]);
    await draft.confirm();
    expect(callsTo(draft.llm, RESEARCHER)).toHaveLength(0);
  });

  test('that falls over does not stop the turn', async () => {
    const broken = (): never => {
      throw new Error('provider down');
    };
    const draft = await withDraft(server, [broken, says('Creado.')], { evidence: true });
    const before = await charged(server, draft.org.id);
    const events = await draft.confirm();

    expect(events.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' });
    expect((await charged(server, draft.org.id)) - before).toBeGreaterThan(0);
  });
});
