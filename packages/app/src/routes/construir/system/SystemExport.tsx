/** A system as a file, seen before it is taken (SDD-153, WO-1020, canvas `Construir-Sistema-Transferir.dc.html`). */
import type { ReactElement } from 'react';
import { exportSystem, type ExportFormat } from '../../../api/design-system.js';
import { Button } from '../../../components/Button/Button.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { ToggleChips } from '../../../components/ToggleChips/ToggleChips.js';
import { useLoad } from '../use-load.js';
import { systemError } from './system-errors.js';
import styles from './System.module.css';
import { useSystem } from './use-system.js';
import type { SystemStudio } from './use-system-studio.js';

const FORMATS: readonly { value: ExportFormat; label: string }[] = [
  { value: 'json', label: 'JSON' },
  { value: 'css', label: 'CSS' },
  { value: 'tailwind', label: 'Tailwind' },
  { value: 'zip', label: '.zip' },
];

export function SystemExport({ studio, id, format }: { readonly studio: SystemStudio; readonly id: string; readonly format: ExportFormat }): ReactElement {
  const { system } = useSystem(studio, id);
  const key = `${id}:${format}:${studio.revision}`;
  const text = useLoad(format === 'zip' ? null : key, async () => (await exportSystem(studio.orgSlug, studio.projectSlug, id, format)).blob.text());
  return (
    <div className={styles.stack}>
      <Button variant="ghost" size="sm" className={styles.start} onClick={() => studio.show({ kind: 'catalog' })}>
        ‹ Catálogo
      </Button>
      <h2 className={styles.title}>{system ? `Exportar ${system.name} v${system.version}` : 'Exportar'}</h2>
      <ToggleChips label="Formato" options={FORMATS} value={format} onChange={(next) => next && studio.show({ kind: 'export', id, format: next })} />
      {format === 'zip' ? null : text.dataKey === key ? (
        <pre className={styles.code} tabIndex={0} role="region" aria-label="Archivo exportado">
          {text.data}
        </pre>
      ) : text.error ? (
        <p role="alert" className={styles.error}>
          {systemError(text.error)}
        </p>
      ) : (
        <Skeleton rows={6} />
      )}
      <p className={styles.note}>El .zip trae reglas, tokens y componentes, y se puede importar.</p>
    </div>
  );
}
