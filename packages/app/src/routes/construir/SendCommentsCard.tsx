/**
 * The card the agent leaves to send comments to the designer (PRD-046 R11.2, canvas
 * `Construir-Lienzo-Comentar.dc.html`): nothing is sent until the person presses it.
 */
import type { ReactElement } from 'react';
import type { ConstruirCard, ConstruirCardAnswer } from '@prdm/contracts';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';
import { construirMessages } from './construir.messages.js';

export interface SendCommentsCardProps {
  readonly card: Extract<ConstruirCard, { action: 'send_comments' }>;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

export function SendCommentsCard({ card, onAnswer, disabled }: SendCommentsCardProps): ReactElement {
  const count = card.commentIds.length;
  const answer = (confirmed: boolean): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed });
  const t = construirMessages();
  return (
    <ActionCard
      title={t.sendComments(count)}
      accept={t.sendToAgent}
      onAccept={() => answer(true)}
      dismiss={t.notNow}
      onDismiss={() => answer(false)}
      disabled={disabled}
    >
      <p>{t.sendCommentsBody}</p>
    </ActionCard>
  );
}
