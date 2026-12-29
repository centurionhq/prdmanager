/** «Imagen, voz, música y video» (SDD-156; canvas `Construir-Vivo-Medios`): what is off, and why. No action. */
import type { ReactElement } from 'react';
import { mediaCapabilities, type MediaCapabilityView } from '../../../api/media.js';
import { useLoad } from '../use-load.js';
import styles from './MediaDisabled.module.css';

const COPY: Readonly<Record<MediaCapabilityView['feature'], readonly [string, string]>> = {
  image: ['Imagen para un diseño', 'No hay proveedor de imágenes autorizado.'],
  voice: ['Voz', 'No hay proveedor de voz autorizado.'],
  music: ['Música', 'No hay proveedor de música autorizado.'],
  video: ['Video generado', 'No hay proveedor autorizado. Exportar una animación a video sí está.'],
};

export function MediaDisabled({ orgSlug, projectSlug }: { readonly orgSlug: string; readonly projectSlug: string }): ReactElement | null {
  const { data } = useLoad(`${orgSlug}/${projectSlug}`, () => mediaCapabilities(orgSlug, projectSlug));
  const off = data?.filter((capability) => !capability.available) ?? [];
  if (off.length === 0) return null;
  return (
    <section aria-label="Imagen, voz, música y video" className={styles.media}>
      <h3>Imagen, voz, música y video</h3>
      <ul>
        {off.map(({ feature }) => (
          <li key={feature}>
            <strong>{COPY[feature][0]}</strong>
            <span>{COPY[feature][1]}</span>
            <em>Deshabilitada</em>
          </li>
        ))}
      </ul>
    </section>
  );
}
