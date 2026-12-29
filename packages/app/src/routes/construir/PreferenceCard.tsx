/**
 * The cards that remember and forget a project preference (WO-1049, PRD-046 R15, canvas
 * `Construir-Catalogo-Memoria.dc.html`): nothing is written until the person presses the button.
 */
import { useState, type ReactElement } from 'react';
import { CONSTRUIR_PREFERENCE_MAX_LENGTH, type ConstruirCard, type ConstruirCardAnswer } from '@prdm/contracts';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';
import { TextField } from '../../components/index.js';

export interface PreferenceCardProps {
  readonly card: Extract<ConstruirCard, { action: 'save_preference' | 'forget_preference' }>;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

export function PreferenceCard({ card, onAnswer, disabled }: PreferenceCardProps): ReactElement {
  const [text, setText] = useState(card.text);
  const answer = (confirmed: boolean, said?: string): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed, ...(said === undefined ? {} : { text: said }) });

  if (card.action === 'forget_preference') {
    return (
      <ActionCard title="Borrar preferencia" accept="Borrar" onAccept={() => answer(true)} dismiss="Cancelar" onDismiss={() => answer(false)} disabled={disabled}>
        <p>«{card.text}» Deja de contar desde el próximo turno.</p>
      </ActionCard>
    );
  }
  // Typed or pasted over several lines, it is still one preference.
  const written = text.replace(/\s+/g, ' ').trim();
  return (
    <ActionCard
      title="Recordar preferencia"
      accept="Recordar"
      onAccept={() => answer(true, written)}
      dismiss="No recordar"
      onDismiss={() => answer(false)}
      disabled={disabled || written === '' || written.length > CONSTRUIR_PREFERENCE_MAX_LENGTH}
    >
      <TextField label="Texto" value={text} onChange={setText} multiline rows={4} />
      <p>La ve todo el proyecto. No cambia permisos.</p>
    </ActionCard>
  );
}
