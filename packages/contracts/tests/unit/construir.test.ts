import { describe, expect, test } from 'vitest';
import {
  CONSTRUIR_MAX_QUESTIONS,
  construirCardAnswerSchema,
  construirCardSchema,
  construirConversationSchema,
  construirEventSchema,
  construirMessageSchema,
  construirPlanSchema,
  construirRequirementsSchema,
  sendConstruirMessageInputSchema,
  construirTitleSchema,
} from '../../src/index.js';

const question = (n: number) => ({
  id: `q${n}`,
  prompt: `¿Pregunta ${n}?`,
  options: [{ id: 'a', label: 'Sí', description: 'Se publica hoy' }],
  recommendedOptionId: 'a',
});
const freeText = { id: 'libre', prompt: '¿Qué te preocupa?', options: [] };
const questionsCard = (count: number) => ({
  id: 'card_1',
  kind: 'questions',
  questions: Array.from({ length: count }, (_, i) => question(i + 1)),
});

describe('construirCardSchema', () => {
  test('accepts between one and five questions', () => {
    expect(CONSTRUIR_MAX_QUESTIONS).toBe(5);
    expect(construirCardSchema.safeParse(questionsCard(1)).success).toBe(true);
    expect(construirCardSchema.safeParse(questionsCard(5)).success).toBe(true);
  });

  test('rejects zero or six questions', () => {
    expect(construirCardSchema.safeParse(questionsCard(0)).success).toBe(false);
    expect(construirCardSchema.safeParse(questionsCard(6)).success).toBe(false);
  });

  test('accepts a free-text question, with or without an options key', () => {
    const card = { ...questionsCard(1), questions: [freeText, { id: 'otra', prompt: '¿Algo más?' }] };
    expect(construirCardSchema.safeParse(card).success).toBe(true);
  });

  describe('the recommendation of a question (repaired from what a model actually sends)', () => {
    const parsed = (patch: object, base: object = question(1)) => {
      const card = construirCardSchema.parse({ ...questionsCard(1), questions: [{ ...base, ...patch }] });
      return card.kind === 'questions' ? card.questions[0]!.recommendedOptionId : 'not a questions card';
    };
    const unnamed = (first: object, second: object = {}) => ({ recommendedOptionId: undefined, options: [{ id: 'a', label: 'Sí', ...first }, { id: 'b', label: 'No', ...second }] });

    test('keeps the one it names', () => {
      expect(parsed({})).toBe('a');
    });

    test('takes it from the only option that says «Recomendado»', () => {
      expect(parsed(unnamed({}, { description: 'Recomendado: es lo más simple' }))).toBe('b');
      expect(parsed(unnamed({ description: '(Recomendada) sale antes' }))).toBe('a');
      expect(parsed(unnamed({}, { label: 'No (Recomendado)' }))).toBe('b');
      expect(parsed(unnamed({ label: 'Recommended — yes' }))).toBe('a');
      expect(parsed(unnamed({ description: 'Sale antes (recomendado).' }))).toBe('a');
    });

    test('never invents one: none marked, two marked, or a mention that is not a mark', () => {
      expect(parsed(unnamed({}))).toBeUndefined();
      expect(parsed(unnamed({ description: 'Recomendado: x' }, { description: 'Recomendado: y' }))).toBeUndefined();
      expect(parsed(unnamed({ description: 'No recomendado: tarda' }))).toBeUndefined();
      expect(parsed(unnamed({ description: 'Recomendado solo para equipos grandes' }))).toBeUndefined();
    });

    test('replaces a name that is no option id', () => {
      expect(parsed({ recommendedOptionId: 'z' })).toBeUndefined();
      expect(parsed({ recommendedOptionId: null })).toBeUndefined();
      expect(parsed({ ...unnamed({}, { description: 'Recomendado: x' }), recommendedOptionId: '' })).toBe('b');
      expect(parsed({ recommendedOptionId: 'Sí' })).toBe('a');
    });

    test('drops it from a free-text question', () => {
      expect(parsed({ recommendedOptionId: 'a' }, freeText)).toBeUndefined();
    });

    test('leaves what is not a question to be refused', () => {
      for (const bad of [null, 'x', { id: 'q', prompt: '¿?', options: 'a' }, { id: 'q', prompt: '¿?', options: [null] }]) {
        expect(construirCardSchema.safeParse({ ...questionsCard(1), questions: [bad] }).success).toBe(false);
      }
    });
  });

  test('never asks the same question twice', () => {
    const card = { ...questionsCard(1), questions: [question(1), { ...question(2), prompt: '  ¿PREGUNTA 1? ' }] };
    expect(construirCardSchema.safeParse(card).success).toBe(false);
  });

  test('rejects repeated ids', () => {
    const repeated = { ...questionsCard(1), questions: [question(1), question(1)] };
    const repeatedOption = {
      ...questionsCard(1),
      questions: [{ ...question(1), options: [{ id: 'a', label: 'x' }, { id: 'a', label: 'y' }] }],
    };
    expect(construirCardSchema.safeParse(repeated).success).toBe(false);
    expect(construirCardSchema.safeParse(repeatedOption).success).toBe(false);
  });

  test('accepts a confirmation card for a draft or a feedback', () => {
    const draft = { id: 'c', kind: 'confirm', action: 'create_draft', documentKind: 'BC', title: 'Caso' };
    const feedback = { id: 'c', kind: 'confirm', action: 'create_feedback', title: 'T', body: 'B' };
    expect(construirCardSchema.safeParse(draft).success).toBe(true);
    expect(construirCardSchema.safeParse(feedback).success).toBe(true);
    expect(construirCardSchema.safeParse({ ...draft, documentKind: 'WO' }).success).toBe(false);
  });
});

describe('construirCardAnswerSchema', () => {
  test('accepts chosen options, free text, or a confirmation', () => {
    const answers = { cardId: 'c', kind: 'questions', answers: [{ questionId: 'q1', optionIds: ['a'] }, { questionId: 'q2', text: 'otra cosa' }] };
    expect(construirCardAnswerSchema.safeParse(answers).success).toBe(true);
    expect(construirCardAnswerSchema.safeParse({ cardId: 'c', kind: 'confirm', confirmed: false }).success).toBe(true);
  });

  test('lets the person take the recommendation instead of answering', () => {
    const answer = (extra: object) => ({ cardId: 'c', kind: 'questions', answers: [{ questionId: 'q1', useRecommended: true, ...extra }] });
    expect(construirCardAnswerSchema.safeParse(answer({})).success).toBe(true);
    expect(construirCardAnswerSchema.safeParse(answer({ optionIds: ['a'] })).success).toBe(false);
    expect(construirCardAnswerSchema.safeParse(answer({ text: 'x' })).success).toBe(false);
  });

  test('rejects two answers to one question', () => {
    const answers = [{ questionId: 'q1', text: 'a' }, { questionId: 'q1', text: 'b' }];
    expect(construirCardAnswerSchema.safeParse({ cardId: 'c', kind: 'questions', answers }).success).toBe(false);
  });

  test('rejects an empty answer and unknown keys', () => {
    expect(construirCardAnswerSchema.safeParse({ cardId: 'c', kind: 'questions', answers: [{ questionId: 'q1' }] }).success).toBe(false);
    expect(construirCardAnswerSchema.safeParse({ cardId: 'c', kind: 'confirm', confirmed: true, title: 'x' }).success).toBe(false);
  });
});

describe('construir conversation and message', () => {
  test('a conversation may have no document yet', () => {
    const conversation = { id: 'c1', title: null, documentId: null, docId: null, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' };
    expect(construirConversationSchema.safeParse(conversation).success).toBe(true);
  });

  test('the only preselectable kinds are BC and PRD', () => {
    expect(sendConstruirMessageInputSchema.safeParse({ message: 'hola' }).success).toBe(true);
    expect(sendConstruirMessageInputSchema.safeParse({ message: 'hola', preferredKind: 'PRD' }).success).toBe(true);
    expect(sendConstruirMessageInputSchema.safeParse({ message: 'hola', preferredKind: 'WO' }).success).toBe(false);
    expect(sendConstruirMessageInputSchema.safeParse({ message: '' }).success).toBe(false);
  });

  test('a message carries its role and how its turn ended', () => {
    const message = { id: 'm1', role: 'assistant', content: 'hola', toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: 'awaiting_user', createdAt: '2026-12-28T00:00:00.000Z' };
    expect(construirMessageSchema.safeParse(message).success).toBe(true);
    expect(construirMessageSchema.safeParse({ ...message, role: 'system' }).success).toBe(false);
  });
});

describe('plan and requirements', () => {
  test('a plan has tasks with a known status', () => {
    expect(construirPlanSchema.safeParse({ tasks: [{ id: 't1', title: 'Preguntar', status: 'in_progress' }] }).success).toBe(true);
    expect(construirPlanSchema.safeParse({ tasks: [{ id: 't1', title: 'Preguntar', status: 'blocked' }] }).success).toBe(false);
  });

  test('requirements mirror the publication issues', () => {
    const requirements = { docId: 'PRD-001', publishable: false, issues: [{ severity: 'error', code: 'missing', message: 'falta', field: 'title' }] };
    expect(construirRequirementsSchema.safeParse(requirements).success).toBe(true);
  });
});

describe('construirEventSchema', () => {
  const events = [
    { type: 'message_start' },
    { type: 'token', text: 'a' },
    { type: 'tool_call', toolCall: { id: '1', name: 'n', argumentsJson: '{}' } },
    { type: 'tool_result', toolCall: { id: '1', name: 'n', argumentsJson: '{}' }, resultJson: '{}', ok: true },
    { type: 'usage', promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    { type: 'tool_result', toolCall: { id: '2', name: 'n', argumentsJson: '{}' }, resultJson: '{}', ok: true, skipped: true },
    { type: 'reasoning', chars: 10 },
    { type: 'heartbeat', elapsedMs: 10 },
    { type: 'error', code: 'x', message: 'y' },
    { type: 'done', finishReason: 'awaiting_user' },
    { type: 'plan', plan: { tasks: [{ id: 't', title: 'x', status: 'pending' }] } },
    { type: 'card', card: questionsCard(1) },
    { type: 'requirements', requirements: { docId: 'BC-001', publishable: true, issues: [] } },
    { type: 'document_edit', edit: { id: 'e1', docId: 'BC-001', summary: 's', before: 'a', after: 'b', undone: false } },
  ];

  test.each(events)('accepts $type', (event) => {
    expect(construirEventSchema.safeParse(event).success).toBe(true);
  });

  test('rejects an unknown event type', () => {
    expect(construirEventSchema.safeParse({ type: 'nope' }).success).toBe(false);
  });
});

const TARGET = { designId: '11111111-1111-4111-8111-111111111111', path: 'screens/alta.html', elementId: 'cn-abc_1' };

describe('the selected element of a message (SDD-161, WO-1142)', () => {
  test('travels with the message, and a message without one stays as it was', () => {
    expect(sendConstruirMessageInputSchema.parse({ message: 'más grande', target: TARGET })).toEqual({ message: 'más grande', target: TARGET });
    expect(sendConstruirMessageInputSchema.parse({ message: 'hola' })).toEqual({ message: 'hola' });
  });

  test.each([
    { ...TARGET, designId: 'x' },
    { ...TARGET, path: '../alta.html' },
    { ...TARGET, path: 'site.css' },
    { ...TARGET, elementId: 'a b' },
    { ...TARGET, elementId: '' },
    { ...TARGET, extra: 1 },
    { designId: TARGET.designId, path: TARGET.path },
    null,
  ])('refuses the message instead of dropping the target %j', (target) => {
    expect(sendConstruirMessageInputSchema.safeParse({ message: 'x', target }).success).toBe(false);
  });

  const element = { path: TARGET.path, elementId: TARGET.elementId, version: 2, summary: 'Color de acento', changes: ['set-style'] };
  const edit = { designId: TARGET.designId, revision: 3, screens: [TARGET.path], variables: [], literals: [], element };
  const progress = { type: 'design_progress', designId: TARGET.designId, screens: [TARGET.path], elementId: TARGET.elementId };

  test.each([{ ...progress, status: 'working' }, { ...progress, status: 'stopped' }, { ...progress, status: 'failed' }, { type: 'design_edit', edit }])('has the event $type $status', (event) => {
    expect(construirEventSchema.parse(event)).toEqual(event);
  });

  test.each([
    { ...progress, status: 'thinking' },
    { ...progress, status: 'working', elementId: '<b>' },
    { type: 'design_edit', edit: { ...edit, revision: 0 } },
    { type: 'design_edit', edit: { ...edit, element: { ...element, changes: ['run-script'] } } },
    { type: 'design_edit', edit: { ...edit, element: { ...element, extra: 1 } } },
  ])('refuses %j', (event) => {
    expect(construirEventSchema.safeParse(event).success).toBe(false);
  });
});

describe('titles follow core\'s rule: no newlines nor control characters', () => {
  test.each(['Cache\nLRU', 'Cache\r\nLRU', 'Cache\tLRU', 'Cache\u0000', 'Cache\u007f'])('refuses %j in a title and in a draft card', (title) => {
    expect(construirTitleSchema.safeParse(title).success).toBe(false);
    expect(construirCardSchema.safeParse({ id: 'c', kind: 'confirm', action: 'create_draft', documentKind: 'BC', title }).success).toBe(false);
  });

  test('accepts accents and punctuation', () => {
    expect(construirTitleSchema.safeParse('Menos tiempo de alta: «ya» (ñandú)').success).toBe(true);
  });

  test('still reads a conversation saved with a tab before the rule', () => {
    const at = '2026-01-01T00:00:00.000Z';
    expect(construirConversationSchema.safeParse({ id: 'c', title: 'a\tb', documentId: null, docId: null, createdAt: at, updatedAt: at }).success).toBe(true);
  });
});
