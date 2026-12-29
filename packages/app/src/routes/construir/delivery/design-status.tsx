/**
 * What whoever builds reads of each design, on its row of the board (SDD-168 D5, EN-2; canvas
 * `Construir-Entrega.dc.html`): always written beside its mark, never only a color.
 */
import { DESIGN_PINNING_KINDS, type DesignProject } from '@prdm/contracts';
import { StatusBadge } from '../../../components/StatusBadge/StatusBadge.js';
import type { BoardStatus } from '../../../components/DesignBoard/DesignBoard.js';
import { formatShortDate } from '../../../lib/format-date.js';
import { sectionName } from '../../../lib/section-name.js';

const PINS: ReadonlySet<string> = new Set(DESIGN_PINNING_KINDS);

export function designStatus(design: DesignProject): BoardStatus | undefined {
  const { docId, approval, revision, sectionAnchor } = design;
  // `undefined` is an answer that does not say; a design with nothing written has nothing to approve.
  if (approval === undefined || revision === 0) return undefined;
  if (docId === null) return { badges: <StatusBadge kind="designDelivery" status="unlinked" />, caption: `No ilustra ningún documento · versión actual ${revision}` };
  if (!PINS.has(docId.split('-')[0]!)) return undefined;
  const section = sectionAnchor ? sectionName(sectionAnchor) : null;
  if (approval === null) {
    return { badges: <StatusBadge kind="designDelivery" status="unapproved" />, caption: [docId, section && `sección ${section}`, `versión actual ${revision}`].filter(Boolean).join(' · ') };
  }
  const changed = revision > approval.revision;
  return {
    badges: (
      <>
        <StatusBadge kind="designDelivery" status="approved" version={approval.revision} />
        {changed ? <StatusBadge kind="designDelivery" status="changed" /> : null}
      </>
    ),
    caption: changed
      ? `Aprobada ${approval.revision} · actual ${revision} · quien construye lee la ${approval.revision}`
      : [docId, section, `aprobada el ${formatShortDate(approval.approvedAt)} por ${approval.approvedByName}`].filter(Boolean).join(' · '),
  };
}

/** Said over the approved version while it is being looked at. */
export function approvedCaption({ docId, approval }: DesignProject): string {
  if (!docId || !approval) return '';
  const system = approval.designSystem ? `${approval.designSystem}, ` : '';
  return `${docId} v${approval.documentVersion} · ${system}con los colores de ese día`;
}
