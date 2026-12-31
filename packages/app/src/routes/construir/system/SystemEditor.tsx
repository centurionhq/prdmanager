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
import { systemMessages } from './system.messages.js';

type Category = 'color' | 'typography' | 'spacing' | 'radius' | 'scales' | 'components' | 'voice' | 'images';

type Choice = { readonly value: Category; readonly label: string };

const wide = (): readonly Choice[] => {
  const { parts } = systemMessages();
  return [
    { value: 'color', label: parts.color },
    { value: 'typography', label: parts.typography },
    { value: 'spacing', label: parts.spacing },
    { value: 'radius', label: parts.radius },
    { value: 'components', label: parts.components },
    { value: 'voice', label: parts.voice },
    { value: 'images', label: parts.images },
  ];
};
const narrowed = (): readonly Choice[] => {
  const { parts } = systemMessages();
  return [
    { value: 'color', label: parts.color },
    { value: 'scales', label: parts.scales },
    { value: 'components', label: parts.components },
    { value: 'voice', label: parts.voiceAndImages },
  ];
};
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
  const t = systemMessages();
  if (!system) {
    return (
      <div className={styles.stack}>
        {error ? <ErrorState title={t.openFailed} body={systemError(error)} onRetry={retry} /> : <Skeleton rows={4} />}
      </div>
    );
  }
  const own = system.source === 'project';
  const categories = narrow ? narrowed() : wide();
  const shown = categories.some((entry) => entry.value === category) ? category : 'color';

  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <div className={styles.name}>
          <h2 className={styles.title}>{system.name}</h2>
          {own ? <span className={styles.meta}>{t.version(system.version)}</span> : null}
        </div>
        <StatusBadge kind="designSystem" status={system.status} />
        {own ? (
          <Button variant="ghost" size="sm" onClick={() => studio.show({ kind: 'history', id })}>
            {t.history}
          </Button>
        ) : null}
      </div>
      {!own || system.status === 'approved' ? (
        <div className={styles.callout}>
          <p>{t.approvedReadOnly}</p>
        </div>
      ) : null}
      {system.document ? (
        <>
          <ToggleChips label={t.systemPart} options={categories} value={shown} onChange={(next) => next && setCategory(next)} />
          <Body key={system.id} studio={studio} system={system} document={system.document} category={shown} narrow={narrow} />
        </>
      ) : (
        <p className={styles.note}>{t.unknownFormat}</p>
      )}
    </div>
  );
}
