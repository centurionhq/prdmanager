/**
 * «¿Dónde vive?»: the repository in one line, the paths by folder, whole only the ones out of sync; every
 * other path opens on request.
 */
import type { ReactElement } from 'react';
import { Absence } from './Block.js';
import type { FolderCount, WhereModel } from './detail-model.js';
import { FoldedList } from './FoldedList.js';
import { ProportionBar } from './ProportionBar.js';
import { arbolMessages } from '../../routes/arbol/arbol.messages.js';
import styles from './FeatureDetail.module.css';

const FOLDERS_SHOWN = 8;

function Paths({ paths, counted, initial, className }: { readonly paths: readonly string[]; readonly counted: (count: number) => string; readonly initial: number; readonly className?: string }): ReactElement {
  return (
    <FoldedList items={paths} getKey={(path) => path} counted={counted} initial={initial}>
      {(path) => <span className={className ?? styles.path}>{path}</span>}
    </FoldedList>
  );
}

function Folder({ folder }: { readonly folder: FolderCount }): ReactElement {
  const t = arbolMessages();
  const verdicts = [folder.synced ? t.syncedCount(folder.synced) : null, folder.outOfSync ? t.outOfSyncCount(folder.outOfSync) : null].filter(Boolean).join(' · ');
  return (
    <div className={styles.folder}>
      <span className={styles.path}>{folder.folder}</span>
      <span className={styles.meta}>{verdicts || t.noVerdict}</span>
      <ProportionBar
        total={folder.total}
        segments={[
          { tone: 'synced', value: folder.synced },
          { tone: 'outOfSync', value: folder.outOfSync },
        ]}
      />
      <Paths paths={folder.paths} counted={t.pathCount} initial={0} />
    </div>
  );
}

export function WhereBlock({ where, repository }: { readonly where: WhereModel; readonly repository: string | null }): ReactElement {
  const t = arbolMessages();
  if (where.state === 'none') return <Absence title={t.noCodeTitle} body={t.noCodeBody} />;
  if (where.state === 'unknown') return <Absence title={t.unknownTitle} body={t.unknownBody} />;
  return (
    <>
      <p className={styles.outcome}>
        {repository ? (
          <>
            {t.repository} <span className="id">{repository}</span>
          </>
        ) : (
          t.projectRepository
        )}
        {where.topFolders.length > 0 ? ` · ${where.topFolders.join(', ')}` : ''}
      </p>
      {where.folders.length === 0 ? <p className={styles.muted}>{t.noGovernedPaths}</p> : null}
      <FoldedList items={where.folders} getKey={(folder) => folder.folder} counted={t.folderCount} initial={FOLDERS_SHOWN} className={styles.timeline}>
        {(folder) => <Folder folder={folder} />}
      </FoldedList>
      {where.outOfSync.length > 0 ? (
        <>
          <h4 className={styles.label}>
            {t.outOfSync} <span className={styles.meta}>{where.outOfSync.length}</span>
          </h4>
          <Paths paths={where.outOfSync} counted={t.pathCount} initial={25} className={`${styles.path} ${styles.outOfSync}`} />
        </>
      ) : null}
      <Paths paths={where.synced} counted={t.syncedPathCount} initial={0} />
    </>
  );
}
