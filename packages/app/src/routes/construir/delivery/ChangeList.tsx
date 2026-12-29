/** What differs between the approved version and the current one, in words. */
import type { ReactElement } from 'react';
import type { DesignApprovalCompare } from '@prdm/contracts';
import styles from './delivery.module.css';

const SAID: Readonly<Record<DesignApprovalCompare['screens'][number]['change'], (approved: number) => [string, string]>> = {
  modified: (approved) => ['modificada', `Cambió respecto de la versión ${approved}`],
  added: (approved) => ['agregada', `No estaba en la versión ${approved}`],
  removed: (approved) => ['quitada', `Estaba en la versión ${approved}`],
};

export function ChangeList({ comparison }: { readonly comparison: DesignApprovalCompare }): ReactElement {
  const { screens, approved, tokensChanged, designSystem } = comparison;
  return (
    <ul aria-label="Qué cambió" className={styles.changes} tabIndex={0}>
      {screens.map(({ path, change }) => {
        const [what, why] = SAID[change](approved);
        return (
          <li key={path}>
            <b>{`${path} · ${what}`}</b>
            <span>{why}</span>
          </li>
        );
      })}
      <li>
        <b>{tokensChanged ? 'Design system · cambiaron los tokens' : 'Design system · sin cambios de tokens'}</b>
        {designSystem ? <span>{designSystem}</span> : null}
      </li>
    </ul>
  );
}
