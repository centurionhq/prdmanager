/**
 * The marks a feature carries, shared by the tree rows and the detail header: its type written out, its
 * state, whether it has code and whether it has drift. Each one is a mark plus words, never colour alone.
 */
import type { ReactElement } from 'react';
import { StatusBadge, type StatusBadgeFeatureStatus, type StatusBadgeWorkOrderStatus } from '../StatusBadge/StatusBadge.js';
import styles from './FeatureMarks.module.css';

const FEATURE_STATUSES: readonly string[] = ['draft', 'proposed', 'approved', 'closed'] satisfies readonly StatusBadgeFeatureStatus[];
const ORDER_STATUSES: readonly string[] = ['pending', 'in_progress', 'out_of_sync', 'done', 'archived'] satisfies readonly StatusBadgeWorkOrderStatus[];
const FEEDBACK_STATUSES: Readonly<Record<string, string>> = { new: 'Abierto', triaged: 'Triado', closed: 'Cerrado', dismissed: 'Descartado' };
/** The states of the documents that are not features (blueprints, artifacts). */
const OTHER_STATUSES: Readonly<Record<string, string>> = { active: 'Activo', published: 'Publicado', in_review: 'En revisión', archived: 'Archivado' };
const KIND_CLASS: Readonly<Record<string, string | undefined>> = { BC: styles.kindBc, PRD: styles.kindPrd, SDD: styles.kindBlueprint, ADR: styles.kindBlueprint };

export function KindTag({ kind }: { readonly kind: string }): ReactElement {
  return <span className={[styles.kind, KIND_CLASS[kind]].filter(Boolean).join(' ')}>{kind}</span>;
}

/** `kind` tells apart the states of work orders and feedback, which share names with the features'. */
export function FeatureState({ status, kind }: { readonly status: string | null; readonly kind?: string | null }): ReactElement | null {
  if (!status) return null;
  if (kind === 'WO' && ORDER_STATUSES.includes(status)) return <StatusBadge kind="workOrder" status={status as StatusBadgeWorkOrderStatus} />;
  if (kind === 'FB') return <span className={styles.mark}>{FEEDBACK_STATUSES[status] ?? status}</span>;
  if (FEATURE_STATUSES.includes(status)) return <StatusBadge kind="feature" status={status as StatusBadgeFeatureStatus} />;
  return <span className={styles.mark}>{OTHER_STATUSES[status] ?? status}</span>;
}

/** Whether a feature has code; `null` when nobody can tell: the server does not say, or it is a BC. */
export function codePresence(ref: string, kind: string | null, orphanRefs: ReadonlySet<string> | null): boolean | null {
  return orphanRefs === null || kind === 'BC' ? null : !orphanRefs.has(ref);
}

export function CodeMark({ hasCode }: { readonly hasCode: boolean | null }): ReactElement | null {
  if (hasCode === null) return null;
  return (
    <span className={`${styles.mark} ${hasCode ? styles.withCode : styles.withoutCode}`}>
      <span aria-hidden="true" className={styles.square} />
      {hasCode ? 'Con código' : 'Sin código'}
    </span>
  );
}

export function DriftMark(): ReactElement {
  return (
    <span className={`${styles.mark} ${styles.drift}`}>
      <span aria-hidden="true" className={styles.square} />
      Con drift
    </span>
  );
}
