/**
 * The card the agent leaves to send comments to the designer (PRD-046 R11.2, canvas
 * `Construir-Lienzo-Comentar.dc.html`): nothing is sent until the person presses it.
 */
import type { ReactElement } from 'react';
import type { ConstruirCard, ConstruirCardAnswer } from '@prdm/contracts';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';

export interface SendCommentsCardProps {
  readonly card: Extract<ConstruirCard, { action: 'send_comments' }>;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

export function SendCommentsCard({ card, onAnswer, disabled }: SendCommentsCardProps): ReactElement {
  const count = card.commentIds.length;
  const answer = (confirmed: boolean): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed });
  return (
    <ActionCard
      title={count === 1 ? 'Enviar 1 comentario' : `Enviar ${count} comentarios`}
      accept="Enviar al agente"
      onAccept={() => answer(true)}
      dismiss="Ahora no"
      onDismiss={() => answer(false)}
      disabled={disabled}
    >
      <p>Los reviso juntos y te digo cuáles resolví.</p>
    </ActionCard>
  );
}
