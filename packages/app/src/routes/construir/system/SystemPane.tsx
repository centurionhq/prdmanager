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
import { systemMessages } from './system.messages.js';

function Refused({ reasons }: { readonly reasons: readonly string[] }): ReactElement {
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>{systemMessages().reasons}</h2>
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
  const t = systemMessages();
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>{t.recognized}</h2>
      <ul className={styles.list}>
        {files.map((file) => (
          <li key={file.name} className={styles.plate}>
            <code>{file.name}</code>
            {file.recognized ? <span className={styles.ok}>{summaryOf(file)}</span> : <span className={styles.error}>{t.notRecognized}</span>}
            {file.ignored.length > 0 ? (
              <span className={styles.error}>
                {t.ignoredValues(file.ignored.length)}: {file.ignored.join(', ')}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <p className={styles.note}>{t.dataNotOrders}</p>
    </div>
  );
}

function Preview({ document }: { readonly document: DesignSystemDocument }): ReactElement {
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>{systemMessages().filePreview}</h2>
      <ColorSection tokens={document.tokens} />
    </div>
  );
}

function Screen({ studio }: { readonly studio: SystemStudio }): ReactElement {
  const { screen } = studio;
  if (screen.kind === 'creating') return <EmptyState title={systemMessages().nothingNew} body={systemMessages().nothingNewBody} />;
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
    <div className={styles.pane} tabIndex={0} role="region" aria-label={systemMessages().region}>
      <Screen studio={studio} />
    </div>
  );
}
