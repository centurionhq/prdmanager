import type { ReactElement } from 'react';
import styles from './StatusBadge.module.css';
import { commonMessages } from '../common.messages.js';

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

interface StatusLook {
  readonly tone: Tone;
  readonly mark: Mark;
  readonly archived?: boolean;
}

// Documento / workflow lifecycle — see "Badges de estado" on Componentes.dc.html.
const WORKFLOW_CONFIG: Record<StatusBadgeWorkflowStatus, StatusLook> = {
  draft: { tone: 'neutral', mark: 'hollow' },
  in_review: { tone: 'cianotipo', mark: 'cianotipo' },
  published: { tone: 'senal', mark: 'senal' },
  archived: { tone: 'apagado', mark: 'regla', archived: true },
};

const WORK_ORDER_CONFIG: Record<StatusBadgeWorkOrderStatus, StatusLook> = {
  pending: { tone: 'neutral', mark: 'hollow' },
  in_progress: { tone: 'cianotipo', mark: 'cianotipo' },
  out_of_sync: { tone: 'paro', mark: 'paro' },
  done: { tone: 'senal', mark: 'senal' },
  // Same muted plate the workflow `archived` badge uses: the order left the active queue and stays in
  // the graph read-only. Its Spanish label is feminine because the noun is "orden" (SDD-064, FB-069).
  archived: { tone: 'apagado', mark: 'regla', archived: true },
};

// "proposed" has no example on the canvas; it borrows the andon (aviso) tone used for
// "awaiting a decision" states elsewhere in the system, between the hollow draft mark and
// the cianotipo "approved" mark the canvas does show.
const FEATURE_CONFIG: Record<StatusBadgeFeatureStatus, StatusLook> = {
  draft: { tone: 'neutral', mark: 'hollow' },
  proposed: { tone: 'andon', mark: 'andon' },
  approved: { tone: 'cianotipo', mark: 'cianotipo' },
  closed: { tone: 'apagado', mark: 'apagado' },
};

// A design system is a draft until an admin approves it (SDD-153).
const DESIGN_SYSTEM_CONFIG: Record<'draft' | 'approved', StatusLook> = {
  draft: { tone: 'neutral', mark: 'hollow' },
  approved: { tone: 'senal', mark: 'senal' },
};

// What whoever builds reads of a design (SDD-168). Unapproved changes are marked blue, never andon.
const DESIGN_DELIVERY_CONFIG: Record<DesignDeliveryStatus, StatusLook> = {
  unlinked: { tone: 'neutral', mark: 'dashed' },
  unapproved: { tone: 'neutral', mark: 'hollow' },
  approved: { tone: 'senal', mark: 'senal' },
  changed: { tone: 'cianotipo', mark: 'cianotipo' },
};

// What backs a done order's commit (FR-087): CI saw it, or the person who closed the order says so.
const COMMIT_EVIDENCE_CONFIG: Record<StatusBadgeCommitEvidence, StatusLook> = {
  verificada: { tone: 'senal', mark: 'senal' },
  declarada: { tone: 'neutral', mark: 'hollow' },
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

function getConfig(props: StatusBadgeProps): StatusLook & { readonly label: string } {
  const labels = commonMessages().status;
  switch (props.kind) {
    case 'workflow':
      return { ...WORKFLOW_CONFIG[props.status], label: labels.workflow[props.status] };
    case 'workOrder':
      return { ...WORK_ORDER_CONFIG[props.status], label: labels.workOrder[props.status] };
    case 'feature':
      return { ...FEATURE_CONFIG[props.status], label: labels.feature[props.status] };
    case 'designSystem':
      return { ...DESIGN_SYSTEM_CONFIG[props.status], label: labels.designSystem[props.status] };
    case 'commitEvidence':
      return { ...COMMIT_EVIDENCE_CONFIG[props.status], label: labels.commitEvidence[props.status] };
    case 'designDelivery':
      return { ...DESIGN_DELIVERY_CONFIG[props.status], label: labels.designDelivery[props.status] };
  }
}

/** Square fill/hollow status badge with translated labels, per the Componentes artboard. */
export function StatusBadge(props: StatusBadgeProps): ReactElement {
  const config = getConfig(props);
  const badgeClassName = [styles.badge, config.archived ? styles.archived : null, TONE_CLASS[config.tone]]
    .filter((value): value is string => Boolean(value))
    .join(' ');
  const markClassName = [styles.mark, MARK_CLASS[config.mark]].join(' ');

  return (
    <span className={badgeClassName}>
      <span className={markClassName} aria-hidden="true" />
      {props.kind === 'designDelivery' && props.version !== undefined ? commonMessages().status.withVersion(config.label, props.version) : config.label}
    </span>
  );
}
