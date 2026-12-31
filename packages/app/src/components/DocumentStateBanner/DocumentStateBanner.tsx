/**
 * Read-only/connection banners for `DocumentWorkbench`/`CollabEditor` (SDD-013 §"Documentos", WO-358,
 * `DocumentoEstados.dc.html`): the exact copy the canvas approved for each reason a document (or the
 * live connection to it) isn't editable right now.
 */
import { Archive, Box, Lock, Unplug, WifiOff } from 'lucide-react';
import type { ReactElement } from 'react';
import { documentMessages } from '../document.messages.js';
import styles from './DocumentStateBanner.module.css';

export type DocumentBannerVariant = 'generado' | 'archivado' | 'solo_lectura' | 'desconectado' | 'cerrado';

export interface DocumentStateBannerProps {
  readonly variant: DocumentBannerVariant;
}

const ICON: Record<DocumentBannerVariant, typeof Box> = {
  generado: Box,
  archivado: Archive,
  solo_lectura: Lock,
  desconectado: WifiOff,
  cerrado: Unplug,
};

const VARIANT_CLASS: Record<DocumentBannerVariant, string | undefined> = {
  generado: styles.neutral,
  archivado: styles.neutral,
  solo_lectura: styles.neutral,
  desconectado: styles.alert,
  cerrado: styles.alert,
};

/** `desconectado` and `cerrado` are urgent (`role="alert"`); the others describe a normal, expected state of
 * the document, not a problem. */
export function DocumentStateBanner({ variant }: DocumentStateBannerProps): ReactElement {
  const Icon = ICON[variant];
  const className = [styles.banner, VARIANT_CLASS[variant]].filter((value): value is string => Boolean(value)).join(' ');
  return (
    <div className={className} role={variant === 'desconectado' || variant === 'cerrado' ? 'alert' : 'status'}>
      <Icon aria-hidden="true" size={18} className={styles.icon} />
      <span>{documentMessages().banner[variant]}</span>
    </div>
  );
}
