/** The «Design system» tab (SDD-153): the catalog, one system, its history, or what a card left to look at. */
import type { ReactElement } from 'react';
import { Button } from '../../../components/Button/Button.js';
import { EmptyState } from '../../../components/EmptyState/EmptyState.js';
import { SystemCatalog } from './SystemCatalog.js';
import { SystemEditor } from './SystemEditor.js';
import { SystemExport } from './SystemExport.js';
import { SystemHistory } from './SystemHistory.js';
import styles from './System.module.css';
import type { SystemScreen, SystemStudio } from './use-system-studio.js';

function Refused({ studio, reasons }: { readonly studio: SystemStudio; readonly reasons: readonly string[] }): ReactElement {
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>Motivos</h2>
      <ul className={styles.list}>
        {reasons.map((reason) => (
          <li key={reason} className={styles.callout}>
            {reason}
          </li>
        ))}
      </ul>
      <Button className={styles.start} onClick={() => studio.show({ kind: 'catalog' })}>
        Volver al catálogo
      </Button>
    </div>
  );
}

function Recognized({ studio, screen }: { readonly studio: SystemStudio; readonly screen: Extract<SystemScreen, { kind: 'recognized' }> }): ReactElement {
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>Lo reconocido</h2>
      <ul className={styles.list}>
        {screen.files.map((file) => {
          // The server names a whole file it could not use, or «file: value» for each value left out.
          const whole = screen.unrecognized.includes(file);
          const omitted = screen.unrecognized.filter((entry) => entry.startsWith(`${file}: `)).map((entry) => entry.slice(file.length + 2));
          return (
            <li key={file} className={styles.plate}>
              <code>{file}</code>
              {whole ? <span className={styles.error}>No se reconoció</span> : <span className={styles.ok}>Reconocido</span>}
              {omitted.length > 0 ? (
                <span className={styles.error}>
                  {omitted.length === 1 ? '1 valor ignorado' : `${omitted.length} valores ignorados`}: {omitted.join(', ')}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <Button className={styles.start} variant="primary" onClick={() => studio.show({ kind: 'editor', id: screen.id })}>
        Abrir el borrador
      </Button>
    </div>
  );
}

function Screen({ studio }: { readonly studio: SystemStudio }): ReactElement {
  const { screen } = studio;
  if (studio.request?.kind === 'create') return <EmptyState title="Todavía no hay sistema nuevo" body="Aparece acá cuando confirmes la tarjeta." />;
  if (screen.kind === 'editor') return <SystemEditor key={screen.id} studio={studio} id={screen.id} />;
  if (screen.kind === 'history') return <SystemHistory studio={studio} id={screen.id} newer={screen.newer} />;
  if (screen.kind === 'export') return <SystemExport studio={studio} id={screen.id} format={screen.format} />;
  if (screen.kind === 'refused') return <Refused studio={studio} reasons={screen.reasons} />;
  if (screen.kind === 'recognized') return <Recognized studio={studio} screen={screen} />;
  return <SystemCatalog studio={studio} />;
}

export function SystemPane({ studio }: { readonly studio: SystemStudio }): ReactElement {
  return (
    <div className={styles.pane} tabIndex={0} role="region" aria-label="Design system">
      <Screen studio={studio} />
    </div>
  );
}
