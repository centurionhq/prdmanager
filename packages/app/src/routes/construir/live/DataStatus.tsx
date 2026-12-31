/** Under the board of a design with live data (SDD-156; canvas `Construir-Vivo-Datos`): how old, and ask again. */
import { useState, type ReactElement } from 'react';
import type { DataSnapshot } from '@prdm/contracts';
import { designData } from '../../../api/connectors.js';
import { Button } from '../../../components/index.js';
import { useMediaQuery } from '../../../lib/use-media-query.js';
import { errorMessage } from '../../../api/error-message.js';
import { useLoad } from '../use-load.js';
import styles from './live.module.css';
import { ago, hourOf } from './when.js';
import { liveMessages } from './live.messages.js';

export interface DataStatusProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designId: string;
  readonly revision: number;
  /** What is bound may have changed: the screens have to be served again. */
  readonly onRefreshed: () => void;
}

/** The worst is what is said: down, then old, then when the oldest was brought. */
function summary({ sources }: DataSnapshot): string {
  const down = sources.filter((source) => source.freshness === 'down').length;
  const t = liveMessages();
  if (down > 0) return t.downSources(down);
  const oldest = sources.flatMap((source) => source.fetchedAt ?? []).sort()[0];
  if (!oldest) return t.noData;
  return sources.some((source) => source.freshness === 'stale') ? t.staleData(ago(oldest)) : t.updatedData(ago(oldest));
}

export function DataStatus({ orgSlug, projectSlug, designId, revision, onRefreshed }: DataStatusProps): ReactElement | null {
  const key = `${designId}:${revision}`;
  const loaded = useLoad(key, () => designData(orgSlug, projectSlug, designId));
  const [refreshed, setRefreshed] = useState<{ key: string; data: DataSnapshot } | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // On a phone the board needs the height: the sources and who sees them open from one line.
  const compact = useMediaQuery('(max-width: 767px)');
  const data = refreshed?.key === key ? refreshed.data : loaded.dataKey === key ? loaded.data : null;
  if (!data || data.sources.length === 0) return null;

  async function refresh(): Promise<void> {
    setAsking(true);
    setError(null);
    try {
      const next = await designData(orgSlug, projectSlug, designId, true);
      setRefreshed({ key, data: next });
      if (!next.retryAt) onRefreshed();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setAsking(false);
    }
  }

  const t = liveMessages();
  const detail = (
    <>
      <p className={styles.note}>{t.listedSources(data.sources.map((source) => source.name))}</p>
      <p className={styles.note}>{t.whoSees}</p>
    </>
  );

  return (
    <section aria-label={t.designData} className={styles.status}>
      <p role="status" className={styles.line}>
        {summary(data)}
      </p>
      <Button size="sm" disabled={asking} onClick={() => void refresh()}>
        {data.sources.some((source) => source.freshness === 'down') ? t.retry : t.refresh}
      </Button>
      {compact ? (
        <details className={styles.more}>
          <summary>{t.sourcesAndViewers}</summary>
          {detail}
        </details>
      ) : (
        detail
      )}
      {data.retryAt ? <p className={styles.note}>{t.updatedRecently(hourOf(data.retryAt))}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
