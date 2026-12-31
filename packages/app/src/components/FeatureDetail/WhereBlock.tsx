/**
 * «¿Dónde vive?»: the repository in one line, the paths by folder, whole only the ones out of sync; every
 * other path opens on request.
 */
import type { ReactElement } from 'react';
import { Absence } from './Block.js';
import type { FolderCount, WhereModel } from './detail-model.js';
import { FoldedList } from './FoldedList.js';
import { ProportionBar } from './ProportionBar.js';
import styles from './FeatureDetail.module.css';

const FOLDERS_SHOWN = 8;
const PATH_NOUN = ['ruta', 'rutas'] as const;

function Paths({ paths, noun, initial, className }: { readonly paths: readonly string[]; readonly noun: readonly [string, string]; readonly initial: number; readonly className?: string }): ReactElement {
  return (
    <FoldedList items={paths} getKey={(path) => path} noun={noun} initial={initial}>
      {(path) => <span className={className ?? styles.path}>{path}</span>}
    </FoldedList>
  );
}

function Folder({ folder }: { readonly folder: FolderCount }): ReactElement {
  const verdicts = [folder.synced ? `${folder.synced} en sync` : null, folder.outOfSync ? `${folder.outOfSync} fuera de sync` : null].filter(Boolean).join(' · ');
  return (
    <div className={styles.folder}>
      <span className={styles.path}>{folder.folder}</span>
      <span className={styles.meta}>{verdicts || 'sin veredicto'}</span>
      <ProportionBar
        total={folder.total}
        segments={[
          { tone: 'synced', value: folder.synced },
          { tone: 'outOfSync', value: folder.outOfSync },
        ]}
      />
      <Paths paths={folder.paths} noun={PATH_NOUN} initial={0} />
    </div>
  );
}

export function WhereBlock({ where, repository }: { readonly where: WhereModel; readonly repository: string | null }): ReactElement {
  if (where.state === 'none') return <Absence title="Sin código todavía." body="Las rutas se agrupan por carpeta en cuanto una orden las toca." />;
  if (where.state === 'unknown') return <Absence title="Sin el dato." body="Hay órdenes, pero ninguna trae un commit declarado ni rutas. No quiere decir que no se haya hecho nada." />;
  return (
    <>
      <p className={styles.outcome}>
        {repository ? (
          <>
            Repositorio <span className="id">{repository}</span>
          </>
        ) : (
          'El repositorio del proyecto'
        )}
        {where.topFolders.length > 0 ? ` · ${where.topFolders.join(', ')}` : ''}
      </p>
      {where.folders.length === 0 ? <p className={styles.muted}>Sin rutas de código gobernado registradas.</p> : null}
      <FoldedList items={where.folders} getKey={(folder) => folder.folder} noun={['carpeta', 'carpetas']} initial={FOLDERS_SHOWN} className={styles.timeline}>
        {(folder) => <Folder folder={folder} />}
      </FoldedList>
      {where.outOfSync.length > 0 ? (
        <>
          <h4 className={styles.label}>
            Fuera de sync <span className={styles.meta}>{where.outOfSync.length}</span>
          </h4>
          <Paths paths={where.outOfSync} noun={PATH_NOUN} initial={25} className={`${styles.path} ${styles.outOfSync}`} />
        </>
      ) : null}
      <Paths paths={where.synced} noun={['ruta en sync', 'rutas en sync']} initial={0} />
    </>
  );
}
