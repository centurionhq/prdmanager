/**
 * The sample of a system, from the preview origin in an isolated frame, never with the app's origin (ADR-013): a component's
 * HTML is only ever seen here, never in Centurion's own document.
 */
import type { ReactElement } from 'react';
import { previewSystem } from '../../../api/design-system.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { useLoad } from '../use-load.js';
import { systemError } from './system-errors.js';
import styles from './System.module.css';
import type { SystemStudio } from './use-system-studio.js';
import { systemMessages } from './system.messages.js';

export interface SystemFrameProps {
  readonly studio: SystemStudio;
  readonly id: string;
  readonly version: number;
  readonly name: string;
}

export function SystemFrame({ studio, id, version, name }: SystemFrameProps): ReactElement {
  const key = `${id}:${version}`;
  const preview = useLoad(key, () => previewSystem(studio.orgSlug, studio.projectSlug, id));
  if (preview.dataKey !== key) return preview.error ? <p className={styles.note}>{systemError(preview.error)}</p> : <Skeleton rows={3} />;
  return <iframe key={key} className={styles.frame} title={systemMessages().isolatedPreview(name)} src={preview.data!.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}
