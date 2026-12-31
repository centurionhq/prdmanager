/** «Imagen, voz, música y video» (SDD-156; canvas `Construir-Vivo-Medios`): what is off, and why. No action. */
import type { ReactElement } from 'react';
import { mediaCapabilities } from '../../../api/media.js';
import { useLoad } from '../use-load.js';
import styles from './MediaDisabled.module.css';
import { liveMessages } from '../live/live.messages.js';

export function MediaDisabled({ orgSlug, projectSlug }: { readonly orgSlug: string; readonly projectSlug: string }): ReactElement | null {
  const { data } = useLoad(`${orgSlug}/${projectSlug}`, () => mediaCapabilities(orgSlug, projectSlug));
  const off = data?.filter((capability) => !capability.available) ?? [];
  if (off.length === 0) return null;
  const t = liveMessages();
  return (
    <section aria-label={t.mediaTitle} className={styles.media}>
      <h3>{t.mediaTitle}</h3>
      <ul>
        {off.map(({ feature }) => (
          <li key={feature}>
            <strong>{t.media[feature].name}</strong>
            <span>{t.media[feature].why}</span>
            <em>{t.disabled}</em>
          </li>
        ))}
      </ul>
    </section>
  );
}
