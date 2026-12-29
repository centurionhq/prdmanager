/**
 * The designs a publication or an approval fixes, one line each (SDD-168; canvas `Construir-Entrega*.dc.html`):
 * the same list in the chat's card and in the editor's review.
 */
import type { ReactElement } from 'react';
import type { DesignPinCandidate } from '@prdm/contracts';
import { sectionName } from '../../lib/section-name.js';
import styles from './DesignPinList.module.css';

function detail({ generating, revision, screens, sectionAnchor, designSystem }: DesignPinCandidate): string {
  if (generating) return `Se está generando la ${revision + 1}: se fija la ${revision}, la última terminada`;
  const parts = [screens === 1 ? '1 pantalla' : `${screens} pantallas`];
  if (sectionAnchor) parts.push(`sección ${sectionName(sectionAnchor)}`);
  if (designSystem) parts.push(`design system ${designSystem}`);
  return parts.join(' · ');
}

export function DesignPinList({ designs }: { readonly designs: readonly DesignPinCandidate[] }): ReactElement {
  return (
    <ul className={styles.list}>
      {designs.map((design) => (
        <li key={design.designId} className={styles.item}>
          <b>{`${design.title} · versión ${design.revision}`}</b>
          <span className={styles.detail}>{detail(design)}</span>
        </li>
      ))}
    </ul>
  );
}
