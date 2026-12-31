/**
 * The cards that remember and forget a project preference (WO-1049, PRD-046 R15, canvas
 * `Construir-Catalogo-Memoria.dc.html`): nothing is written until the person presses the button.
 */
import { useState, type ReactElement } from 'react';
import { CONSTRUIR_PREFERENCE_MAX_LENGTH, type ConstruirCard, type ConstruirCardAnswer } from '@prdm/contracts';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';
import { TextField } from '../../components/index.js';
import { construirMessages } from './construir.messages.js';

export interface PreferenceCardProps {
  readonly card: Extract<ConstruirCard, { action: 'save_preference' | 'forget_preference' }>;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

export function PreferenceCard({ card, onAnswer, disabled }: PreferenceCardProps): ReactElement {
  const [text, setText] = useState(card.text);
  const answer = (confirmed: boolean, said?: string): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed, ...(said === undefined ? {} : { text: said }) });

  const t = construirMessages();
  if (card.action === 'forget_preference') {
    return (
      <ActionCard title={t.forgetPreference} accept={t.delete} onAccept={() => answer(true)} dismiss={t.cancel} onDismiss={() => answer(false)} disabled={disabled}>
        <p>{t.forgetBody(card.text)}</p>
      </ActionCard>
    );
  }
  // Typed or pasted over several lines, it is still one preference.
  const written = text.replace(/\s+/g, ' ').trim();
  return (
    <ActionCard
      title={t.rememberPreference}
      accept={t.remember}
      onAccept={() => answer(true, written)}
      dismiss={t.dontRemember}
      onDismiss={() => answer(false)}
      disabled={disabled || written === '' || written.length > CONSTRUIR_PREFERENCE_MAX_LENGTH}
    >
      <TextField label={t.text} value={text} onChange={setText} multiline rows={4} />
      <p>{t.preferenceScope}</p>
    </ActionCard>
  );
}
