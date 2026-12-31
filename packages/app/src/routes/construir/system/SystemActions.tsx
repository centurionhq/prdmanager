/**
 * What the thread offers after something was done to a design system (SDD-153, canvas
 * `Construir-Sistema-Historial.dc.html` and `-Transferir.dc.html`): taking an approved one as the default, and
 * taking the exported file.
 */
import { useState, type ReactElement } from 'react';
import { activateSystem, exportSystem, type ExportFormat } from '../../../api/design-system.js';
import { ActionCard } from '../../../components/ActionCard/ActionCard.js';
import { Button } from '../../../components/Button/Button.js';
import { systemError } from './system-errors.js';
import styles from './System.module.css';
import type { SystemRequest, SystemStudio } from './use-system-studio.js';
import { systemMessages } from './system.messages.js';

/** Runs a call and turns its refusal into what the card shows. */
async function writing<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error: unknown) {
    throw new Error(systemError(error));
  }
}

interface CardProps<K extends SystemRequest['kind']> {
  readonly studio: SystemStudio;
  readonly request: Extract<SystemRequest, { kind: K }>;
}

function OfferDefault({ studio, request }: CardProps<'offer-default'>): ReactElement {
  const t = systemMessages();
  return (
    <ActionCard
      title={t.offerDefault}
      accept={t.setDefault}
      dismiss={t.notNow}
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        await writing(activateSystem(studio.orgSlug, studio.projectSlug, request.id));
        studio.ask(null);
        studio.say({ tone: 'ok', text: t.isDefault(request.name) });
        studio.changed();
      }}
    >
      <p>{t.newDesignsWould(request.name)}</p>
    </ActionCard>
  );
}

function Exported({ studio, request }: CardProps<'exported'>): ReactElement {
  const format: ExportFormat = studio.screen.kind === 'export' && studio.screen.id === request.id ? studio.screen.format : 'css';
  const take = () => writing(exportSystem(studio.orgSlug, studio.projectSlug, request.id, format));
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = systemMessages();

  async function copy(): Promise<void> {
    setError(null);
    try {
      await navigator.clipboard.writeText(await (await take()).blob.text());
      setCopied(true);
    } catch {
      setError(t.copyFailed);
    }
  }

  return (
    <ActionCard
      title={t.exported(request.name, request.version)}
      accept={t.download}
      onAccept={async () => {
        const { blob, filename } = await take();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
      }}
      other={format === 'zip' ? null : <Button onClick={() => void copy()}>{copied ? t.copied : t.copy}</Button>}
    >
      <p>{t.onTheRight}</p>
      {error ? <p role="alert">{error}</p> : null}
    </ActionCard>
  );
}

export function SystemActions({ studio }: { readonly studio: SystemStudio }): ReactElement {
  const { request } = studio;
  return (
    <>
      {studio.note ? (
        <p role="status" className={studio.note.tone === 'ok' ? styles.done : styles.failed}>
          {studio.note.text}
        </p>
      ) : null}
      {request?.kind === 'offer-default' ? <OfferDefault key={studio.requestId} studio={studio} request={request} /> : null}
      {request?.kind === 'exported' ? <Exported key={studio.requestId} studio={studio} request={request} /> : null}
    </>
  );
}
