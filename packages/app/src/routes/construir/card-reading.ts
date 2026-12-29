/**
 * What the person reads for an answered card. The message the model gets names options only by position and
 * confirmations only by id, on purpose (the card's words are the model's own, so they never travel as the
 * person's); the screen puts those words back, from the card being answered or from the tool call that opened it.
 */
import { construirCardSchema, type ConstruirCard, type ConstruirCardAnswer, type ConstruirMessage } from '@prdm/contracts';
import { CONSTRUIR_KINDS } from '../../lib/construir-kinds.js';

type QuestionsCard = Extract<ConstruirCard, { kind: 'questions' }>;
type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm' }>;

const RECOMMENDED = ' (la recomendada)';

interface Reading {
  readonly prompt: string;
  readonly parts: readonly string[];
}

function formatReadings(readings: readonly Reading[]): string {
  return readings.map(({ prompt, parts }) => `${prompt}\n${parts.join(', ')}`).join('\n\n');
}

function declined(title: string): string {
  return `No, no lo crees: «${title}».`;
}

/** The bubble shown as soon as the person answers, before the server has created anything. */
export function answerText(card: ConstruirCard, answer: ConstruirCardAnswer): string {
  if (card.kind === 'confirm' && answer.kind === 'confirm') {
    if (!answer.confirmed) return declined(card.title);
    if (card.action === 'create_feedback') return `Sí, registrá «${card.title}».`;
    if (card.action === 'generate_design') return card.designId ? `Sí, cambiá el diseño «${card.title}».` : `Sí, generá el diseño «${card.title}».`;
    return `Sí, creá el borrador ${CONSTRUIR_KINDS[card.documentKind].draftOf} «${card.title}».`;
  }
  if (card.kind !== 'questions' || answer.kind !== 'questions') return '';
  return formatReadings(
    card.questions.flatMap((question) => {
      const entry = answer.answers.find((candidate) => candidate.questionId === question.id);
      if (!entry) return [];
      const optionIds = entry.useRecommended ? [question.recommendedOptionId] : (entry.optionIds ?? []);
      const labels = optionIds.flatMap((id) => question.options.find((option) => option.id === id)?.label ?? []);
      const parts = entry.useRecommended ? labels.map((label) => `${label}${RECOMMENDED}`) : labels;
      return [{ prompt: question.prompt, parts: entry.text ? [...parts, entry.text] : parts }];
    }),
  );
}

const OPTION = /^opción (\d+)( \(la recomendada\))?(?:, |$)/;

/** The reverse of the server's fence escaping of free text. */
function unescapeFence(text: string): string {
  return text.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>');
}

/** `null` when the message is not the server's list of answers to this very card. */
function readQuestions(card: QuestionsCard, content: string): string | null {
  const header = 'Mis respuestas:\n- Pregunta 1: ';
  if (!content.startsWith(header)) return null;
  let rest = content.slice(header.length);
  const readings: Reading[] = [];
  for (const [position, question] of card.questions.entries()) {
    const marker = `\n- Pregunta ${position + 2}: `;
    const end = position + 1 < card.questions.length ? rest.indexOf(marker) : rest.length;
    if (end < 0) return null;
    let line = rest.slice(0, end);
    rest = rest.slice(end + marker.length);
    const parts: string[] = [];
    for (let match = OPTION.exec(line); match; match = OPTION.exec(line)) {
      const option = question.options[Number(match[1]) - 1];
      // Free text that only looks like a position: keep it as written.
      if (!option) break;
      parts.push(`${option.label}${match[2] ?? ''}`);
      line = line.slice(match[0].length);
    }
    if (line !== '') parts.push(unescapeFence(line));
    readings.push({ prompt: question.prompt, parts });
  }
  return formatReadings(readings);
}

/** What the server says once it did what each card asked; the group is what the person reads before the title. */
const CONFIRMED: Readonly<Record<ConfirmCard['action'], RegExp>> = {
  create_draft: /^(Confirmé: se creó el borrador \S+) \((?:BC|PRD|MRD|FR|SDD|ADR|ART)\)\.$/,
  create_feedback: /^(Confirmé: quedó registrado \S+)\.$/,
  generate_design: /^(Confirmé: se encoló el diseño) \S+\.$/,
};

function readConfirmation(card: ConfirmCard, content: string): string | null {
  if (content === 'No, no lo crees.') return declined(card.title);
  const created = CONFIRMED[card.action].exec(content);
  if (!created) return null;
  const done = card.action === 'generate_design' && card.designId ? 'Confirmé: se encoló el cambio del diseño' : created[1];
  return `${done} «${card.title}».`;
}

const CARD_TOOLS: Readonly<Record<string, (args: object) => object>> = {
  ask_user: (args) => ({ ...args, kind: 'questions' }),
  propose_draft: (args) => ({ ...args, kind: 'confirm', action: 'create_draft' }),
  propose_feedback: (args) => ({ ...args, kind: 'confirm', action: 'create_feedback' }),
  propose_design: (args) => ({ ...args, kind: 'confirm', action: 'generate_design' }),
};

/** The card a tool result left pending, rebuilt from the arguments of the call it answers. */
function cardOf(result: ConstruirMessage, argumentsById: ReadonlyMap<string, string>): ConstruirCard | null {
  const build = CARD_TOOLS[result.toolName ?? ''];
  const argumentsJson = argumentsById.get(result.toolCallId ?? '');
  // A skipped call reports success but opened nothing.
  if (!build || argumentsJson === undefined || result.toolOk === false || result.content.startsWith('{"skipped":true')) return null;
  try {
    const card = construirCardSchema.safeParse({ ...build(JSON.parse(argumentsJson) as object), id: 'restored' });
    return card.success ? card.data : null;
  } catch {
    return null;
  }
}

function readReply(card: ConstruirCard, content: string): string {
  const text = card.kind === 'questions' ? readQuestions(card, content) : readConfirmation(card, content);
  return text ?? content;
}

/** A saved conversation with each card answer worded as the person saw it. */
export function readableMessages(messages: readonly ConstruirMessage[]): ConstruirMessage[] {
  const argumentsById = new Map(messages.flatMap((message) => (message.toolCalls ?? []).map((call) => [call.id, call.argumentsJson] as const)));
  let pending: ConstruirCard | null = null;
  return messages.map((message) => {
    if (message.role === 'tool') pending = cardOf(message, argumentsById) ?? pending;
    if (message.role !== 'user') return message;
    const card = pending;
    pending = null;
    return card ? { ...message, content: readReply(card, message.content) } : message;
  });
}
