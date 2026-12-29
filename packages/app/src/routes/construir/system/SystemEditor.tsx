/**
 * One system, a category at a time (SDD-153, canvas `Construir-Sistema-Editar.dc.html`). Only a draft of the
 * project is written in place: an approved one, or one the server ships, is duplicated first.
 */
import { useState, type ReactElement } from 'react';
import type { DesignSystemDocument } from '@prdm/contracts';
import { changeSystem, type SystemDetail } from '../../../api/design-system.js';
import { Button } from '../../../components/Button/Button.js';
import { ErrorState } from '../../../components/ErrorState/ErrorState.js';
import { Skeleton } from '../../../components/Skeleton/Skeleton.js';
import { StatusBadge } from '../../../components/StatusBadge/StatusBadge.js';
import { ToggleChips } from '../../../components/ToggleChips/ToggleChips.js';
import { useMediaQuery } from '../../../lib/use-media-query.js';
import { ColorSection } from './ColorSection.js';
import { ContentSection } from './ContentSection.js';
import { ScaleSection, type ScaleKind } from './ScaleSection.js';
import { isStale, systemError } from './system-errors.js';
import styles from './System.module.css';
import { useSystem } from './use-system.js';
import type { SystemStudio } from './use-system-studio.js';

type Category = 'color' | 'typography' | 'spacing' | 'radius' | 'scales' | 'components' | 'voice' | 'images';

const WIDE: readonly { value: Category; label: string }[] = [
  { value: 'color', label: 'Color' },
  { value: 'typography', label: 'Tipografía' },
  { value: 'spacing', label: 'Espaciado' },
  { value: 'radius', label: 'Radios y sombras' },
  { value: 'components', label: 'Componentes' },
  { value: 'voice', label: 'Voz' },
  { value: 'images', label: 'Imágenes' },
];
const NARROW: readonly { value: Category; label: string }[] = [
  { value: 'color', label: 'Color' },
  { value: 'scales', label: 'Escalas' },
  { value: 'components', label: 'Componentes' },
  { value: 'voice', label: 'Voz e imágenes' },
];
const SCALES: Partial<Record<Category, readonly ScaleKind[]>> = {
  typography: ['typography'],
  spacing: ['spacing'],
  radius: ['radius', 'shadow'],
  scales: ['typography', 'spacing', 'radius', 'shadow'],
};

function Body({ studio, system, document, category, narrow }: { readonly studio: SystemStudio; readonly system: SystemDetail; readonly document: DesignSystemDocument; readonly category: Category; readonly narrow: boolean }): ReactElement {
  const writable = studio.canEdit && system.source === 'project' && system.status === 'draft';
  const save = writable
    ? async (changes: Partial<DesignSystemDocument>): Promise<void> => {
        try {
          await changeSystem(studio.orgSlug, studio.projectSlug, system.id, system.version, changes);
        } catch (error: unknown) {
          if (isStale(error)) studio.changed();
          throw new Error(systemError(error));
        }
        studio.changed();
      }
    : undefined;
  const tokens = { tokens: document.tokens, onSave: save && ((next: DesignSystemDocument['tokens']) => save({ tokens: next })) };
  const content = { studio, id: system.id, version: system.version, document, onSave: save };
  const scales = SCALES[category];

  if (category === 'color') return <ColorSection {...tokens} />;
  if (scales) return <ScaleSection {...tokens} kinds={scales} />;
  if (category === 'components') return <ContentSection {...content} kind="components" />;
  if (category === 'images') return <ContentSection {...content} kind="images" />;
  return (
    <div className={styles.stack}>
      <ContentSection {...content} kind="voice" />
      {narrow ? <ContentSection {...content} kind="images" /> : null}
    </div>
  );
}

export function SystemEditor({ studio, id }: { readonly studio: SystemStudio; readonly id: string }): ReactElement {
  const { system, error, retry } = useSystem(studio, id);
  const narrow = useMediaQuery('(max-width: 767px)');
  const [category, setCategory] = useState<Category>('color');
  const back = (
    <Button variant="ghost" size="sm" className={styles.start} onClick={() => studio.show({ kind: 'catalog' })}>
      ‹ Catálogo
    </Button>
  );

  if (!system) {
    return (
      <div className={styles.stack}>
        {back}
        {error ? <ErrorState title="No se pudo abrir el sistema" body={systemError(error)} onRetry={retry} /> : <Skeleton rows={4} />}
      </div>
    );
  }
  const named = { id: system.id, name: system.name };
  const own = system.source === 'project';
  const categories = narrow ? NARROW : WIDE;
  const shown = categories.some((entry) => entry.value === category) ? category : 'color';

  return (
    <div className={styles.stack}>
      {back}
      <div className={styles.head}>
        <div className={styles.name}>
          <h2 className={styles.title}>{system.name}</h2>
          {own ? <span className={styles.meta}>versión {system.version}</span> : null}
        </div>
        <StatusBadge kind="designSystem" status={system.status} />
        {own ? (
          <Button variant="ghost" size="sm" onClick={() => studio.show({ kind: 'history', id })}>
            Historial
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            studio.show({ kind: 'export', id, format: 'css' });
            studio.ask({ kind: 'exported', ...named, version: system.version });
          }}
        >
          Exportar
        </Button>
      </div>
      {!own || system.status === 'approved' ? (
        <div className={styles.callout}>
          <p>Aprobado: sólo lectura.</p>
          {studio.canEdit ? <Button onClick={() => studio.ask({ kind: 'duplicate', ...named })}>Duplicar como borrador</Button> : null}
        </div>
      ) : null}
      {system.document ? (
        <>
          <ToggleChips label="Parte del sistema" options={categories} value={shown} onChange={(next) => next && setCategory(next)} />
          <Body key={system.id} studio={studio} system={system} document={system.document} category={shown} narrow={narrow} />
        </>
      ) : (
        <p className={styles.note}>Este sistema no tiene un formato que se pueda abrir.</p>
      )}
    </div>
  );
}
