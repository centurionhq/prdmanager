/** The "Cerrar feature" confirmation: the closure checks, and the audited way past them for an admin. */
import { useState, type ReactElement } from 'react';
import type { ForceCloseBypassableCheckDto } from '@prdm/contracts';
import { FORCE_CLOSE_BYPASSABLE_CHECKS } from '@prdm/contracts';
import type { ClosureCheck, ClosureReadiness } from '@prdm/core';
import { closeFeature, forceCloseFeature, getClosureReadiness, type ForceCloseFeatureInput } from '../../api/client.js';
import { errorMessage } from '../../api/error-message.js';
import { arbolMessages } from '../../routes/arbol/arbol.messages.js';
import { closureCheckDetail, closureCheckName } from '../../routes/arbol/closure-check-messages.js';
import { useApiMutation } from '../../api/use-api-mutation.js';
import { useApiQuery } from '../../api/use-api-query.js';
import { Button } from '../Button/Button.js';
import { ErrorState } from '../ErrorState/ErrorState.js';
import { Modal } from '../Modal/Modal.js';
import { Skeleton } from '../Skeleton/Skeleton.js';
import styles from './ClosureModal.module.css';

function CheckRow({ check, featureId }: { readonly check: ClosureCheck; readonly featureId: string }): ReactElement {
  return (
    <li className={styles.checkRow}>
      <span aria-hidden="true" className={check.ok ? styles.checkIcon : `${styles.checkIcon} ${styles.checkIconFail}`}>
        {check.ok ? '✓' : '✗'}
      </span>
      <span className={check.ok ? styles.checkDetail : `${styles.checkDetail} ${styles.checkDetailFail}`}>{closureCheckDetail(check, featureId)}</span>
    </li>
  );
}

const BYPASSABLE_CHECK_NAMES = new Set<string>(FORCE_CLOSE_BYPASSABLE_CHECKS);

interface ClosureModalProps {
  readonly open: boolean;
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly featureId: string;
  readonly featureTitle: string;
  /** SDD-031/WO-463: `can(subject, 'force_close_feature')` -- same admin-only gate the endpoint itself
   * enforces server-side; this only controls whether the escape hatch is *offered*. */
  readonly canForceClose: boolean;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}

export function ClosureModal({ open, orgSlug, projectSlug, featureId, featureTitle, canForceClose, onClose, onClosed }: ClosureModalProps): ReactElement {
  const t = arbolMessages();
  const [forceReason, setForceReason] = useState('');
  const readinessQuery = useApiQuery<ClosureReadiness | null>(
    open ? `closure-readiness:${orgSlug}:${projectSlug}:${featureId}` : 'closure-readiness:none',
    () => (open ? getClosureReadiness(orgSlug, projectSlug, featureId) : Promise.resolve(null)),
    [orgSlug, projectSlug, featureId, open],
    (data) => data === null,
  );
  const mutation = useApiMutation(() => closeFeature(orgSlug, projectSlug, featureId));
  const forceMutation = useApiMutation((input: ForceCloseFeatureInput) => forceCloseFeature(orgSlug, projectSlug, featureId, input));

  async function handleConfirm(): Promise<void> {
    await mutation.mutate(undefined);
    onClosed();
  }

  async function handleForceConfirm(bypass: readonly ForceCloseBypassableCheckDto[]): Promise<void> {
    await forceMutation.mutate({ reason: forceReason, bypass });
    onClosed();
  }

  const readiness = readinessQuery.data;
  const passCount = readiness?.checks.filter((check) => check.ok).length ?? 0;
  // Never offers to bypass `feature_exists`/`feature_approved` (absent from BYPASSABLE_CHECK_NAMES) --
  // the server rejects those regardless, so there'd be nothing honest to offer here.
  const bypassableFailing = (readiness?.checks.filter((check) => !check.ok && BYPASSABLE_CHECK_NAMES.has(check.name)).map((check) => check.name as ForceCloseBypassableCheckDto) ?? []);
  const showForceClose = canForceClose && readiness !== null && readiness !== undefined && !readiness.ready && bypassableFailing.length > 0;

  return (
    <Modal
      open={open}
      title={t.closeFeature}
      description={`${featureId} ${featureTitle}`}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t.cancel}
          </Button>
          {showForceClose ? (
            <Button type="button" variant="destructive" disabled={forceReason.trim().length === 0 || forceMutation.status === 'cargando'} onClick={() => void handleForceConfirm(bypassableFailing)}>
              {t.forceClose}
            </Button>
          ) : null}
          <Button type="button" variant="primary" disabled={!readiness?.ready || mutation.status === 'cargando'} onClick={() => void handleConfirm()}>
            {t.confirmClose}
          </Button>
        </>
      }
    >
      {readinessQuery.status === 'cargando' ? <Skeleton rows={5} /> : null}
      {readinessQuery.status === 'error' ? <ErrorState title={t.closureError} body={errorMessage(readinessQuery.error)} onRetry={readinessQuery.retry} /> : null}
      {readiness ? (
        <>
          <p className={styles.readinessSummary}>
            {t.checksPassing(passCount, readiness.checks.length)}
          </p>
          <ul className={styles.checkList}>
            {readiness.checks.map((check) => (
              <CheckRow key={check.name} check={check} featureId={featureId} />
            ))}
          </ul>
          {mutation.status === 'error' ? <p role="alert">{errorMessage(mutation.error)}</p> : null}
          {showForceClose ? (
            <div className={styles.forceCloseSection}>
              <p className={styles.forceCloseWarning}>
                {t.forceWarning(bypassableFailing.map(closureCheckName).join(', '))}
              </p>
              <label htmlFor="force-close-reason" className={styles.readinessSummary}>
                {t.reason}
              </label>
              <textarea
                id="force-close-reason"
                className={styles.reasonInput}
                value={forceReason}
                onChange={(event) => setForceReason(event.target.value)}
                rows={3}
              />
              {forceMutation.status === 'error' ? <p role="alert">{errorMessage(forceMutation.error)}</p> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
