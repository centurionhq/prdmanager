/** Several designs asked at once (SDD-192, design `230db6ca`): one click queues one job for each. */
import { useId, type ReactElement } from 'react';
import type { ConstruirCard, ConstruirCardAnswer } from '@prdm/contracts';
import type { DesignRoom } from '../../api/design.js';
import { Button } from '../Button/Button';
import { cardMessages } from '../cards.messages.js';
import styles from './QuestionCard.module.css';

export type DesignsCardData = Extract<ConstruirCard, { action: 'generate_design' }>;

export interface DesignsCardProps {
  readonly card: DesignsCardData;
  /** Without it (not read yet) nothing is said about the quota or the queue. */
  readonly room?: DesignRoom;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

/** Whether the queue cannot take all of them: they go in together or not at all. */
export function exceedsQueue(card: DesignsCardData, room: DesignRoom | undefined): boolean {
  return room !== undefined && 1 + (card.alsoDesigns?.length ?? 0) > room.queue;
}

export function DesignsCard({ card, room, onAnswer, disabled }: DesignsCardProps): ReactElement {
  const t = cardMessages();
  const headingId = useId();
  const wanted = [card, ...(card.alsoDesigns ?? [])];
  const count = wanted.length;
  const full = exceedsQueue(card, room);
  const none = room?.screens === 0;
  const short = room && room.screens < count ? (none ? t.quotaNone : t.quotaSome(room.screens, count)) : null;
  const warning = full ? t.queueFull(count) : short;

  return (
    <fieldset aria-labelledby={headingId} className={styles.card} disabled={disabled}>
      <strong id={headingId}>{t.manyHeading(count)}</strong>
      <ul className={styles.list}>
        {wanted.map((design, at) => (
          <li key={at} className={styles.item}>
            <div className={styles.header}>
              <strong>{design.title}</strong>
              <span className={styles.count}>{t.designKinds[design.designKind]}</span>
            </div>
            <p className={styles.body}>{design.brief}</p>
          </li>
        ))}
      </ul>
      {warning ? (
        <p role="status" className={styles.warning}>
          {warning}
        </p>
      ) : (
        <p className={styles.body}>
          {t.oneByOne}
          {room ? ` ${t.quotaAll(count)}` : ''}
        </p>
      )}
      {full || none ? null : <p className={styles.hint}>{t.nothingYet}</p>}
      <div className={styles.actions}>
        <Button onClick={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: false })}>{t.notNow}</Button>
        <Button variant="primary" disabled={full || none} onClick={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: true })}>
          {t.manyHeading(count)}
        </Button>
      </div>
    </fieldset>
  );
}
