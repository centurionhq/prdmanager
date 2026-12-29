/**
 * The versions of a system, going back and asking to approve it (SDD-153, WO-1019, canvas
 * `Construir-Sistema-Historial.dc.html`). Going back writes a new version; approving is confirmed in the chat.
 */
import { useState, type ReactElement } from 'react';
import { listSystemVersions, undoSystem, type SystemVersion } from '../../../api/design-system.js';
import { getSession } from '../../../api/client.js';
import { Button } from '../../../components/Button/Button.js';
import { contrastWarnings } from '../../../components/ColorTokens/contrast-report.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { StatusBadge } from '../../../components/StatusBadge/StatusBadge.js';
import { useLoad } from '../use-load.js';
import { systemError } from './system-errors.js';
import styles from './System.module.css';
import { useSystem } from './use-system.js';
import type { SystemStudio } from './use-system-studio.js';

const DAY = new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit' });
const TIME = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });

function when(iso: string): string {
  const at = new Date(iso);
  return `${at.toDateString() === new Date().toDateString() ? 'hoy' : DAY.format(at)} ${TIME.format(at)}`;
}

function Entry({ entry, me, head, busy, onRestore }: { readonly entry: SystemVersion; readonly me: string | null; readonly head: boolean; readonly busy: boolean; readonly onRestore?: () => void }): ReactElement {
  return (
    <li className={styles.row}>
      <strong>v{entry.version}</strong>
      <span className={styles.name}>
        <span>{entry.approvedAt ? `Aprobada ${when(entry.approvedAt)}` : 'Borrador'}</span>
        <span className={styles.meta}>
          {entry.createdBy === me ? 'Vos' : 'Otra persona'} · {when(entry.createdAt)}
        </span>
      </span>
      {head ? <span className={styles.meta}>Actual</span> : null}
      {!head && onRestore ? (
        <Button variant="ghost" size="sm" aria-label={`Restaurar la versión ${entry.version}`} disabled={busy} onClick={onRestore}>
          Restaurar
        </Button>
      ) : null}
    </li>
  );
}

export function SystemHistory({ studio, id, newer }: { readonly studio: SystemStudio; readonly id: string; readonly newer?: number }): ReactElement {
  const { system } = useSystem(studio, id);
  const versions = useLoad(`${id}:${studio.revision}`, () => listSystemVersions(studio.orgSlug, studio.projectSlug, id));
  const session = useLoad('session', getSession);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function goBack(to?: number): void {
    setBusy(true);
    setError(null);
    undoSystem(studio.orgSlug, studio.projectSlug, id, system!.version, to).then(
      () => {
        setBusy(false);
        studio.changed();
      },
      (refusal: unknown) => {
        setBusy(false);
        setError(systemError(refusal));
        studio.changed();
      },
    );
  }

  if (!system || !versions.data) {
    return versions.error ? <p role="alert">{systemError(versions.error)}</p> : <Skeleton rows={4} />;
  }
  return (
    <div className={styles.stack}>
      <Button variant="ghost" size="sm" className={styles.start} onClick={() => studio.show({ kind: 'editor', id })}>
        ‹ {system.name}
      </Button>
      <div className={styles.head}>
        <h2 className={styles.title}>Historial</h2>
        <StatusBadge kind="designSystem" status={system.status} />
      </div>
      {newer !== undefined ? (
        <div className={styles.callout}>
          <p>Hay una v{newer} de otra persona.</p>
          <Button onClick={() => studio.show({ kind: 'editor', id })}>Ver v{newer}</Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ul className={styles.list} aria-label="Versiones">
        {versions.data.map((entry) => (
          <Entry key={entry.version} entry={entry} me={session.data?.user.id ?? null} head={entry.version === system.version} busy={busy} onRestore={studio.canEdit ? () => goBack(entry.version) : undefined} />
        ))}
      </ul>
      <div className={styles.actions}>
        {studio.canEdit ? (
          <Button disabled={busy || system.version === 1} onClick={() => goBack()}>
            Deshacer último cambio
          </Button>
        ) : null}
        {system.status === 'draft' && system.document ? (
          <Button
            variant="primary"
            onClick={() => studio.ask({ kind: 'approve', id, name: system.name, version: system.version, warnings: contrastWarnings(system.document!.tokens.color) })}
          >
            Aprobar v{system.version}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
