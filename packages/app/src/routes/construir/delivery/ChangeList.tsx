/** What differs between the approved version and the current one, in words. */
import type { ReactElement } from 'react';
import type { DesignApprovalCompare } from '@prdm/contracts';
import styles from './delivery.module.css';
import { deliveryMessages } from './delivery.messages.js';

export function ChangeList({ comparison }: { readonly comparison: DesignApprovalCompare }): ReactElement {
  const { screens, approved, tokensChanged, designSystem } = comparison;
  const t = deliveryMessages();
  return (
    <ul aria-label={t.whatChanged} className={styles.changes} tabIndex={0}>
      {screens.map(({ path, change }) => {
        const { what, why } = t.changes[change];
        return (
          <li key={path}>
            <b>{`${path} · ${what}`}</b>
            <span>{why(approved)}</span>
          </li>
        );
      })}
      <li>
        <b>{tokensChanged ? t.tokensChanged : t.tokensSame}</b>
        {designSystem ? <span>{designSystem}</span> : null}
      </li>
    </ul>
  );
}
