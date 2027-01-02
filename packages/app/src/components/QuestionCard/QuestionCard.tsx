/**
 * The card that ends a turn waiting for the person (ADR-012 D5, WO-911): up to five questions answered
 * with buttons or writing, or a confirmation before the agent creates anything.
 */
import { useId, useState, type FormEvent, type ReactElement } from 'react';
import { AGENT_USER_MESSAGE_MAX_LENGTH, type ConstruirCard, type ConstruirCardAnswer, type ConstruirQuestion } from '@prdm/contracts';
import { Button } from '../Button/Button';
import styles from './QuestionCard.module.css';
import { CONSTRUIR_KINDS } from '../../lib/construir-kinds.js';
import { cardMessages } from '../cards.messages.js';
import type { DesignRoom } from '../../api/design.js';
import { DesignsCard } from './DesignsCard.js';

export interface QuestionCardProps {
  /** Design system, export and import cards have their own components: they are not drawn here. */
  readonly card: ConstruirCard;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled?: boolean;
  /** What a card of several designs is checked against. */
  readonly room?: DesignRoom;
}

type QuestionsCard = Extract<ConstruirCard, { kind: 'questions' }>;
type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm'; action: 'create_draft' | 'create_feedback' | 'generate_design' | 'generate_variants' }>;

interface Draft {
  readonly optionIds: readonly string[];
  readonly text: string;
}

const EMPTY_DRAFT: Draft = { optionIds: [], text: '' };

function toggle(draft: Draft, optionId: string, multiple: boolean): Draft {
  const picked = draft.optionIds.includes(optionId);
  if (picked) return { ...draft, optionIds: draft.optionIds.filter((id) => id !== optionId) };
  return { text: '', optionIds: multiple ? [...draft.optionIds, optionId] : [optionId] };
}

type QuestionAnswer = Extract<ConstruirCardAnswer, { kind: 'questions' }>['answers'][number];

function answerFor(question: ConstruirQuestion, draft: Draft): QuestionAnswer[] {
  const text = draft.text.trim();
  if (text !== '') return [{ questionId: question.id, text }];
  return draft.optionIds.length > 0 ? [{ questionId: question.id, optionIds: [...draft.optionIds] }] : [];
}

interface QuestionProps {
  readonly question: ConstruirQuestion;
  readonly draft: Draft;
  readonly disabled: boolean;
  readonly onChange: (draft: Draft) => void;
}

function Question({ question, draft, disabled, onChange }: QuestionProps): ReactElement {
  const textLabel = `${question.options.length > 0 ? cardMessages().otherAnswer : cardMessages().yourAnswer}: ${question.prompt}`;

  return (
    <fieldset className={styles.question} disabled={disabled}>
      <legend className={styles.legend}>{question.prompt}</legend>
      {question.options.length > 0 ? (
        <div className={styles.options}>
          {question.options.map((option) => (
            <button
              key={option.id}
              type="button"
              className={styles.option}
              aria-pressed={draft.optionIds.includes(option.id)}
              onClick={() => onChange(toggle(draft, option.id, question.multiple === true))}
            >
              <span>{option.label}</span>
              {option.id === question.recommendedOptionId ? <span className={styles.recommended}>{cardMessages().recommended}</span> : null}
              {option.description ? <span className={styles.description}>{option.description}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <input
        className={styles.text}
        aria-label={textLabel}
        placeholder={question.options.length > 0 ? cardMessages().writeOther : cardMessages().write}
        maxLength={AGENT_USER_MESSAGE_MAX_LENGTH}
        value={draft.text}
        onChange={(event) => onChange({ text: event.target.value, optionIds: event.target.value === '' ? draft.optionIds : [] })}
      />
    </fieldset>
  );
}

function Questions({ card, onAnswer, disabled }: { card: QuestionsCard; onAnswer: QuestionCardProps['onAnswer']; disabled: boolean }): ReactElement {
  const titleId = useId();
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const answers = card.questions.flatMap((question) => answerFor(question, drafts[question.id] ?? EMPTY_DRAFT));
  const hasRecommendation = card.questions.some((question) => question.recommendedOptionId !== undefined);
  // The recommendation where there is one, what was answered elsewhere; the rest stays open.
  const withRecommended = card.questions.flatMap((question) =>
    question.recommendedOptionId !== undefined ? [{ questionId: question.id, useRecommended: true as const }] : answerFor(question, drafts[question.id] ?? EMPTY_DRAFT),
  );
  const count = card.questions.length;

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (answers.length > 0) onAnswer({ cardId: card.id, kind: 'questions', answers });
  }

  return (
    <form aria-labelledby={titleId} className={styles.card} onSubmit={handleSubmit}>
      <div className={styles.header}>
        <strong id={titleId}>{cardMessages().beforeWriting(count)}</strong>
        <span className={styles.count}>
          {cardMessages().answered(answers.length, count)}
        </span>
      </div>
      {card.questions.map((question) => (
        <Question
          key={question.id}
          question={question}
          draft={drafts[question.id] ?? EMPTY_DRAFT}
          disabled={disabled}
          onChange={(draft) => setDrafts((previous) => ({ ...previous, [question.id]: draft }))}
        />
      ))}
      <p className={styles.hint}>{cardMessages().openQuestion}</p>
      <div className={styles.actions}>
        {hasRecommendation ? (
          <Button disabled={disabled} onClick={() => onAnswer({ cardId: card.id, kind: 'questions', answers: withRecommended })}>
            {cardMessages().useRecommended}
          </Button>
        ) : null}
        <Button type="submit" variant="primary" disabled={disabled || answers.length === 0}>
          {cardMessages().answer}
        </Button>
      </div>
    </form>
  );
}

type DesignKind = Extract<ConfirmCard, { action: 'generate_design' }>['designKind'];

const designKind = (kind: DesignKind): string => cardMessages().designKinds[kind];

/** What the draft will be born linked to, one line each: it is part of what the person confirms. */
function linksText(card: Extract<ConfirmCard, { action: 'create_draft' }>): string | null {
  const t = cardMessages();
  const parents = [card.initiativeId, card.prdId].filter(Boolean).join(t.and);
  const lines = [
    parents && t.hangsFrom(parents),
    card.passageException && t.noPrd(card.passageException),
    card.architects && t.designs(card.architects.join(', ')),
    card.impactsPaths && t.governs(card.impactsPaths.join(', ')),
    card.justifiedBy && t.justifiedBy(card.justifiedBy.join(', ')),
    card.providesContextFor && t.contextFor(card.providesContextFor.join(', ')),
  ].filter(Boolean);
  return lines.length > 0 ? lines.join('\n') : null;
}

function confirmCopy(card: ConfirmCard): { heading: string; body: string | null; accept: string } {
  const t = cardMessages();
  if (card.action === 'generate_design') {
    return card.designId
      ? { heading: t.changeDesignHeading, body: card.brief, accept: t.changeDesign }
      : { heading: t.generateDesignHeading(designKind(card.designKind)), body: card.brief, accept: t.generateDesign };
  }
  if (card.action === 'generate_variants') {
    const each = card.variants.map((variant, at) => t.variant('ABC'[at] ?? '', variant.name, variant.brief));
    return { heading: t.variantsHeading(card.variants.length, designKind(card.designKind)), body: [card.brief, ...each].join('\n'), accept: t.generateVariants };
  }
  if (card.action === 'create_feedback') return { heading: t.registerHeading, body: card.body, accept: t.register };
  return { heading: CONSTRUIR_KINDS[card.documentKind].heading, body: linksText(card), accept: t.createDraft };
}

function Confirmation({ card, onAnswer, disabled }: { card: ConfirmCard; onAnswer: QuestionCardProps['onAnswer']; disabled: boolean }): ReactElement {
  const { heading, body, accept } = confirmCopy(card);

  const headingId = useId();

  return (
    // Not a <legend>: that is drawn on the card's border.
    <fieldset aria-labelledby={headingId} className={styles.card} disabled={disabled}>
      <strong id={headingId}>{heading}</strong>
      <p className={styles.title}>{card.title}</p>
      {body ? <p className={styles.body}>{body}</p> : null}
      <p className={styles.hint}>{cardMessages().nothingYet}</p>
      <div className={styles.actions}>
        <Button onClick={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: false })}>{cardMessages().notNow}</Button>
        <Button variant="primary" onClick={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: true })}>
          {accept}
        </Button>
      </div>
    </fieldset>
  );
}

export function QuestionCard({ card, onAnswer, disabled = false, room }: QuestionCardProps): ReactElement | null {
  if (card.kind === 'questions') return <Questions key={card.id} card={card} onAnswer={onAnswer} disabled={disabled} />;
  if (card.action !== 'create_draft' && card.action !== 'create_feedback' && card.action !== 'generate_design' && card.action !== 'generate_variants') return null;
  if (card.action === 'generate_design' && card.alsoDesigns) {
    return <DesignsCard key={card.id} card={card} room={room} onAnswer={onAnswer} disabled={disabled} />;
  }
  return <Confirmation key={card.id} card={card} onAnswer={onAnswer} disabled={disabled} />;
}
