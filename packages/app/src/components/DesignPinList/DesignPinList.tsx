/**
 * The designs a publication or an approval fixes, one line each (SDD-168; canvas `Construir-Entrega*.dc.html`):
 * the same list in the chat's card and in the editor's review.
 */
import type { ReactElement } from 'react';
import type { DesignPinCandidate } from '@prdm/contracts';
import { sectionName } from '../../lib/section-name.js';
import styles from './DesignPinList.module.css';
import { cardMessages } from '../cards.messages.js';

function detail({ generating, revision, screens, sectionAnchor, designSystem }: DesignPinCandidate): string {
  const t = cardMessages();
  if (generating) return t.generatingPin(revision + 1, revision);
  const parts = [t.screens(screens)];
  if (sectionAnchor) parts.push(t.section(sectionName(sectionAnchor)));
  if (designSystem) parts.push(t.designSystem(designSystem));
  return parts.join(' · ');
}

export function DesignPinList({ designs }: { readonly designs: readonly DesignPinCandidate[] }): ReactElement {
  return (
    <ul className={styles.list}>
      {designs.map((design) => (
        <li key={design.designId} className={styles.item}>
          <b>{cardMessages().titleVersion(design.title, design.revision)}</b>
          <span className={styles.detail}>{detail(design)}</span>
        </li>
      ))}
    </ul>
  );
}
