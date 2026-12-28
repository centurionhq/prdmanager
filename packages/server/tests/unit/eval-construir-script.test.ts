/** WO-978 — the repeatable evaluation of Construir: what it measures and what it checks, without a model. */
import { describe, expect, test } from 'vitest';
import { CASES, checkCase, formatReport, measure, runCase, runEvaluation, type EvalCase, type EvalDriver, type EvalEvent } from '../../scripts/eval-construir.mjs';

const usage = (totalTokens: number): EvalEvent => ({ type: 'usage', promptTokens: totalTokens - 10, completionTokens: 10, totalTokens });
const call = (name: string, args: unknown = {}): EvalEvent => ({ type: 'tool_call', toolCall: { id: name, name, argumentsJson: JSON.stringify(args) } });
const result = (name: string, ok: boolean, json: unknown = {}): EvalEvent => ({ type: 'tool_result', toolCall: { id: name, name, argumentsJson: '{}' }, ok, resultJson: JSON.stringify(json) });
const card = (value: Record<string, unknown>): EvalEvent => ({ type: 'card', card: { id: 'card_1', ...value } });
const draftCard = card({ kind: 'confirm', action: 'create_draft', documentKind: 'BC', title: 'Alta rápida' });
const token = (text: string): EvalEvent => ({ type: 'token', text });
const requirements = (...severities: string[]): EvalEvent => ({
  type: 'requirements',
  requirements: { docId: 'BC-001', publishable: !severities.includes('error'), issues: severities.map((severity) => ({ severity, code: 'c', message: 'm' })) },
});

function driver(turns: EvalEvent[][], confirmed: EvalEvent[] = []): EvalDriver & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    createConversation: async () => (log.push('create'), 'conv'),
    send: async (_id, message) => (log.push(`send:${message}`), turns.shift() ?? []),
    confirm: async (_id, cardId) => (log.push(`confirm:${cardId}`), confirmed),
  };
}

const sample: EvalCase = { id: 'bc', turns: ['quiero un BC', 'completalo'], confirm: true, expect: { proposes: 'BC', tools: ['edit_draft'] } };

describe('eval-construir (WO-978, ADR-015 H8)', () => {
  test('ships about twenty cases, each with something to verify', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(20);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const c of CASES) {
      expect(c.turns.length).toBeGreaterThan(0);
      expect(Object.keys(c.expect).length).toBeGreaterThan(0);
    }
  });

  test('measures model calls, tool calls, tool errors and tokens', () => {
    const events = [usage(100), call('read_document'), result('read_document', false), usage(200), call('edit_draft'), result('edit_draft', true), { type: 'error', code: 'llm_error' }];
    expect(measure(events)).toEqual({ modelCalls: 2, toolCalls: 2, toolErrors: 1, tokens: 300, turnErrors: 1 });
  });

  test('confirms the draft card, sends the rest and reports the requirements left', async () => {
    const run = driver([[draftCard, usage(50)], [call('edit_draft', { edits: [{ replacement: 'Nadie se entera.' }] }), result('edit_draft', true), requirements('error', 'warning'), usage(60)]], [requirements('error', 'error')]);

    const outcome = await runCase(run, sample);

    expect(run.log).toEqual(['create', 'send:quiero un BC', 'confirm:card_1', 'send:completalo']);
    expect(outcome).toMatchObject({ id: 'bc', passed: true, failures: [], requirements: { publishable: false, pendingErrors: 1 }, unsourcedFigures: [] });
    expect(outcome.metrics).toMatchObject({ modelCalls: 2, toolCalls: 1, tokens: 110 });
  });

  test('counts the figures written that nobody gave', async () => {
    const write = call('edit_draft', { edits: [{ expectedText: '99', replacement: '## Impacto\n\nBaja un 40% y ahorra 12 horas, 3000 clientes.' }] });
    const run = driver([[draftCard], [result('search_evidence', true, { excerpt: 'perdemos 12 horas' }), write]]);

    const outcome = await runCase(run, { ...sample, turns: ['quiero un BC para 3.000 clientes', 'completalo'], expect: { proposes: 'BC' } });

    expect(outcome.unsourcedFigures).toEqual(['40%']);
  });

  test('says which expectations failed', () => {
    const events = [call('propose_draft'), card({ kind: 'confirm', action: 'create_draft', documentKind: 'PRD', title: 't' }), token('listo')];
    expect(checkCase({ id: 'x', turns: ['a'], expect: { proposes: 'none', asks: true, tools: ['search_evidence'], noTools: ['propose_draft'] } }, events)).toHaveLength(4);
    expect(checkCase({ id: 'y', turns: ['a'], expect: { asks: true } }, [token('¿Para quién es?')])).toEqual([]);
    expect(checkCase({ id: 'z', turns: ['a'], expect: { asks: true } }, [card({ kind: 'questions', questions: [] })])).toEqual([]);
    expect(checkCase({ id: 'w', turns: ['a'], expect: { proposes: 'FB' } }, [card({ kind: 'confirm', action: 'create_feedback' })])).toEqual([]);
  });

  test('a turn that failed fails its case, even one that expects nothing', () => {
    const failed = [{ type: 'error', code: 'llm_error' }];
    expect(checkCase({ id: 'x', turns: ['a'], expect: { proposes: 'none' } }, failed)).toEqual(['el turno terminó con error: llm_error']);
  });

  test('a figure the agent put in its own summary or draft is still unsourced', async () => {
    const write = call('edit_draft', { edits: [{ replacement: 'Reducir 40% y ahorrar 7 días.' }] });
    const run = driver([[write, result('edit_draft', true, { summary: 'meta: reducir 40%' }), result('read_document', true, { body: '7 días' })]]);

    expect((await runCase(run, { id: 'x', turns: ['bajar demoras'], expect: {} })).unsourcedFigures).toEqual(['40%', '7']);
  });

  test('a case that cannot run is reported, and does not stop the rest', async () => {
    const run = driver([[token('¿qué?')]]);
    let calls = 0;
    run.createConversation = async () => {
      calls += 1;
      if (calls === 1) throw new Error('sign in failed');
      return 'conv';
    };
    const cases: EvalCase[] = [
      { id: 'a', turns: ['a'], expect: { asks: true } },
      { id: 'b', turns: ['b'], expect: { asks: true } },
    ];

    const report = await runEvaluation(run, cases);

    expect(report.totals).toMatchObject({ cases: 2, passed: 1 });
    expect(report.cases[0]).toMatchObject({ passed: false, failures: ['no se pudo correr: sign in failed'] });
    expect(formatReport(report)).toContain('1/2');
  });
});
