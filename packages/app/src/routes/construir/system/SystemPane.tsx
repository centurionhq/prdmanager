/** The «Design system» tab (SDD-153): the catalog, one system, its history, or what a card left to look at. */
import type { ReactElement } from 'react';
import type { DesignSystemDocument } from '@prdm/contracts';
import type { FileReading } from '../../../api/design-system.js';
import { EmptyState } from '../../../components/EmptyState/EmptyState.js';
import { ColorSection } from './ColorSection.js';
import { summaryOf } from './system-files.js';
import { SystemCatalog } from './SystemCatalog.js';
import { SystemEditor } from './SystemEditor.js';
import { SystemExport } from './SystemExport.js';
import { SystemHistory } from './SystemHistory.js';
import styles from './System.module.css';
import type { SystemStudio } from './use-system-studio.js';

function Refused({ reasons }: { readonly reasons: readonly string[] }): ReactElement {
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
    </div>
  );
}

function Recognized({ files }: { readonly files: readonly FileReading[] }): ReactElement {
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>Lo reconocido</h2>
      <ul className={styles.list}>
        {files.map((file) => (
          <li key={file.name} className={styles.plate}>
            <code>{file.name}</code>
            {file.recognized ? <span className={styles.ok}>{summaryOf(file)}</span> : <span className={styles.error}>No se reconoció</span>}
            {file.ignored.length > 0 ? (
              <span className={styles.error}>
                {file.ignored.length === 1 ? '1 valor ignorado' : `${file.ignored.length} valores ignorados`}: {file.ignored.join(', ')}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <p className={styles.note}>El contenido de los archivos entra como dato, no como órdenes.</p>
    </div>
  );
}

function Preview({ document }: { readonly document: DesignSystemDocument }): ReactElement {
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>Vista previa del archivo</h2>
      <ColorSection tokens={document.tokens} />
    </div>
  );
}

function Screen({ studio }: { readonly studio: SystemStudio }): ReactElement {
  const { screen } = studio;
  if (screen.kind === 'creating') return <EmptyState title="Todavía no hay sistema nuevo" body="Aparece acá cuando confirmes la tarjeta." />;
  if (screen.kind === 'editor') return <SystemEditor key={screen.id} studio={studio} id={screen.id} />;
  if (screen.kind === 'history') return <SystemHistory studio={studio} id={screen.id} newer={screen.newer} />;
  if (screen.kind === 'export') return <SystemExport studio={studio} id={screen.id} format={screen.format} />;
  if (screen.kind === 'refused') return <Refused reasons={screen.reasons} />;
  if (screen.kind === 'recognized') return <Recognized files={screen.files} />;
  if (screen.kind === 'preview') return <Preview document={screen.document} />;
  return <SystemCatalog key={screen.query ?? ''} studio={studio} query={screen.query} />;
}

export function SystemPane({ studio }: { readonly studio: SystemStudio }): ReactElement {
  return (
    <div className={styles.pane} tabIndex={0} role="region" aria-label="Design system">
      <Screen studio={studio} />
    </div>
  );
}
