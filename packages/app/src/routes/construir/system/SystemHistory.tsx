/**
 * The versions of a system and going back to one (SDD-153, WO-1019, canvas
 * `Construir-Sistema-Historial.dc.html`). Going back writes a new version; approving is asked in the chat.
 */
import { useState, type ReactElement } from 'react';
import { listSystemVersions, undoSystem, type SystemVersion } from '../../../api/design-system.js';
import { getSession } from '../../../api/client.js';
import { Button } from '../../../components/Button/Button.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { StatusBadge } from '../../../components/StatusBadge/StatusBadge.js';
import { useLoad } from '../use-load.js';
import { systemError } from './system-errors.js';
import styles from './System.module.css';
import { useSystem } from './use-system.js';
import type { SystemStudio } from './use-system-studio.js';
import { systemMessages } from './system.messages.js';
import { formatDate, formatTime } from '../../../i18n/index.js';

function when(iso: string): string {
  const at = new Date(iso);
  const day = at.toDateString() === new Date().toDateString() ? systemMessages().today : formatDate(at, { day: '2-digit', month: '2-digit' });
  return `${day} ${formatTime(at)}`;
}

function Entry({ entry, me, head, busy, onView, onRestore }: { readonly entry: SystemVersion; readonly me: string | null; readonly head: boolean; readonly busy: boolean; readonly onView: () => void; readonly onRestore?: () => void }): ReactElement {
  const t = systemMessages();
  return (
    <li className={styles.row}>
      <strong>v{entry.version}</strong>
      <span className={styles.name}>
        <span>{entry.approvedAt ? t.approvedAt(when(entry.approvedAt)) : t.draft}</span>
        <span className={styles.meta}>
          {entry.createdBy === me ? t.you : t.someoneElse} · {when(entry.createdAt)}
        </span>
      </span>
      {head ? (
        <Button variant="ghost" size="sm" aria-label={t.viewVersion(entry.version)} onClick={onView}>
          {t.view}
        </Button>
      ) : null}
      {!head && onRestore ? (
        <Button variant="ghost" size="sm" aria-label={t.restoreVersion(entry.version)} disabled={busy} onClick={onRestore}>
          {t.restore}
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

  const t = systemMessages();
  const view = (): void => studio.show({ kind: 'editor', id, name: system!.name });

  if (!system || !versions.data) {
    return versions.error ? <p role="alert">{systemError(versions.error)}</p> : <Skeleton rows={4} />;
  }
  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <h2 className={styles.title}>{t.history}</h2>
        <StatusBadge kind="designSystem" status={system.status} />
      </div>
      {newer !== undefined ? (
        <div className={styles.callout}>
          <p>{t.newerVersion(newer)}</p>
          <Button onClick={() => view()}>{t.viewNewer(newer)}</Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ul className={styles.list} aria-label={t.versions}>
        {versions.data.map((entry) => (
          <Entry key={entry.version} entry={entry} me={session.data?.user.id ?? null} head={entry.version === system.version} busy={busy} onView={view} onRestore={studio.canEdit ? () => goBack(entry.version) : undefined} />
        ))}
      </ul>
      <div className={styles.actions}>
        {studio.canEdit ? (
          <Button disabled={busy || system.version === 1} onClick={() => goBack()}>
            {t.undoLast}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
