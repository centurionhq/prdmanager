/**
 * "Revisar antes de publicar" (SDD-013 §"Documentos", WO-357, `DocumentoRevision.dc.html`): frozen
 * frontmatter/`## Tareas` diff against the currently published version, `impacts_paths` called out, the
 * frontmatter keys that changed, and a "qué va a pasar" summary — confirming here is the only thing that
 * actually calls `onConfirm` (the real publish); closing never does.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { DESIGN_PINNING_KINDS, type DesignPinCandidate, type DocumentKind, type DocumentVersionListItem, type DocumentVersionSummary, type ValidationIssueSummary } from '@prdm/contracts';
import { getDesignPins } from '../../api/design.js';
import { getDocumentVersionDiff, listDocumentVersions } from '../../api/versions.js';
import { errorMessage } from '../../api/error-message.js';
import { diffFrontmatterKeys, extractTaskLines, summarizePublishDiff, type PublishDiffSummary } from '../../lib/publish-review.js';
import { Button } from '../Button/Button.js';
import { DesignPinList } from '../DesignPinList/DesignPinList.js';
import { Modal } from '../Modal/Modal.js';
import { documentMessages } from '../document.messages.js';
import styles from './PublishReviewModal.module.css';

export interface PublishReviewModalProps {
  readonly open: boolean;
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly docId: string;
  readonly kind: DocumentKind;
  readonly currentVersion: DocumentVersionSummary;
  readonly publishedVersionId: string | null;
  readonly validation: readonly ValidationIssueSummary[] | null;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

const GENERATES_WORK_ORDERS_KINDS: readonly DocumentKind[] = ['SDD', 'ADR'];

interface LoadedReview {
  readonly previousVersion: DocumentVersionListItem | null;
  readonly diff: PublishDiffSummary | null;
  readonly fallbackTasks: readonly string[];
  readonly frontmatterKeyChanges: ReturnType<typeof diffFrontmatterKeys>;
}

function DiffLines({ ops }: { readonly ops: readonly { type: string; line: string }[] }): ReactElement {
  return (
    <div className={styles.diffBlock}>
      {ops.map((op, index) => (
        <div key={index} className={op.type === 'added' ? styles.diffAdded : styles.diffRemoved}>
          <span aria-hidden="true">{op.type === 'added' ? '+' : '−'}</span>
          <span>{op.line}</span>
        </div>
      ))}
    </div>
  );
}

export function PublishReviewModal({
  open,
  orgSlug,
  projectSlug,
  docId,
  kind,
  currentVersion,
  publishedVersionId,
  validation,
  busy,
  onClose,
  onConfirm,
}: PublishReviewModalProps): ReactElement {
  const [review, setReview] = useState<LoadedReview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReview(null);
    setLoadError(null);

    if (!publishedVersionId) {
      setReview({ previousVersion: null, diff: null, fallbackTasks: extractTaskLines(currentVersion.renderedMarkdown), frontmatterKeyChanges: [] });
      return;
    }

    listDocumentVersions(orgSlug, projectSlug, docId, { limit: 200 })
      .then((page) => {
        const previousVersion = page.versions.find((v) => v.id === publishedVersionId) ?? null;
        if (!previousVersion || previousVersion.versionNo === currentVersion.versionNo) {
          setReview({ previousVersion, diff: null, fallbackTasks: extractTaskLines(currentVersion.renderedMarkdown), frontmatterKeyChanges: [] });
          return;
        }
        return getDocumentVersionDiff(orgSlug, projectSlug, docId, currentVersion.versionNo, previousVersion.versionNo).then((result) => {
          setReview({
            previousVersion,
            diff: summarizePublishDiff(result.diff),
            fallbackTasks: [],
            frontmatterKeyChanges: diffFrontmatterKeys(previousVersion.frontmatter, currentVersion.frontmatter),
          });
        });
      })
      .catch((err: unknown) => setLoadError(errorMessage(err)));
  }, [open, orgSlug, projectSlug, docId, publishedVersionId, currentVersion]);

  /** What publishing fixes of the designs (SDD-168 D5): said before the click, like the rest. */
  const [pins, setPins] = useState<readonly DesignPinCandidate[]>([]);
  const [pinsError, setPinsError] = useState<string | null>(null);
  useEffect(() => {
    setPins([]);
    setPinsError(null);
    if (!open || !(DESIGN_PINNING_KINDS as readonly string[]).includes(kind)) return;
    let current = true;
    getDesignPins(orgSlug, projectSlug, docId).then(
      (preview) => current && setPins(preview.designs),
      (err: unknown) => current && setPinsError(errorMessage(err)),
    );
    return () => {
      current = false;
    };
  }, [open, orgSlug, projectSlug, docId, kind]);

  const t = documentMessages().review;
  const errors = validation?.filter((issue) => issue.severity === 'error') ?? [];
  const warnings = validation?.filter((issue) => issue.severity === 'warning') ?? [];
  const newTaskCount = review?.diff?.newTaskCount ?? review?.fallbackTasks.length ?? 0;
  const generatesWorkOrders = GENERATES_WORK_ORDERS_KINDS.includes(kind);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t.title}
      description={t.description(currentVersion.versionNo)}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t.backToEdit}
          </Button>
          <Button type="button" variant="primary" disabled={busy} onClick={onConfirm}>
            {t.publishVersion(currentVersion.versionNo)}
          </Button>
        </>
      }
    >
      {loadError && (
        <p role="alert" className={styles.loadError}>
          {t.compareError(loadError)}
        </p>
      )}

      {!review && !loadError && <p className={styles.loading}>{t.calculating}</p>}

      {review && (
        <div className={styles.grid}>
          <div className={styles.main}>
            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Frontmatter</h3>
              {review.diff && review.diff.frontmatter.length > 0 ? (
                <DiffLines ops={review.diff.frontmatter} />
              ) : (
                <p className={styles.hint}>{t.noFrontmatterChanges}</p>
              )}
              {review.diff?.impactsPathsChanged && (
                <p role="alert" className={styles.impactsWarning}>
                  <strong>{t.impactsChanged}</strong> {t.impactsBody}
                </p>
              )}
            </section>

            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>{t.tasksTitle}</h3>
              {review.diff && review.diff.tasks.length > 0 ? (
                <DiffLines ops={review.diff.tasks} />
              ) : review.fallbackTasks.length > 0 ? (
                <DiffLines ops={review.fallbackTasks.map((line) => ({ type: 'added', line }))} />
              ) : (
                <p className={styles.hint}>{t.noNewTasks}</p>
              )}
              {generatesWorkOrders && (
                <p className={styles.hint}>
                  {t.newTasks(newTaskCount)}
                </p>
              )}
            </section>

            {review.frontmatterKeyChanges.length > 0 && (
              <section className={styles.section}>
                <h3 className={styles.sectionTitle}>{t.linksTitle}</h3>
                <ul className={styles.linksList}>
                  {review.frontmatterKeyChanges.map((change) => (
                    <li key={change.key} className={styles.linksItem}>
                      <code>{change.key}</code>
                      <span>
                        {change.before ?? '—'} → {change.after ?? '—'}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          <aside className={styles.aside}>
            <div className={styles.card}>
              <h3 className={styles.sectionTitle}>{t.whatHappens}</h3>
              <ul className={styles.bulletList}>
                <li>
                  {t.stateChanges} <strong>{t.published}</strong>
                </li>
                <li>
                  {t.versionFrozen(currentVersion.versionNo)} <code>{t.publishReason}</code>
                </li>
                {generatesWorkOrders && (
                  <li>
                    {t.ordersGenerated(newTaskCount)}
                  </li>
                )}
                <li>{t.developersSee}</li>
              </ul>
            </div>

            {pinsError && (
              <p role="alert" className={styles.loadError}>
                {t.pinsError(pinsError)}
              </p>
            )}
            {pins.length > 0 && (
              <div className={styles.card}>
                <h3 className={styles.sectionTitle}>{t.pinsTitle(pins.length)}</h3>
                <DesignPinList designs={pins} />
                <p className={styles.hint}>{t.pinsHint}</p>
              </div>
            )}

            <div className={styles.card}>
              <h3 className={styles.sectionTitle}>{documentMessages().validation.title}</h3>
              {errors.length === 0 && warnings.length === 0 ? (
                <p className={styles.ok}>{t.noIssues}</p>
              ) : (
                <p className={errors.length > 0 ? styles.validationError : styles.ok}>
                  {t.issueCounts(errors.length, warnings.length)}
                </p>
              )}
            </div>
          </aside>
        </div>
      )}
    </Modal>
  );
}
