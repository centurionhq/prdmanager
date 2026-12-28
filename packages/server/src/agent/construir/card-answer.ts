/**
 * An answer is checked against the card the server persisted, never against what the client says it showed
 * (ADR-012 D5), and turned into the message the model reads.
 */
import type { ConstruirCard, ConstruirCardAnswer, ConstruirQuestion } from '@prdm/contracts';
import { ValidationError } from '../../errors.js';
import { escapeFenceChars } from '@prdm/mcp/lib';

type QuestionsCard = Extract<ConstruirCard, { kind: 'questions' }>;
type QuestionsAnswer = Extract<ConstruirCardAnswer, { kind: 'questions' }>;
type Answer = QuestionsAnswer['answers'][number];

/** The labels are the model's own words: they must not be able to close or open a data fence. */
function labelOf(question: ConstruirQuestion, optionId: string): string {
  const option = question.options.find((candidate) => candidate.id === optionId);
  if (!option) throw new ValidationError(`${question.id} has no option ${optionId}`);
  return option.label;
}

function answerText(question: ConstruirQuestion, answer: Answer): string {
  if (answer.useRecommended) {
    if (!question.recommendedOptionId) throw new ValidationError(`${question.id} has no recommended option`);
    return labelOf(question, question.recommendedOptionId);
  }
  const optionIds = answer.optionIds ?? [];
  if (optionIds.length > 1 && !question.multiple) throw new ValidationError(`${question.id} takes one option`);
  return [...optionIds.map((id) => labelOf(question, id)), ...(answer.text ? [answer.text] : [])].join(', ');
}

/** Every question of the card, and no other, answered. */
export function describeAnswers(card: QuestionsCard, answer: QuestionsAnswer): string {
  const byQuestion = new Map(answer.answers.map((entry) => [entry.questionId, entry]));
  if (answer.answers.some((entry) => !card.questions.some((question) => question.id === entry.questionId))) throw new ValidationError('the card has no such question');
  return card.questions
    .map((question) => {
      const entry = byQuestion.get(question.id);
      if (!entry) throw new ValidationError(`${question.id} has no answer`);
      return escapeFenceChars(`- ${question.prompt} ${answerText(question, entry)}`);
    })
    .join('\n');
}
