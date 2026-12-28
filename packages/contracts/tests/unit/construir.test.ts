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
} from '../../src/index.js';

const question = (n: number) => ({
  id: `q${n}`,
  prompt: `¿Pregunta ${n}?`,
  options: [{ id: 'a', label: 'Sí' }],
});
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

  test('rejects a question without options and repeated ids', () => {
    const noOptions = { ...questionsCard(1), questions: [{ ...question(1), options: [] }] };
    const repeated = { ...questionsCard(1), questions: [question(1), question(1)] };
    const repeatedOption = {
      ...questionsCard(1),
      questions: [{ ...question(1), options: [{ id: 'a', label: 'x' }, { id: 'a', label: 'y' }] }],
    };
    expect(construirCardSchema.safeParse(noOptions).success).toBe(false);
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

  test('rejects an empty answer and unknown keys', () => {
    expect(construirCardAnswerSchema.safeParse({ cardId: 'c', kind: 'questions', answers: [{ questionId: 'q1' }] }).success).toBe(false);
    expect(construirCardAnswerSchema.safeParse({ cardId: 'c', kind: 'confirm', confirmed: true, title: 'x' }).success).toBe(false);
  });
});

describe('construir conversation and message', () => {
  test('a conversation may have no document yet', () => {
    const conversation = { id: 'c1', title: null, documentId: null, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' };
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
