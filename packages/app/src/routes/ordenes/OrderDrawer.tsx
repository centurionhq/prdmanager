/**
 * `/o/:orgSlug/p/:projectSlug/ordenes` (SDD-013 §"Shell y router", WO-360): one work order's real
 * context (`getWorkOrderContext`) in a `Drawer`, plus "Tomar orden" (`claimWorkOrder`) and "Completar"
 * (`completeWorkOrder`) — matching `Ordenes.dc.html`'s "Resumen del importador" aside.
 */
import { useEffect, useState, type ReactElement } from 'react';
import type { ArchiveWorkOrderInput, WorkOrderContextDto } from '@prdm/contracts';
import type { WorkOrderSummary } from '@prdm/core';
import { ApiClientError, archiveWorkOrder, claimWorkOrder, completeWorkOrder, getProfile, getWorkOrderContext } from '../../api/client.js';
import { useApiQuery } from '../../api/use-api-query.js';
import { errorMessage } from '../../api/error-message.js';
import { Button, Drawer, ErrorState, IdTag, Severity, Skeleton, StatusBadge, useToast } from '../../components/index.js';
import { ArchiveOrderModal } from './ArchiveOrderModal.js';
import { CancellationSection } from './CancellationSection.js';
import { ClaimOrderModal } from './ClaimOrderModal.js';
import { CompleteOrderModal } from './CompleteOrderModal.js';
import { asWorkOrderStatus } from './ordenes-filters.js';
import styles from './OrderDrawer.module.css';

export interface OrderDrawerProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly workOrderId: string;
  readonly onClose: () => void;
  /** Refreshes the list behind the drawer. The updated summary isn't always available (archiving
   * answers with archive metadata, not a summary), so callers that only need to refetch can ignore it. */
  readonly onChanged: (next?: WorkOrderSummary) => void;
}

/** `commit_not_verified_by_ci` is what the same rejection was called before FR-087. */
const COMMIT_REJECTION_CODES: ReadonlySet<string> = new Set(['commit_rejected', 'commit_not_verified_by_ci']);

function commitRejectedMessage(workOrderId: string): string {
  return `El servidor rechazó ese commit. Su mensaje tiene que llevar el trailer Refs: ${workOrderId}; si el servidor todavía no lo conoce, pegá el SHA completo de 40 caracteres.`;
}

export function OrderDrawer({ orgSlug, projectSlug, workOrderId, onClose, onChanged }: OrderDrawerProps): ReactElement {
  const { show } = useToast();
  const [context, setContext] = useState<WorkOrderContextDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const profileQuery = useApiQuery('profile', () => getProfile(), []);
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);

  function load(): void {
    setContext(null);
    setLoadError(null);
    getWorkOrderContext(orgSlug, projectSlug, workOrderId)
      .then(setContext)
      .catch((err: unknown) => setLoadError(errorMessage(err)));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `load` closes over its own deps only.
  }, [orgSlug, projectSlug, workOrderId]);

  async function handleClaim(assignee: string): Promise<void> {
    setClaiming(true);
    setClaimError(null);
    try {
      const result = await claimWorkOrder(orgSlug, projectSlug, workOrderId, assignee);
      setClaimOpen(false);
      onChanged();
      show(`Orden tomada: asignada a ${result.assignedTo}`, { tone: 'success' });
      load();
    } catch (err) {
      setClaimError(errorMessage(err));
    } finally {
      setClaiming(false);
    }
  }

  async function handleComplete(commitSha: string): Promise<void> {
    setCompleting(true);
    setCompleteError(null);
    try {
      await completeWorkOrder(orgSlug, projectSlug, workOrderId, commitSha);
      onChanged();
      setCompleteOpen(false);
      show('Orden completada', { tone: 'success' });
      load();
    } catch (err) {
      const rejected = err instanceof ApiClientError && COMMIT_REJECTION_CODES.has(err.code);
      setCompleteError(rejected ? commitRejectedMessage(workOrderId) : errorMessage(err));
    } finally {
      setCompleting(false);
    }
  }

  async function handleArchive(input: ArchiveWorkOrderInput): Promise<void> {
    setArchiving(true);
    setArchiveError(null);
    try {
      await archiveWorkOrder(orgSlug, projectSlug, workOrderId, input);
      setArchiveOpen(false);
      onChanged();
      show('Orden cancelada', { tone: 'success' });
      load();
    } catch (err) {
      // No silent hiding: whatever the server answered (missing `archive_work_order`, a lifecycle
      // refusal, ...) is what the user reads.
      setArchiveError(errorMessage(err));
    } finally {
      setArchiving(false);
    }
  }

  const status = context ? asWorkOrderStatus(context.workOrder.status) : undefined;
  const canClaim = context?.workOrder.status === 'pending';
  const canComplete = context?.workOrder.status === 'in_progress' || context?.workOrder.status === 'out_of_sync';
  // The only statuses `@prdm/core`'s `archiveWorkOrder` accepts (lifecycle.ts): never `done`/`archived`.
  const canArchive = canClaim || canComplete;

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        title={context?.workOrder.title ?? workOrderId}
        footer={
          context ? (
            <div className={styles.footer}>
              {canClaim ? (
                <Button type="button" variant="primary" onClick={() => setClaimOpen(true)}>
                  Tomar orden
                </Button>
              ) : null}
              {canComplete ? (
                <Button type="button" variant="primary" onClick={() => setCompleteOpen(true)}>
                  Completar
                </Button>
              ) : null}
              {canArchive ? (
                <Button type="button" variant="secondary" onClick={() => setArchiveOpen(true)}>
                  Cancelar orden
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      >
        {loadError ? <ErrorState title="No pudimos cargar la orden" body={loadError} onRetry={load} /> : null}
        {!context && !loadError ? <Skeleton rows={4} /> : null}
        {context ? (
          <div className={styles.body}>
            <div className={styles.idLine}>
              <IdTag id={context.workOrder.id} />
              {context.blueprints.map((blueprint) => (
                <IdTag key={blueprint.id} id={blueprint.id} />
              ))}
            </div>

            <div className={styles.statusLine}>
              {status ? <StatusBadge kind="workOrder" status={status} /> : null}
              {status === 'done' && context.workOrder.commitEvidence ? (
                <StatusBadge kind="commitEvidence" status={context.workOrder.commitEvidence} />
              ) : null}
              <span className={styles.assignee}>
                {context.workOrder.assignedTo ? (
                  <>
                    Asignada a <span className="id">{context.workOrder.assignedTo}</span>
                  </>
                ) : (
                  'Sin asignar'
                )}
              </span>
            </div>

            {context.drift.length > 0 ? (
              <div className={styles.driftBox}>
                <Severity severity="error" />
                <span>Esta orden quedó fuera de sincronía: revisá los criterios antes de retomarla.</span>
              </div>
            ) : null}

            {status === 'archived' ? <CancellationSection workOrder={context.workOrder} /> : null}

            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Objetivo</h3>
              <p className={styles.objective}>{context.workOrder.body}</p>
            </section>

            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Criterios de aceptación</h3>
              {context.workOrder.acceptanceCriteria.length === 0 ? (
                <p className={styles.empty}>Esta orden no tiene criterios de aceptación explícitos.</p>
              ) : (
                <ul className={styles.criteria}>
                  {context.workOrder.acceptanceCriteria.map((criterion) => (
                    <li key={criterion}>{criterion}</li>
                  ))}
                </ul>
              )}
            </section>

            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Código gobernado</h3>
              {context.code.length === 0 ? (
                <p className={styles.empty}>Todavía no hay código gobernado para esta orden.</p>
              ) : (
                <ul className={styles.paths}>
                  {context.code.map((ref) => (
                    <li key={ref.key} className={styles.pathRow}>
                      <span className={`id ${styles.pathText}`}>{ref.path}</span>
                      <span className={[styles.pathStatus, ref.status === 'out_of_sync' ? styles.pathOutOfSync : styles.pathSynced].join(' ')}>
                        {ref.status === 'out_of_sync' ? 'Fuera de sincronía' : 'Sincronizado'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Commits</h3>
              {context.commits.length === 0 ? (
                <p className={styles.empty}>Todavía no hay commits para esta orden.</p>
              ) : (
                <ul className={styles.commits}>
                  {context.commits.map((commit) => (
                    <li key={commit.sha} className={styles.commitRow}>
                      <span className="id">{commit.sha.slice(0, 12)}</span>
                      <span>{commit.subject}</span>
                      <span className={styles.commitMeta}>
                        <span className="id">{commit.author}</span> · {commit.date}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}
      </Drawer>

      <ClaimOrderModal
        open={claimOpen}
        workOrderId={workOrderId}
        handle={profileQuery.data?.handle ?? null}
        submitting={claiming}
        error={claimError}
        onClose={() => {
          setClaimOpen(false);
          setClaimError(null);
        }}
        onConfirm={(assignee) => void handleClaim(assignee)}
      />

      <CompleteOrderModal
        open={completeOpen}
        workOrderId={workOrderId}
        submitting={completing}
        error={completeError}
        onClose={() => {
          setCompleteOpen(false);
          setCompleteError(null);
        }}
        onConfirm={(sha) => void handleComplete(sha)}
      />

      <ArchiveOrderModal
        open={archiveOpen}
        workOrderId={workOrderId}
        submitting={archiving}
        error={archiveError}
        onClose={() => {
          setArchiveOpen(false);
          setArchiveError(null);
        }}
        onConfirm={(input) => void handleArchive(input)}
      />
    </>
  );
}
