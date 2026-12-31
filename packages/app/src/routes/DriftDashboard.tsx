/**
 * `/o/:orgSlug/p/:projectSlug/drift` (SDD-013 §"Shell y router", WO-361): the code-report-backed drift
 * view — reporte oficial de la rama por defecto, vistas previas por rama, historial completo y el
 * detalle de un reporte (`getDriftReportDetail`), con "Reconocer drift" (`acknowledgeDrift`). Ported
 * from the old graph/`getDriftDashboard`-only screen to also drive `getDriftIssues` (SDD-012, WO-340),
 * the same feature/blueprint/station-attributed issues `Drift.dc.html` shows.
 */
import { useMemo, useState, type ReactElement } from 'react';
import { can } from '@prdm/contracts';
import { getDriftDashboard, getDriftIssues } from '../api/client.js';
import { acknowledgeDrift, authorizeForcePushOverride } from '../api/graph.js';
import { errorMessage } from '../api/error-message.js';
import { useApiQuery } from '../api/use-api-query.js';
import { Button, ErrorState, FilterChips, PageHeader, SearchField, SelectField, Severity, ShaRef, Skeleton, ToastProvider, Tooltip, useToast } from '../components/index.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { formatDateTime } from '../i18n/index.js';
import { useProjectShellContext } from './ProjectShell.js';
import { AcknowledgeModal } from './drift/AcknowledgeModal.js';
import { driftIssueMessages } from './drift/drift-issue.messages.js';
import { driftMessages } from './drift/drift.messages.js';
import { EMPTY_FILTERS, PROJECT_TARGET, acknowledgeableTargets, filterIssues, groupIssues, type DriftFilters } from './drift/drift-groups.js';
import { DriftIssuesList } from './drift/DriftIssuesList.js';
import { ForcePushOverrideModal } from './drift/ForcePushOverrideModal.js';
import { PreviewsByBranch } from './drift/PreviewsByBranch.js';
import { ReportDetailModal } from './drift/ReportDetailModal.js';
import { reportFreshness } from './drift/report-freshness.js';
import styles from './drift/Drift.module.css';

/**
 * SDD-122 D1: the force-push override is the one irreversible action in this header. The label says the risk
 * class up front; its `title` (`forcePushRisk`) says the consequence the product actually has
 * (`force-push-overrides-repository.ts`): one specific head_sha is authorized, the baseline moves to it and
 * the authorization is consumed once.
 */

function isActivationKey(key: string): boolean {
  return key === 'Enter' || key === ' ' || key === 'Spacebar';
}

/**
 * SDD-111 A5: what was acknowledged and what the server says is left. No «Deshacer» — the drift history is the
 * record. Without the server's report the sentence stops after the scope instead of inventing a remainder.
 */
function acknowledgedMessage(target: string, count: number | null, remaining: number | null): string {
  return driftMessages().acknowledged(target === PROJECT_TARGET ? null : target, count, remaining);
}

/** The history row is a click target of its own, and its commit cell now holds a copy button and a link
 * (WO-635): acting on those must not also open the report detail. */
function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('a, button') !== null;
}

function DriftContent(): ReactElement {
  const t = driftMessages();
  const { orgSlug, projectSlug, project, subject } = useProjectShellContext();
  useDocumentTitle('Drift');
  const { show } = useToast();
  // The commit links are the project's own repository or nothing at all: a guessed URL would be a broken link.
  const repository = project.settings.github_repository;

  const dashboardQuery = useApiQuery(`drift-dashboard:${orgSlug}:${projectSlug}`, () => getDriftDashboard(orgSlug, projectSlug), [orgSlug, projectSlug]);
  const issuesQuery = useApiQuery(`drift-issues:${orgSlug}:${projectSlug}`, () => getDriftIssues(orgSlug, projectSlug), [orgSlug, projectSlug]);

  const [ackOpen, setAckOpen] = useState(false);
  const [ackInitialTarget, setAckInitialTarget] = useState<string | undefined>(undefined);
  const [ackPendingTarget, setAckPendingTarget] = useState<string | null>(null);
  const [ackSubmitting, setAckSubmitting] = useState(false);
  const [reportId, setReportId] = useState<string | undefined>(undefined);
  const [forcePushOpen, setForcePushOpen] = useState(false);
  const [forcePushSubmitting, setForcePushSubmitting] = useState(false);
  const [refreshingReport, setRefreshingReport] = useState(false);
  const [filters, setFilters] = useState<DriftFilters>(EMPTY_FILTERS);
  const issues = issuesQuery.data ?? [];
  const filtered = useMemo(() => filterIssues(issues, filters), [issues, filters]);

  if (dashboardQuery.status === 'cargando' || issuesQuery.status === 'cargando') return <Skeleton rows={6} />;
  if (dashboardQuery.status === 'error') {
    return <ErrorState title={t.loadFailed} body={errorMessage(dashboardQuery.error)} onRetry={dashboardQuery.retry} />;
  }
  if (issuesQuery.status === 'error') {
    return <ErrorState title={t.issuesLoadFailed} body={errorMessage(issuesQuery.error)} onRetry={issuesQuery.retry} />;
  }

  const dashboard = dashboardQuery.data ?? { official: null, previews: [], history: [] };
  const official = dashboard.official;
  const freshness = official ? reportFreshness(official.createdAt) : null;
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length;
  const targets = acknowledgeableTargets(issues);
  const canAcknowledge = can(subject, 'acknowledge_drift');
  const hasActiveFilters =
    filters.severity !== 'all' || filters.kind !== 'all' || filters.blueprintId !== 'all' || filters.query.trim() !== '';

  /** The header opens the default; a row or a subgroup opens the same modal on its own document (SDD-111 D3). */
  function openAcknowledge(target?: string): void {
    setAckInitialTarget(target);
    setAckOpen(true);
  }

  /**
   * SDD-111 A5: the toast reports what the server answered. `report.issues.length` is the project's remaining
   * debt after the acknowledge; it is read defensively because the API client casts the body instead of
   * validating it, and a server one deploy behind would not send `issues` at all.
   */
  async function handleAcknowledge(target: string): Promise<void> {
    const chosen = targets.find((option) => option.value === target);
    setAckSubmitting(true);
    setAckPendingTarget(target);
    try {
      const response = await acknowledgeDrift(orgSlug, projectSlug, target);
      const remaining = Array.isArray(response?.report?.issues) ? response.report.issues.length : null;
      setAckOpen(false);
      show(acknowledgedMessage(target, chosen?.count ?? null, remaining), { tone: 'success' });
      dashboardQuery.retry();
      issuesQuery.retry();
    } catch (err) {
      show(errorMessage(err));
    } finally {
      setAckSubmitting(false);
      setAckPendingTarget(null);
    }
  }

  async function handleForcePushOverride(headSha: string): Promise<void> {
    setForcePushSubmitting(true);
    try {
      await authorizeForcePushOverride(orgSlug, projectSlug, headSha);
      setForcePushOpen(false);
      show(t.forcePushAuthorized, { tone: 'success' });
    } catch (err) {
      show(errorMessage(err));
    } finally {
      setForcePushSubmitting(false);
    }
  }

  /**
   * Re-reads the last CI report. It never asks CI for a new run — it only reads what CI already pushed, so no
   * report timestamp on screen comes from this action (SDD-069 D1: a refetch does not rejuvenate a report).
   * `retry()` alone cannot be awaited (SDD-013's hook bumps a tick and returns void), so the handler awaits the
   * same two reads to keep the button disabled until the data is actually back, then re-runs both queries so
   * the visible data and the session cache come from the hook's own cycle.
   */
  async function handleRefreshReport(): Promise<void> {
    setRefreshingReport(true);
    try {
      await Promise.all([getDriftDashboard(orgSlug, projectSlug), getDriftIssues(orgSlug, projectSlug)]);
      dashboardQuery.retry();
      issuesQuery.retry();
      show(t.reportReread, { tone: 'success' });
    } catch (err) {
      show(errorMessage(err));
    } finally {
      setRefreshingReport(false);
    }
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Drift"
        subtitle={
          official && freshness ? (
            <>
              {t.officialReportOf} <span className="id">{official.branch ?? t.unknownBranch}</span> · commit{' '}
              <ShaRef sha={official.headSha} repository={repository} /> ·{' '}
              <Tooltip text={freshness.absolute}>
                <span>{freshness.relative}</span>
              </Tooltip>
            </>
          ) : (
            t.noOfficialReport
          )
        }
        actions={
          <div className={styles.headerActions}>
            <Button
              type="button"
              variant="secondary"
              disabled={refreshingReport}
              title={t.refreshTitle}
              aria-label={t.refreshTitle}
              onClick={() => void handleRefreshReport()}
            >
              {t.refreshReport}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!can(subject, 'manage_ci_tokens')}
              title={can(subject, 'manage_ci_tokens') ? t.forcePushRisk : t.requiresAdmin}
              onClick={() => setForcePushOpen(true)}
            >
              {t.authorizeForcePushDestructive}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!canAcknowledge}
              title={canAcknowledge ? undefined : t.requiresAdmin}
              onClick={() => openAcknowledge()}
            >
              {t.acknowledgeDrift}
            </Button>
          </div>
        }
      />

      {!official ? (
        <div className={styles.awaitingOfficial}>
          <Severity severity="warning" />
          <span>{t.awaitingFirstReport}</span>
        </div>
      ) : null}

      {official && freshness?.stale ? (
        <div className={styles.awaitingOfficial}>
          <Severity severity="warning" />
          <span>
            {t.staleReport(freshness.days, freshness.absolute, official.branch ?? t.unknownBranch)}
          </span>
        </div>
      ) : null}

      <section className={styles.summary} aria-label={t.summaryLabel}>
        <button
          type="button"
          aria-pressed={filters.severity === 'error'}
          className={[styles.summaryItem, styles.kpiButton, filters.severity === 'error' ? styles.kpiSelected : null].filter(Boolean).join(' ')}
          onClick={() => setFilters((f) => ({ ...f, severity: f.severity === 'error' ? 'all' : 'error' }))}
        >
          <div className={styles.summaryHeadline}>
            <span className={`${styles.summaryDot} ${styles.dotError}`} aria-hidden="true" />
            <span className={styles.summaryCount}>{errorCount}</span>
            <span className={styles.summaryUnit}>{t.errorsUnit}</span>
          </div>
        </button>
        <button
          type="button"
          aria-pressed={filters.severity === 'warning'}
          className={[styles.summaryItem, styles.kpiButton, filters.severity === 'warning' ? `${styles.kpiSelected} ${styles.kpiSelectedWarning}` : null]
            .filter(Boolean)
            .join(' ')}
          onClick={() => setFilters((f) => ({ ...f, severity: f.severity === 'warning' ? 'all' : 'warning' }))}
        >
          <div className={styles.summaryHeadline}>
            <span className={`${styles.summaryDot} ${styles.dotWarning}`} aria-hidden="true" />
            <span className={styles.summaryCount}>{warningCount}</span>
            <span className={styles.summaryUnit}>{t.warningsUnit}</span>
          </div>
        </button>
      </section>

      <div className={styles.columns}>
        <div>
          <h2 className={styles.sectionTitle}>{t.issuesTitle}</h2>
          <p className={styles.legend}>
            {t.legendStart}
            <Tooltip text={driftIssueMessages().blueprintTip}><span>{t.legendBlueprint}</span></Tooltip>
            {t.legendOpen}
            <Tooltip text={driftIssueMessages().blueprintTip}><span className="id">SDD-00N</span></Tooltip>
            {t.legendMiddle}
            <Tooltip text={t.reasonLegendTip}><span>{t.legendReason}</span></Tooltip>
            {t.legendEnd}
          </p>
          <div className={styles.filters} role="group" aria-label={t.filtersLabel}>
            <div className={styles.filterControls}>
              <FilterChips
                label={t.severity}
                value={filters.severity}
                onChange={(severity) => setFilters((f) => ({ ...f, severity: severity as DriftFilters['severity'] }))}
                options={[
                  { value: 'all', label: t.all, count: issues.length },
                  { value: 'error', label: t.errors, count: errorCount },
                  { value: 'warning', label: t.warnings, count: warningCount },
                ]}
              />
              <FilterChips
                label={t.type}
                value={filters.kind}
                onChange={(kind) => setFilters((f) => ({ ...f, kind }))}
                options={[
                  { value: 'all', label: t.all, count: issues.length },
                  ...groupIssues(issues).map((g) => ({
                    value: g.kind,
                    label: g.label,
                    count: g.subgroups.reduce((n, s) => n + s.issues.length, 0),
                  })),
                ]}
              />
              <SelectField
                label={t.blueprint}
                value={filters.blueprintId}
                onChange={(blueprintId) => setFilters((f) => ({ ...f, blueprintId }))}
                options={[
                  { value: 'all', label: t.allBlueprints },
                  // The filter stays a facet of `blueprintId`, so it lists blueprints only — an acknowledge
                  // target can also be a bare document id (SDD-111 D2), which does not belong in this control.
                  ...Array.from(new Set(issues.map((issue) => issue.blueprintId).filter((id): id is string => Boolean(id)))).map(
                    (id) => ({ value: id, label: id }),
                  ),
                ]}
              />
              <SearchField
                label={t.searchLabel}
                value={filters.query}
                placeholder={t.searchPlaceholder}
                onChange={(query) => setFilters((f) => ({ ...f, query }))}
              />
            </div>
            <div className={styles.filterFooter}>
              <span className={styles.filterSummary}>
                {t.filterSummary(filtered.length, issues.length)}
              </span>
              {hasActiveFilters ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>
                  {t.clearFilters}
                </Button>
              ) : null}
            </div>
          </div>
          <div className={styles.issuesList} role="region" aria-label={t.issuesRegion}>
            <DriftIssuesList
              issues={filtered}
              ackTargets={targets}
              canAcknowledge={canAcknowledge}
              acknowledging={ackPendingTarget}
              onAcknowledgeRequest={openAcknowledge}
            />
          </div>
        </div>

        <div className={styles.sidebar}>
          <PreviewsByBranch
            previews={dashboard.previews}
            official={dashboard.official}
            defaultBranch={project.settings.default_branch}
            githubRepository={project.settings.github_repository}
            onOpenReport={setReportId}
          />

          <div>
            <h2 className={styles.sectionTitle}>{t.history}</h2>
            {dashboard.history.length === 0 ? (
              <p>{t.noHistory}</p>
            ) : (
              <table className={styles.historyTable}>
                <caption className="visually-hidden">{t.historyCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={styles.historyHeaderCell}>
                      {t.date}
                    </th>
                    <th scope="col" className={styles.historyHeaderCell}>
                      {t.commit}
                    </th>
                    <th scope="col" className={styles.historyHeaderCell}>
                      {t.token}
                    </th>
                    <th scope="col" className={`${styles.historyHeaderCell} ${styles.historyHeaderCellEnd}`}>
                      {t.issuesTitle}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {dashboard.history.map((report) => (
                    <tr
                      key={report.id}
                      className={styles.historyRow}
                      tabIndex={0}
                      onClick={(event) => {
                        if (isInteractiveTarget(event.target)) return;
                        setReportId(report.id);
                      }}
                      onKeyDown={(event) => {
                        if (!isActivationKey(event.key) || isInteractiveTarget(event.target)) return;
                        event.preventDefault();
                        setReportId(report.id);
                      }}
                    >
                      <td className={styles.historyCell}>{formatDateTime(report.createdAt, { timeZone: 'UTC' })}</td>
                      <td className={styles.historyCell}>
                        <ShaRef sha={report.headSha} repository={repository} />
                      </td>
                      <td className={styles.historyCell}>{report.tokenName}</td>
                      <td className={`${styles.historyCell} ${styles.historyCellEnd}`}>{report.issueCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      <AcknowledgeModal
        open={ackOpen}
        targets={targets}
        initialTarget={ackInitialTarget}
        commitSha={official?.headSha ?? null}
        repository={repository}
        submitting={ackSubmitting}
        onClose={() => setAckOpen(false)}
        onConfirm={(target) => void handleAcknowledge(target)}
      />
      <ReportDetailModal
        orgSlug={orgSlug}
        projectSlug={projectSlug}
        reportId={reportId}
        githubRepository={project.settings.github_repository}
        onClose={() => setReportId(undefined)}
      />
      <ForcePushOverrideModal
        open={forcePushOpen}
        submitting={forcePushSubmitting}
        onClose={() => setForcePushOpen(false)}
        onConfirm={(headSha) => void handleForcePushOverride(headSha)}
      />
    </div>
  );
}

export function DriftDashboard(): ReactElement {
  return (
    <ToastProvider>
      <DriftContent />
    </ToastProvider>
  );
}
