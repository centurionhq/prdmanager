/**
 * The card that keeps one of the variants (WO-966, canvas `Construir-Lienzo-Editar.dc.html`, «variantes»). It
 * appears once their generation is over; until then the thread shows each one being made.
 */
import type { ReactElement } from 'react';
import { isDesignJobFinished, type ConstruirCard, type ConstruirCardAnswer, type DesignJob } from '@prdm/contracts';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';
import { Button } from '../../components/Button/Button.js';
import { construirMessages } from './construir.messages.js';

export interface VariantsProps {
  readonly card: Extract<ConstruirCard, { action: 'choose_variant' }>;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled: boolean;
}

const LETTERS = ['A', 'B', 'C'];

/** A list read before the card was proposed does not know its designs yet: the card waits for one that does. */
export function variantsReady(card: VariantsProps['card'], designs: readonly { id: string }[], jobs: readonly Pick<DesignJob, 'designId' | 'status'>[]): boolean {
  return card.variants.every(({ designId }) => designs.some((design) => design.id === designId) && !jobs.some((job) => job.designId === designId && !isDesignJobFinished(job.status)));
}

export function Variants({ card, onAnswer, disabled }: VariantsProps): ReactElement {
  const choose = (variant: string): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: true, variant });
  const [first, ...rest] = card.variants;
  const t = construirMessages();
  return (
    <ActionCard
      title={t.chooseVariant}
      accept={t.choose(LETTERS[0]!)}
      onAccept={() => choose(first!.designId)}
      other={rest.map((variant, at) => (
        <Button key={variant.designId} variant="primary" disabled={disabled} onClick={() => choose(variant.designId)}>
          {t.choose(LETTERS[at + 1]!)}
        </Button>
      ))}
      dismiss={t.discard}
      onDismiss={() => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: false })}
      disabled={disabled}
    >
      <p>{t.variantsBody}</p>
    </ActionCard>
  );
}
