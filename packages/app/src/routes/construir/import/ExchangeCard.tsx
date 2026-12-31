/**
 * The cards that export a design or bring one from outside (SDD-155; canvas `Construir-Exportar*.dc.html` and
 * `-Importar*.dc.html`): nothing is queued, read or created until the person's click.
 */
import { useState, type ReactElement } from 'react';
import type { ConstruirCard, ConstruirCardAnswer, ExportCard, ImportCard, ImportedCard } from '@prdm/contracts';
import { ActionCard } from '../../../components/ActionCard/ActionCard.js';
import { shortLabel, viewportLabel } from '../export/formats.js';
import styles from './Import.module.css';
import { exchangeMessages } from '../export/exchange.messages.js';

export type ExchangeCardData = ExportCard | ImportCard | ImportedCard;

export const isExchangeCard = (card: ConstruirCard): card is ExchangeCardData =>
  card.kind === 'confirm' && (card.action === 'export_design' || card.action === 'import_design' || card.action === 'create_imported_design');

export interface ExchangeCardProps {
  readonly card: ExchangeCardData;
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled?: boolean;
}

/** Everything that will be asked for, whole: it is what the person agrees to send out. */
function destination({ request, title }: ImportCard): string {
  if (request.source === 'url') return request.url;
  if (request.source === 'repository') return request.repository;
  return request.source === 'figma' ? request.fileUrl : title;
}

export function ExchangeCard({ card, onAnswer, disabled = false }: ExchangeCardProps): ReactElement {
  const paths = card.action === 'import_design' && card.request.source === 'repository' ? card.request.paths : [];
  const [unticked, setUnticked] = useState<readonly string[]>([]);
  const answer = (confirmed: boolean, chosen?: string[]): void => onAnswer({ cardId: card.id, kind: 'confirm', confirmed, ...(chosen ? { paths: chosen } : {}) });
  const t = exchangeMessages();
  const shared = { dismiss: t.discard, onDismiss: () => answer(false), disabled };

  if (card.action === 'export_design') {
    return (
      <ActionCard {...shared} title={t.exportTitle} accept={t.export} dismiss={t.notNow} onAccept={() => answer(true)}>
        <p className={styles.name}>{card.title}</p>
        <p>
          {shortLabel(card.format)}
          {card.viewport ? ` · ${viewportLabel(card.viewport)}` : ''}
        </p>
      </ActionCard>
    );
  }
  if (card.action === 'create_imported_design') {
    return (
      <ActionCard {...shared} title={t.createTitle} accept={t.createDesign} onAccept={() => answer(true)}>
        <p className={styles.name}>{card.title}</p>
        <p>{t.seePreview}</p>
      </ActionCard>
    );
  }

  const copy = t.imports[card.request.source];
  const chosen = paths.filter((path) => !unticked.includes(path));
  const retry = card.failure !== undefined;
  return (
    <ActionCard
      {...shared}
      title={retry ? t.nothingImported : copy.heading}
      accept={retry ? t.retry : copy.accept}
      disabled={disabled || (paths.length > 0 && chosen.length === 0)}
      onAccept={() => answer(true, unticked.length > 0 ? chosen : undefined)}
    >
      <p className={styles.name}>{destination(card)}</p>
      {card.failure !== undefined ? <p>{t.importFailure(card.failure)}</p> : null}
      {paths.length > 0 ? (
        <ul className={styles.paths}>
          {paths.map((path) => (
            <li key={path}>
              <label className={styles.path}>
                <input type="checkbox" checked={!unticked.includes(path)} onChange={(event) => setUnticked((left) => (event.target.checked ? left.filter((other) => other !== path) : [...left, path]))} />
                <span>{path}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {retry ? null : <p>{copy.body}</p>}
    </ActionCard>
  );
}
