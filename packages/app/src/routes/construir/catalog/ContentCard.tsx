/**
 * The cards of one's own content (canvas `Construir-Catalogo-Propio.dc.html`): saving a skill or template, and
 * an admin's approval or rejection of the one shown at the right.
 */
import { useState, type ReactElement } from 'react';
import type { ConstruirCard, ConstruirCardAnswer, ReviewContentCard, SaveContentCard } from '@prdm/contracts';
import { ActionCard } from '../../../components/ActionCard/ActionCard.js';
import { Button } from '../../../components/index.js';
import { TextField } from '../../../components/TextField/TextField.js';
import styles from './Catalog.module.css';
import { catalogMessages } from './catalog.messages.js';

export type ContentCardData = SaveContentCard | ReviewContentCard;

export const isContentCard = (card: ConstruirCard): card is ContentCardData => card.kind === 'confirm' && (card.action === 'save_user_content' || card.action === 'review_user_content');

export interface ContentCardProps {
  readonly card: ContentCardData;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled?: boolean;
}

export function ContentCard({ card, onAnswer, disabled = false }: ContentCardProps): ReactElement {
  const [text, setText] = useState(card.action === 'save_user_content' ? card.when : '');
  const answer = (confirmed: boolean, extra: { when?: string; reason?: string } = {}): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed, ...extra });

  const t = catalogMessages();
  if (card.action === 'review_user_content') {
    return (
      <ActionCard
        title={`${card.title} v${card.version}`}
        accept={t.approve}
        disabled={disabled}
        onAccept={() => answer(true)}
        other={
          <Button variant="ghost" disabled={disabled} onClick={() => answer(false, text.trim() ? { reason: text.trim() } : {})}>
            {t.reject}
          </Button>
        }
      >
        <TextField label={t.rejectReason} placeholder={t.optional} value={text} onChange={setText} />
      </ActionCard>
    );
  }
  const skill = card.contentType === 'skill';
  return (
    <ActionCard
      title={skill ? t.uploadSkill : t.saveTemplate}
      accept={t.sendForReview}
      dismiss={t.cancel}
      onDismiss={() => answer(false)}
      disabled={disabled || text.trim() === ''}
      onAccept={() => answer(true, { when: text.trim() })}
    >
      <p className={styles.meta}>{t.name}</p>
      <p className={styles.text}>{card.title}</p>
      <TextField label={t.whenToUse} value={text} onChange={setText} />
      <p className={styles.meta}>
        {card.files.join(', ')}. {card.designId ? t.isCopy : t.textOnly}
      </p>
    </ActionCard>
  );
}
