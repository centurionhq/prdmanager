import type { ReactElement } from 'react';
import styles from './StatusBadge.module.css';

export type StatusBadgeWorkflowStatus = 'draft' | 'in_review' | 'published' | 'archived';
export type StatusBadgeWorkOrderStatus = 'pending' | 'in_progress' | 'out_of_sync' | 'done' | 'archived';
export type StatusBadgeFeatureStatus = 'draft' | 'proposed' | 'approved' | 'closed';
type DesignDeliveryStatus = 'unlinked' | 'unapproved' | 'approved' | 'changed';
export type StatusBadgeCommitEvidence = 'verificada' | 'declarada';

export type StatusBadgeProps =
  | { readonly kind: 'workflow'; readonly status: StatusBadgeWorkflowStatus }
  | { readonly kind: 'workOrder'; readonly status: StatusBadgeWorkOrderStatus }
  | { readonly kind: 'feature'; readonly status: StatusBadgeFeatureStatus }
  | { readonly kind: 'commitEvidence'; readonly status: StatusBadgeCommitEvidence }
  | { readonly kind: 'designSystem'; readonly status: 'draft' | 'approved' }
  | { readonly kind: 'designDelivery'; readonly status: DesignDeliveryStatus; readonly version?: number };

type Tone = 'neutral' | 'cianotipo' | 'senal' | 'paro' | 'apagado' | 'andon';
type Mark = 'dashed' | 'hollow' | 'cianotipo' | 'senal' | 'paro' | 'apagado' | 'andon' | 'regla';

interface StatusConfig {
  readonly label: string;
  readonly tone: Tone;
  readonly mark: Mark;
  readonly archived?: boolean;
}

// Documento / workflow lifecycle — see "Badges de estado" on Componentes.dc.html.
const WORKFLOW_CONFIG: Record<StatusBadgeWorkflowStatus, StatusConfig> = {
  draft: { label: 'Borrador', tone: 'neutral', mark: 'hollow' },
  in_review: { label: 'En revisión', tone: 'cianotipo', mark: 'cianotipo' },
  published: { label: 'Publicado', tone: 'senal', mark: 'senal' },
  archived: { label: 'Archivado', tone: 'apagado', mark: 'regla', archived: true },
};

const WORK_ORDER_CONFIG: Record<StatusBadgeWorkOrderStatus, StatusConfig> = {
  pending: { label: 'Pendiente', tone: 'neutral', mark: 'hollow' },
  in_progress: { label: 'En curso', tone: 'cianotipo', mark: 'cianotipo' },
  out_of_sync: { label: 'Fuera de sincronía', tone: 'paro', mark: 'paro' },
  done: { label: 'Hecha', tone: 'senal', mark: 'senal' },
  // Same muted plate the workflow `archived` badge uses: the order left the active queue and stays in
  // the graph read-only. Feminine label because the noun is "orden" (SDD-064, FB-069).
  archived: { label: 'Cancelada', tone: 'apagado', mark: 'regla', archived: true },
};

// "proposed" has no example on the canvas; it borrows the andon (aviso) tone used for
// "awaiting a decision" states elsewhere in the system, between the hollow draft mark and
// the cianotipo "approved" mark the canvas does show.
const FEATURE_CONFIG: Record<StatusBadgeFeatureStatus, StatusConfig> = {
  draft: { label: 'Borrador', tone: 'neutral', mark: 'hollow' },
  proposed: { label: 'Propuesta', tone: 'andon', mark: 'andon' },
  approved: { label: 'Aprobada', tone: 'cianotipo', mark: 'cianotipo' },
  closed: { label: 'Cerrada', tone: 'apagado', mark: 'apagado' },
};

// A design system is a draft until an admin approves it (SDD-153).
const DESIGN_SYSTEM_CONFIG: Record<'draft' | 'approved', StatusConfig> = {
  draft: { label: 'Borrador', tone: 'neutral', mark: 'hollow' },
  approved: { label: 'Aprobado', tone: 'senal', mark: 'senal' },
};

// What whoever builds reads of a design (SDD-168). Unapproved changes are marked blue, never andon.
const DESIGN_DELIVERY_CONFIG: Record<DesignDeliveryStatus, StatusConfig> = {
  unlinked: { label: 'Sin documento', tone: 'neutral', mark: 'dashed' },
  unapproved: { label: 'Sin versión aprobada', tone: 'neutral', mark: 'hollow' },
  approved: { label: 'Aprobado', tone: 'senal', mark: 'senal' },
  changed: { label: 'Hay cambios sin aprobar', tone: 'cianotipo', mark: 'cianotipo' },
};

// What backs a done order's commit (FR-087): CI saw it, or the person who closed the order says so.
const COMMIT_EVIDENCE_CONFIG: Record<StatusBadgeCommitEvidence, StatusConfig> = {
  verificada: { label: 'Commit verificado', tone: 'senal', mark: 'senal' },
  declarada: { label: 'Commit declarado', tone: 'neutral', mark: 'hollow' },
};

const TONE_CLASS: Record<Tone, string | undefined> = {
  neutral: styles.toneNeutral,
  cianotipo: styles.toneCianotipo,
  senal: styles.toneSenal,
  paro: styles.toneParo,
  apagado: styles.toneApagado,
  andon: styles.toneAndon,
};

const MARK_CLASS: Record<Mark, string | undefined> = {
  dashed: styles.markDashed,
  hollow: styles.markHollow,
  cianotipo: styles.markCianotipo,
  senal: styles.markSenal,
  paro: styles.markParo,
  apagado: styles.markApagado,
  andon: styles.markAndon,
  regla: styles.markRegla,
};

function getConfig(props: StatusBadgeProps): StatusConfig {
  switch (props.kind) {
    case 'workflow':
      return WORKFLOW_CONFIG[props.status];
    case 'workOrder':
      return WORK_ORDER_CONFIG[props.status];
    case 'feature':
      return FEATURE_CONFIG[props.status];
    case 'designSystem':
      return DESIGN_SYSTEM_CONFIG[props.status];
    case 'commitEvidence':
      return COMMIT_EVIDENCE_CONFIG[props.status];
    case 'designDelivery':
      return DESIGN_DELIVERY_CONFIG[props.status];
  }
}

/** Square fill/hollow status badge with Spanish labels, per the Componentes artboard. */
export function StatusBadge(props: StatusBadgeProps): ReactElement {
  const config = getConfig(props);
  const badgeClassName = [styles.badge, config.archived ? styles.archived : null, TONE_CLASS[config.tone]]
    .filter((value): value is string => Boolean(value))
    .join(' ');
  const markClassName = [styles.mark, MARK_CLASS[config.mark]].join(' ');

  return (
    <span className={badgeClassName}>
      <span className={markClassName} aria-hidden="true" />
      {props.kind === 'designDelivery' && props.version !== undefined ? `${config.label}: versión ${props.version}` : config.label}
    </span>
  );
}
