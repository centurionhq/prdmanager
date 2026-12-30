/**
 * An answer is checked against the card the server persisted, never against what the client says it showed
 * (ADR-012 D5). It becomes two things: the person's message, made only of what they chose or typed, and the
 * reading of those choices with the model's own prompts and labels, which travels fenced as data.
 */
import type { ConstruirCard, ConstruirCardAnswer, ConstruirQuestion } from '@prdm/contracts';
import { escapeFenceChars } from '@prdm/mcp/fence';
import { ValidationError } from '../../errors.js';

type QuestionsCard = Extract<ConstruirCard, { kind: 'questions' }>;
type QuestionsAnswer = Extract<ConstruirCardAnswer, { kind: 'questions' }>;
type Answer = QuestionsAnswer['answers'][number];

/** The chosen options by their position in the card: the option ids are the model's own words too. */
function chosenOptions(question: ConstruirQuestion, answer: Answer): number[] {
  if (answer.useRecommended && !question.recommendedOptionId) throw new ValidationError(`${question.id} has no recommended option`);
  const optionIds = answer.useRecommended ? [question.recommendedOptionId!] : (answer.optionIds ?? []);
  if (optionIds.length > 1 && !question.multiple) throw new ValidationError(`${question.id} takes one option`);
  return optionIds.map((id) => {
    const index = question.options.findIndex((candidate) => candidate.id === id);
    if (index < 0) throw new ValidationError(`${question.id} has no option ${id}`);
    return index;
  });
}

export interface DescribedAnswers {
  userMessage: string;
  answers: { prompt: string; chosen: string[]; text?: string; open?: true }[];
}

/** No question but the card's. One left unanswered stays open, as the card says it will. */
export function describeAnswers(card: QuestionsCard, answer: QuestionsAnswer): DescribedAnswers {
  const byQuestion = new Map(answer.answers.map((entry) => [entry.questionId, entry]));
  if (answer.answers.some((entry) => !card.questions.some((question) => question.id === entry.questionId))) throw new ValidationError('the card has no such question');
  const described = card.questions.map((question, position) => {
    const entry = byQuestion.get(question.id);
    if (!entry) return { line: `- Pregunta ${position + 1}: sin respuesta, queda abierta`, answer: { prompt: question.prompt, chosen: [], open: true as const } };
    const chosen = chosenOptions(question, entry);
    const options = chosen.map((index) => `opción ${index + 1}${entry.useRecommended ? ' (la recomendada)' : ''}`);
    return {
      line: `- Pregunta ${position + 1}: ${[...options, ...(entry.text ? [escapeFenceChars(entry.text)] : [])].join(', ')}`,
      answer: { prompt: question.prompt, chosen: chosen.map((index) => question.options[index]!.label), ...(entry.text ? { text: entry.text } : {}) },
    };
  });
  return { userMessage: ['Mis respuestas:', ...described.map(({ line }) => line)].join('\n'), answers: described.map(({ answer }) => answer) };
}
