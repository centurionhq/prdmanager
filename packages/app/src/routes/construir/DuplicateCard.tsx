/**
 * The card that duplicates a design (WO-963, canvas `Construir-Pendientes`, state 12): the name of the copy,
 * and nothing is created until the person presses the button.
 */
import { useState, type ReactElement } from 'react';
import type { ConstruirCard, ConstruirCardAnswer } from '@prdm/contracts';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';
import { TextField } from '../../components/index.js';
import { construirMessages } from './construir.messages.js';

export interface DuplicateCardProps {
  readonly card: Extract<ConstruirCard, { action: 'duplicate_design' }>;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

const NAME_MAX = 200;

export function DuplicateCard({ card, onAnswer, disabled }: DuplicateCardProps): ReactElement {
  const [name, setName] = useState(card.title);
  const written = name.replace(/\s+/g, ' ').trim();
  const t = construirMessages();

  return (
    <ActionCard
      title={t.duplicateTitle(card.sourceTitle)}
      accept={t.duplicate}
      onAccept={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: true, name: written })}
      dismiss={t.notNow}
      onDismiss={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: false })}
      disabled={disabled || written === '' || written.length > NAME_MAX}
    >
      <TextField label={t.copyName} value={name} onChange={setName} />
      <p>{t.duplicateBody(card.version)}</p>
    </ActionCard>
  );
}
