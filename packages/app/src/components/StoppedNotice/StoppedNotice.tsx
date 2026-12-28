/**
 * The notice of stopped initiatives (WO-680, SDD-084 D1/D4): it names and links *every* stopped initiative
 * (id + title + station) and is the only carrier of the `drift?feature=` destination. It draws nothing when
 * no initiative is stopped. It sits on the dark band of the line (`--linea-*` tokens).
 */
import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { STATIONS, type FeatureLineDto, type Station } from '@prdm/contracts';
import { STATION_META } from '../../lib/station-meta';
import styles from './StoppedNotice.module.css';

interface StoppedInitiative {
  readonly feature: FeatureLineDto;
  readonly station: Station;
}

/** Read from the per-feature `andonStation` core ships (propagated recursively into a BC's nested
 * children). Nested children are listed even when no row is drawn for them: the notice is their way in. */
function collectStopped(features: readonly FeatureLineDto[]): readonly StoppedInitiative[] {
  return features.flatMap((feature) => [
    ...(feature.andonStation === undefined ? [] : [{ feature, station: feature.andonStation }]),
    ...collectStopped(feature.children),
  ]);
}

export interface StoppedNoticeProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly features: readonly FeatureLineDto[];
}

export function StoppedNotice({ orgSlug, projectSlug, features }: StoppedNoticeProps): ReactElement | null {
  // Earliest stop first, the same criterion core uses to pick the project-wide andon; `sort` is stable, so
  // equal stations keep their board order.
  const stopped = [...collectStopped(features)].sort((a, b) => STATIONS.indexOf(a.station) - STATIONS.indexOf(b.station));
  if (stopped.length === 0) return null;

  return (
    <details className={styles.andonDetails}>
      <summary className={styles.andonSummary}>
        {stopped.length} {stopped.length === 1 ? 'iniciativa detenida' : 'iniciativas detenidas'}
      </summary>
      <ul role="list" className={styles.andon} aria-label="Iniciativas detenidas">
        {stopped.map(({ feature, station }) => (
          <li key={feature.id}>
            <Link
              to={`/o/${orgSlug}/p/${projectSlug}/drift?feature=${encodeURIComponent(feature.id)}`}
              className={styles.andonLink}
              aria-label={`${feature.id} ${feature.title}, línea detenida en ${STATION_META[station].label}. Ver drift.`}
            >
              <span aria-hidden="true" className={styles.andonDot} />
              <span className={`id ${styles.andonId}`}>{feature.id}</span>
              <span className={styles.andonTitle}>{feature.title}</span>
              <span className={styles.andonStation}>detenida en {STATION_META[station].label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}
