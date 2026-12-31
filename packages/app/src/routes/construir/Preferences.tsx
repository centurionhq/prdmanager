/**
 * What the project asked the agent to remember (WO-1050, PRD-046 R15, canvas
 * `Construir-Catalogo-Memoria.dc.html`). «Borrar» asks in the chat; nothing is deleted from here.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { ConstruirPreferenceList } from '@prdm/contracts';
import { listConstruirPreferences } from '../../api/construir.js';
import { errorMessage } from '../../api/error-message.js';
import { Button, EmptyState, ErrorState, Skeleton } from '../../components/index.js';
import { formatRelative } from '../../lib/format-relative.js';
import styles from './Preferences.module.css';
import { construirMessages } from './construir.messages.js';

export type ProjectPreference = ConstruirPreferenceList['preferences'][number];

export interface PreferencesProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** Changes when the list may have changed, so it is read again. */
  readonly version: number;
  readonly onForget: (preference: ProjectPreference) => void;
}

export function Preferences({ orgSlug, projectSlug, version, onForget }: PreferencesProps): ReactElement {
  const [preferences, setPreferences] = useState<readonly ProjectPreference[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listConstruirPreferences(orgSlug, projectSlug).then(
      (list) => {
        if (cancelled) return;
        setPreferences(list.preferences);
        setError(null);
      },
      (failure: unknown) => {
        if (!cancelled) setError(errorMessage(failure));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, version, attempt]);

  const t = construirMessages();
  if (error !== null) return <ErrorState title={t.preferencesFailed} body={error} onRetry={retry} />;
  if (preferences === null) return <Skeleton rows={3} />;

  return (
    <section aria-label={t.preferences} className={styles.pane}>
      <h2 className={styles.heading}>{t.preferences}</h2>
      <p className={styles.lead}>{t.preferencesLead}</p>
      {preferences.length === 0 ? (
        <EmptyState title={t.noPreferences} body={t.noPreferencesBody} />
      ) : (
        <ul className={styles.list}>
          {preferences.map((preference) => (
            <li key={preference.id} className={styles.item}>
              <span className={styles.text}>
                {preference.text}
                <span className={styles.meta}>
                  {preference.createdByName} · {formatRelative(preference.createdAt)}
                </span>
              </span>
              <Button variant="ghost" onClick={() => onForget(preference)}>
                {t.delete}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
