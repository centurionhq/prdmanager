/**
 * The justification of a business case or MRD beside its document (WO-987): what is linked, and the way to add more.
 */
import { useEffect, useState, type ReactElement } from 'react';
import type { ConstruirJustificationOptions, ConstruirJustifyInput } from '@prdm/contracts';
import { getConstruirJustification } from '../../api/construir.js';
import { Button, IdTag } from '../../components/index.js';
import { JustificationPicker } from '../../components/JustificationPicker/JustificationPicker.js';
import styles from './DocumentPane.module.css';

export interface JustificationProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly conversationId: string;
  readonly kind: 'BC' | 'MRD';
  /** Changes after anything that may have changed the document or the project's feedback. */
  readonly revision: number;
  readonly onJustify: (input: ConstruirJustifyInput) => Promise<void>;
}

const SUBJECT = { BC: 'este caso de negocio', MRD: 'este análisis de mercado' } as const;

export function Justification({ orgSlug, projectSlug, conversationId, kind, revision, onJustify }: JustificationProps): ReactElement | null {
  const [options, setOptions] = useState<ConstruirJustificationOptions | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getConstruirJustification(orgSlug, projectSlug, conversationId).then(
      (loaded) => {
        if (!cancelled) setOptions(loaded);
      },
      // The blockers still say it is missing, and the full editor can set it.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, conversationId, revision]);

  if (!options) return null;
  const { justifiedBy, candidates, canRegister } = options;

  return (
    <div className={styles.justification}>
      {justifiedBy.length > 0 ? (
        <p className={styles.linked}>
          <span className={styles.muted}>Justificado por</span>
          {justifiedBy.map((id) => (
            <IdTag key={id} id={id} />
          ))}
        </p>
      ) : null}
      <Button size="sm" variant={justifiedBy.length > 0 ? 'ghost' : 'secondary'} onClick={() => setOpen(true)}>
        {justifiedBy.length > 0 ? 'Agregar justificación' : 'Justificar'}
      </Button>
      <JustificationPicker subject={SUBJECT[kind]} open={open} candidates={candidates.filter((candidate) => !justifiedBy.includes(candidate.id))} canRegister={canRegister} onSubmit={onJustify} onClose={() => setOpen(false)} />
    </div>
  );
}
