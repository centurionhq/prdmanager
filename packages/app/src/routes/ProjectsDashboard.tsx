/**
 * `/o/:orgSlug` index route (Centurion Factory "Proyectos", SDD-012/SDD-013, WO-353): every project the
 * caller can see in this org, from `getProjectsOverview` — richer than the old `listProjects`-backed
 * grid (line status, drift, orders in progress, role, last activity). See canvas/Proyectos.dc.html; the
 * top bar itself is `OrgShell`'s own header, unchanged by this WO.
 */
import { useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactElement } from 'react';
import { Link } from 'react-router';
import { ChevronDown } from 'lucide-react';
import {
  PROJECT_ROLES,
  PROJECT_SLUG_PATTERN,
  STATIONS,
  can,
  projectNameSchema,
  projectSlugSchema,
  type CreateProjectInput,
  type ProjectOverviewDto,
  type PermissionSubject,
  type ProjectRole,
  type Station,
} from '@prdm/contracts';
import { archiveProject, createProject, getProjectsOverview, unarchiveProject } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiMutation } from '../api/use-api-mutation.js';
import { useApiQuery } from '../api/use-api-query.js';
import { isOrgAdmin } from '../auth/org-role.js';
import { projectRoleLabel } from '../lib/role-labels.js';
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FilterChips,
  Modal,
  PageHeader,
  SearchField,
  Skeleton,
  ToastProvider,
  useToast,
  type DataTableColumn,
} from '../components/index.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { filterItems, searchItems, sortItems, type SortState } from '../lib/filter-sort.js';
import { reportFreshness, REPORT_STALE_AFTER_DAYS } from './drift/report-freshness.js';
import { useOrgShellContext } from './OrgShell.js';
import styles from './ProjectsDashboard.module.css';
import { localeTag } from '../i18n/index.js';
import { dashboardMessages } from './projects-dashboard.messages.js';

type ProjectFilter = 'active' | 'archived' | 'all';
type LineFilter = 'all' | 'stopped' | 'drift' | 'awaiting';

function stationPosition(station: Station): number {
  return STATIONS.indexOf(station) + 1;
}

/**
 * The stage a line can claim to have reached, as a 1-based position in `STATIONS` (`0`: it never advanced).
 *
 * FB-237 / SDD-101 D3: a stopped line cannot have reached a station past its stop. Capping the reached stage
 * at the one right before the andon is what stops the cell from saying "Llegó a Entregado, detenida en Diseño
 * técnico" — two facts that contradict each other. Pure and parameter-in only, so its own test walks every
 * edge (first station, stop ahead of the furthest stage, no andon).
 */
export function reachedPosition(project: Pick<ProjectOverviewDto, 'furthestStation' | 'andonStation'>): number {
  const furthest = stationPosition(project.furthestStation);
  if (!project.andonStation) return furthest;
  return Math.min(furthest, stationPosition(project.andonStation) - 1);
}

/** FB-237 / SDD-101 D3: the line sentence names the stage it reached *and* where it stopped, never two
 * contradictory stages. Approved copy: "Llegó a <estación anterior>, detenida en <parada>". */
export function lineLabel(project: Pick<ProjectOverviewDto, 'furthestStation' | 'andonStation'>): string {
  const reached = reachedPosition(project);
  const t = dashboardMessages();
  if (!project.andonStation) return t.reaches(t.station[project.furthestStation]);
  const stoppedAt = t.station[project.andonStation];
  const reachedStation = STATIONS[reached - 1];
  if (!reachedStation) return t.stoppedAt(stoppedAt);
  return t.reachedAndStopped(t.station[reachedStation], stoppedAt);
}

/** SDD-101 D4: the age of the evidence that flagged the stop, never an invented stop date — the graph does
 * not store when the line stopped, so the cell says how old the report behind the number is. */
function lineEvidence(project: ProjectOverviewDto): string {
  const t = dashboardMessages();
  return project.lastReportAt ? t.lastReport(reportFreshness(project.lastReportAt).relative) : t.noReport;
}

function segmentLabel(station: Station, position: number, reached: number, andonAt: number): string {
  const t = dashboardMessages();
  const name = t.station[station];
  if (position === andonAt) return t.segmentStopped(name);
  return position <= reached ? t.segmentReached(name) : t.segmentPending(name);
}

function segmentClass(position: number, reached: number, andonAt: number): string {
  if (position === andonAt) return `${styles.segment} ${styles.segmentStopped}`;
  return position <= reached ? `${styles.segment} ${styles.segmentReached}` : styles.segment!;
}

function LineStatus({ project, orgSlug }: { readonly project: ProjectOverviewDto; readonly orgSlug: string }): ReactElement {
  const reached = reachedPosition(project);
  const andonAt = project.andonStation ? stationPosition(project.andonStation) : 0;

  const text = <span className={styles.lineText}>{lineLabel(project)}</span>;
  const segments = (
    <span className={styles.segments}>
      {STATIONS.map((station, index) => {
        const position = index + 1;
        return <span key={station} role="img" aria-label={segmentLabel(station, position, reached, andonAt)} className={segmentClass(position, reached, andonAt)} />;
      })}
    </span>
  );

  // FB-240 / SDD-101 D2: with an andon the cell is the way to the blocker, the same `drift?feature=` destination
  // the Planta already uses. Without one it stays plain text — there is nothing to unblock.
  const feature = project.andonFeature;
  if (!feature) {
    return (
      <span className={styles.lineCell}>
        {text}
        {segments}
      </span>
    );
  }

  const evidence = lineEvidence(project);
  return (
    <span className={styles.lineCell}>
      <Link
        to={`/o/${orgSlug}/p/${project.slug}/drift?feature=${encodeURIComponent(feature.id)}`}
        className={styles.lineLink}
        aria-label={dashboardMessages().blockedLabel(lineLabel(project), evidence, feature.id, feature.title)}
      >
        {text}
        {segments}
        <span className={styles.lineEvidence}>
          {dashboardMessages().blockedLink(evidence)}
        </span>
      </Link>
    </span>
  );
}

type DriftTone = 'error' | 'warning' | 'awaiting' | 'stale' | 'ok';

/**
 * SDD-100 D3: the numbers in the Drift cell are only as good as the report behind them. A project whose CI
 * report never arrived and one whose report is older than `REPORT_STALE_AFTER_DAYS` are both blind — the cell
 * cannot tell whether there is drift. One threshold, the constant from `report-freshness.ts`, never a literal.
 *
 * Read defensively: the API client casts the body instead of validating it, so a server one deploy behind would
 * not send `lastReportAt` at all — a missing report is "never arrived", not a crash.
 */
export function isReportBlind(project: Pick<ProjectOverviewDto, 'awaitingFirstReport' | 'lastReportAt'>, now: number = Date.now()): boolean {
  if (project.awaitingFirstReport || !project.lastReportAt) return true;
  return reportFreshness(project.lastReportAt, now).stale;
}

/**
 * SDD-100 D3: three states for the Drift cell. Findings win over freshness — a stale report with errors still
 * has errors, and suppressing them would make the cell contradict the «Con drift» chip, which counts by
 * severity (WO-739). Without findings: no report at all (`awaiting`), an expired one (`stale`) or a usable one
 * (`ok`).
 */
export function driftTone(project: ProjectOverviewDto, now: number = Date.now()): DriftTone {
  if (project.driftErrors > 0) return 'error';
  if (project.driftWarnings > 0) return 'warning';
  if (project.awaitingFirstReport || !project.lastReportAt) return 'awaiting';
  return reportFreshness(project.lastReportAt, now).stale ? 'stale' : 'ok';
}

/** SDD-100 D3: an expired report never reads as «Sin drift» — it says how old the last one is, so the reader
 * knows the silence is a blind spot and not a clean bill of health. */
export function driftLabel(project: ProjectOverviewDto, now: number = Date.now()): string {
  const t = dashboardMessages();
  const errors = project.driftErrors > 0 ? t.errors(project.driftErrors) : null;
  const warnings = project.driftWarnings > 0 ? t.warnings(project.driftWarnings) : null;
  if (errors || warnings) return [errors, warnings].filter(Boolean).join(' · ');
  if (project.awaitingFirstReport || !project.lastReportAt) return t.awaitingFirstReport;
  const freshness = reportFreshness(project.lastReportAt, now);
  return freshness.stale ? t.reportAge(freshness.days) : t.noDrift;
}

const DRIFT_TEXT_CLASS: Record<DriftTone, string | undefined> = {
  error: styles.driftError,
  warning: styles.driftWarning,
  awaiting: styles.driftAwaiting,
  stale: styles.driftStale,
  ok: styles.driftOk,
};

const DRIFT_MARK_CLASS: Record<Exclude<DriftTone, 'awaiting'>, string | undefined> = {
  error: styles.markError,
  warning: styles.markWarning,
  stale: styles.markStale,
  ok: styles.markOk,
};

function DriftCell({ project, orgSlug }: { readonly project: ProjectOverviewDto; readonly orgSlug: string }): ReactElement {
  const tone = driftTone(project);
  const className = [styles.cellLink, DRIFT_TEXT_CLASS[tone], tone === 'awaiting' ? undefined : styles.driftStrong].filter(Boolean).join(' ');
  return (
    <Link to={`/o/${orgSlug}/p/${project.slug}/drift`} className={className}>
      {tone === 'awaiting' ? null : <span aria-hidden="true" className={`${styles.mark} ${DRIFT_MARK_CLASS[tone]}`} />}
      <span className={styles.driftBody}>
        <span>{driftLabel(project)}</span>
        {/* SDD-100 D3/D5: the words carry the meaning, the dashed diamond only reinforces it — never colour alone. */}
        {tone === 'stale' ? <span className={styles.driftHint}>{dashboardMessages().unknownDrift}</span> : null}
      </span>
    </Link>
  );
}

interface AccessCellProps {
  readonly project: ProjectOverviewDto;
  readonly orgSlug: string;
  /** `can(..., 'manage_members')` for this row — SDD-101 D6 / SDD-078 D2: the alarm is for everyone who can see
   * the project, the action only for whoever can actually add a member. The server rejects it regardless. */
  readonly canManageMembers: boolean;
}

function AccessCell({ project, orgSlug, canManageMembers }: AccessCellProps): ReactElement {
  const members = project.memberCount ?? 0;
  const href = `/o/${orgSlug}/p/${project.slug}/ajustes/miembros`;
  if (members > 0) {
    return (
      <Link to={href} className={`${styles.cellLink} num`}>
        {dashboardMessages().members(members)}
      </Link>
    );
  }

  // FB-241 / SDD-101 D6: the most serious warning in the table gets a non-chromatic marker (the same mechanism
  // as the stopped segment: a shape, not just a colour), the consequence in words and the next step. It stays a
  // link to the members screen. `role="status"`, never `role="alert"`: with N rows, N live alerts would be noise
  // — the view-level alert is reserved for real failures.
  const t = dashboardMessages();
  const label = canManageMembers ? t.nobodySeesAndAdd(project.name) : t.nobodySeesProject(project.name);
  return (
    <span role="status" className={styles.accessAlarm}>
      <span aria-hidden="true" className={styles.accessMark} />
      <Link to={href} className={`${styles.cellLink} ${styles.accessLink}`} aria-label={label}>
        <span className={styles.accessText}>{t.nobodySees}</span>
        {canManageMembers ? <span className={styles.accessAction}>{t.addMembers}</span> : null}
      </Link>
    </span>
  );
}

/** FB-242 / SDD-101 D7: the legend starts collapsed, remembers its state and never hides the title or the
 * keyboard path to it. `aria-expanded` + `aria-controls` on a real button, body rendered only when open. */
export const LEGEND_OPEN_STORAGE_KEY = 'prdm.projects.legend-open';

/** The browser storage the preference lives in: `localStorage` when it exists (a real visit keeps it across
 * days), `sessionStorage` in environments that only ship the session one, `null` when storage is blocked — a
 * blocked store must close the legend, never crash the screen. */
function legendStorage(): Storage | null {
  try {
    if (typeof window.localStorage !== 'undefined' && window.localStorage !== null) return window.localStorage;
    if (typeof window.sessionStorage !== 'undefined' && window.sessionStorage !== null) return window.sessionStorage;
  } catch {
    return null;
  }
  return null;
}

export function readLegendOpenPreference(): boolean {
  try {
    return legendStorage()?.getItem(LEGEND_OPEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeLegendOpenPreference(open: boolean): void {
  try {
    legendStorage()?.setItem(LEGEND_OPEN_STORAGE_KEY, open ? '1' : '0');
  } catch {
    // Storage full or blocked: the legend just falls back to its default on the next visit.
  }
}

function Legend(): ReactElement {
  const t = dashboardMessages();
  const [open, setOpen] = useState<boolean>(readLegendOpenPreference);
  const chevronClass = [styles.legendChevron, open ? styles.legendChevronOpen : null].filter((entry): entry is string => Boolean(entry)).join(' ');

  function toggle(): void {
    const next = !open;
    setOpen(next);
    writeLegendOpenPreference(next);
  }

  return (
    <section className={styles.legend} aria-labelledby="projects-legend-title">
      <h2 id="projects-legend-title" className={styles.legendTitle}>
        <button type="button" className={styles.legendToggle} aria-expanded={open} aria-controls="projects-legend-body" onClick={toggle}>
          <ChevronDown aria-hidden="true" size={16} className={chevronClass} />
          {t.legendTitle}
        </button>
      </h2>
      {open ? (
        <div id="projects-legend-body" className={styles.legendBody}>
          <ol className={styles.legendStations} aria-label={t.legendStations}>
            {STATIONS.map((station, index) => (
              <li key={station}>
                {t.station[station]}
                {index < STATIONS.length - 1 ? ' ·' : ''}
              </li>
            ))}
          </ol>
          <ul className={styles.legendList}>
            <li>{t.legendStopped}</li>
            <li>{t.legendNoAccess}</li>
            <li>{t.legendDrift}</li>
            <li>{t.legendStale(REPORT_STALE_AFTER_DAYS)}</li>
            <li>{t.legendOrders}</li>
            <li>{t.legendAccess}</li>
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function projectRoleOf(role: string): ProjectRole | undefined {
  return PROJECT_ROLES.find((candidate) => candidate === role);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK_MS = DAY_MS * 7;

function formatRelativeActivity(iso: string | null, now: number = Date.now()): string {
  const t = dashboardMessages();
  if (!iso) return t.noActivity;
  const diff = now - new Date(iso).getTime();
  if (diff < MINUTE_MS) return t.justNow;
  if (diff < HOUR_MS) return t.minutesAgo(Math.max(1, Math.round(diff / MINUTE_MS)));
  if (diff < DAY_MS) return t.hoursAgo(Math.round(diff / HOUR_MS));
  if (diff < WEEK_MS) return t.daysAgo(Math.round(diff / DAY_MS));
  return new Date(iso).toLocaleDateString(localeTag());
}

function matchesFilter(project: ProjectOverviewDto, filter: ProjectFilter): boolean {
  if (filter === 'active') return project.archivedAt === null;
  if (filter === 'archived') return project.archivedAt !== null;
  return true;
}

function matchesLineFilter(project: ProjectOverviewDto, lineFilter: LineFilter): boolean {
  if (lineFilter === 'stopped') return project.andonStation !== null;
  if (lineFilter === 'drift') return project.driftErrors + project.driftWarnings > 0;
  // SDD-100 D4: «Sin reporte reciente» is one chip for both ways of being blind — the report never arrived
  // or it expired — so the group has no overlapping subsets. Never a chip that promises what it cannot show.
  if (lineFilter === 'awaiting') return isReportBlind(project);
  return true;
}

function noMatchMessage(query: string, filter: ProjectFilter, lineFilter: LineFilter): string {
  const t = dashboardMessages();
  const active = [
    query.trim() !== '' ? t.search(query.trim()) : null,
    filter !== 'all' ? t.quoted(t.projectFilter[filter]) : null,
    lineFilter !== 'all' ? t.quoted(t.lineFilter[lineFilter]) : null,
  ].filter((part): part is string => part !== null);
  return active.length === 0 ? t.noMatchFilter : t.noMatch(t.joinParts(active));
}

interface ColumnActions {
  readonly orgSlug: string;
  readonly orgRole: PermissionSubject['orgRole'];
  readonly onArchive: (project: ProjectOverviewDto) => void;
  readonly onUnarchive: (project: ProjectOverviewDto) => void;
}

function buildColumns({ orgSlug, orgRole, onArchive, onUnarchive }: ColumnActions): readonly DataTableColumn<ProjectOverviewDto>[] {
  const t = dashboardMessages();
  return [
    {
      key: 'name',
      header: t.project,
      sortValue: (project) => project.name,
      rowLink: (project) => `/o/${orgSlug}/p/${project.slug}`,
      render: (project) => (
        <span className={styles.nameCell}>
          <span className={styles.nameRow}>
            <span className={styles.name}>{project.name}</span>
            {project.archivedAt ? <span className={styles.meta}>{t.archivedTag}</span> : null}
          </span>
          <span className={styles.meta}>
            <span className="id">{project.slug}</span> · <span className="num">{t.docs(project.docCount)}</span>
          </span>
        </span>
      ),
    },
    {
      key: 'line',
      header: t.line,
      sortValue: (project) => stationPosition(project.andonStation ?? project.furthestStation),
      render: (project) => <LineStatus project={project} orgSlug={orgSlug} />,
    },
    {
      key: 'drift',
      header: t.drift,
      sortValue: (project) => project.driftErrors * 100 + project.driftWarnings,
      render: (project) => <DriftCell project={project} orgSlug={orgSlug} />,
    },
    {
      key: 'orders',
      header: t.orders,
      align: 'end',
      sortValue: (project) => project.workOrdersInProgress,
      render: (project) => (
        <Link to={`/o/${orgSlug}/p/${project.slug}/ordenes`} className={`${styles.cellLink} num`}>
          {project.workOrdersInProgress}
        </Link>
      ),
    },
    {
      key: 'acceso',
      header: t.access,
      align: 'end',
      sortValue: (project) => project.memberCount ?? 0,
      render: (project) => (
        <AccessCell project={project} orgSlug={orgSlug} canManageMembers={can({ orgRole, projectRole: projectRoleOf(project.myRole) }, 'manage_members')} />
      ),
    },
    { key: 'role', header: t.yourRole, render: (project) => projectRoleLabel(project.myRole) },
    {
      key: 'activity',
      header: t.lastActivity,
      align: 'end',
      sortValue: (project) => (project.lastActivityAt ? new Date(project.lastActivityAt).getTime() : undefined),
      render: (project) => <span className="num">{formatRelativeActivity(project.lastActivityAt)}</span>,
    },
    {
      key: 'acciones',
      header: t.actions,
      render: (project) => {
        if (!can({ orgRole, projectRole: projectRoleOf(project.myRole) }, 'archive')) return null;
        const archived = project.archivedAt !== null;
        return (
          <span className={styles.rowAction}>
            <Button type="button" variant="ghost" size="sm" onClick={() => (archived ? onUnarchive(project) : onArchive(project))}>
              {archived ? t.unarchive : t.archive}
            </Button>
          </span>
        );
      },
    },
  ];
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

interface NewProjectModalProps {
  readonly open: boolean;
  readonly orgSlug: string;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}

function NewProjectModal({ open, orgSlug, onClose, onCreated }: NewProjectModalProps): ReactElement {
  const t = dashboardMessages();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const mutation = useApiMutation((input: CreateProjectInput) => createProject(orgSlug, input));

  function handleNameChange(event: ChangeEvent<HTMLInputElement>): void {
    const value = event.target.value;
    setName(value);
    if (!slugTouched) setSlug(slugify(value));
  }

  function handleSlugChange(event: ChangeEvent<HTMLInputElement>): void {
    setSlugTouched(true);
    setSlug(event.target.value);
  }

  function resetAndClose(): void {
    setName('');
    setSlug('');
    setSlugTouched(false);
    setValidationError(null);
    onClose();
  }

  async function handleSubmit(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (!projectNameSchema.safeParse(name).success) {
      setValidationError(t.nameRule);
      return;
    }
    if (!projectSlugSchema.safeParse(slug).success) {
      setValidationError(t.slugRule(PROJECT_SLUG_PATTERN.source));
      return;
    }
    setValidationError(null);
    try {
      await mutation.mutate({ slug, name });
      resetAndClose();
      onCreated();
    } catch (err) {
      setValidationError(errorMessage(err));
    }
  }

  return (
    <Modal
      open={open}
      title={t.newProject}
      onClose={resetAndClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={resetAndClose}>
            {t.cancel}
          </Button>
          <Button type="button" variant="primary" disabled={mutation.status === 'cargando'} onClick={() => void handleSubmit()}>
            {t.createProject}
          </Button>
        </>
      }
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div>
          <label htmlFor="new-project-name">{t.name}</label>
          <input id="new-project-name" value={name} onChange={handleNameChange} />
        </div>
        <div>
          <label htmlFor="new-project-slug">{t.slug}</label>
          <input id="new-project-slug" value={slug} onChange={handleSlugChange} />
        </div>
        {validationError ? <p role="alert">{validationError}</p> : null}
      </form>
    </Modal>
  );
}

interface ArchiveProjectModalProps {
  readonly project: ProjectOverviewDto | null;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

function ArchiveProjectModal({ project, submitting, error, onCancel, onConfirm }: ArchiveProjectModalProps): ReactElement {
  const t = dashboardMessages();
  return (
    <Modal
      open={project !== null}
      title={t.archiveTitle(project?.name ?? '')}
      description={t.archiveDescription}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t.cancel}
          </Button>
          <Button type="button" variant="primary" disabled={submitting} onClick={onConfirm}>
            {t.archive}
          </Button>
        </>
      }
    >
      {error ? <p role="alert">{error}</p> : null}
    </Modal>
  );
}

function ProjectsDashboardContent(): ReactElement {
  const t = dashboardMessages();
  const { orgSlug, currentOrg } = useOrgShellContext();
  const { show } = useToast();
  useDocumentTitle(t.title);

  const [filter, setFilter] = useState<ProjectFilter>('active');
  const [lineFilter, setLineFilter] = useState<LineFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState<string>>({ key: 'activity', direction: 'desc' });
  const [modalOpen, setModalOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<ProjectOverviewDto | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const archiveMutation = useApiMutation((project: ProjectOverviewDto) => archiveProject(orgSlug, project.slug));
  const unarchiveMutation = useApiMutation((project: ProjectOverviewDto) => unarchiveProject(orgSlug, project.slug));

  const projectsQuery = useApiQuery(`projects-overview:${orgSlug}`, () => getProjectsOverview(orgSlug), [orgSlug]);
  const orgRole = currentOrg.role;
  const unarchiveRef = useRef<(project: ProjectOverviewDto) => Promise<void>>(async () => undefined);
  const columns = useMemo(
    () =>
      buildColumns({
        orgSlug,
        orgRole,
        onArchive: (project) => {
          setArchiveError(null);
          setArchiveTarget(project);
        },
        onUnarchive: (project) => void unarchiveRef.current(project),
      }),
    [orgSlug, orgRole],
  );
  const projects = projectsQuery.data ?? [];

  // FB-239 / SDD-101 D5: each group of chips counts over the set the *other* group leaves visible, so a chip
  // never promises N rows the table will not show. The project group counts inside the current line filter;
  // the line group counts inside the current project filter, and its «Todos» is "all rows the project filter
  // leaves", not "all projects in the org".
  const byProjectFilter = projects.filter((project) => matchesFilter(project, filter));
  const byLineFilter = projects.filter((project) => matchesLineFilter(project, lineFilter));
  const activeCount = byLineFilter.filter((project) => project.archivedAt === null).length;
  const archivedCount = byLineFilter.length - activeCount;
  const stoppedCount = byProjectFilter.filter((project) => matchesLineFilter(project, 'stopped')).length;
  const driftCount = byProjectFilter.filter((project) => matchesLineFilter(project, 'drift')).length;
  const blindCount = byProjectFilter.filter((project) => matchesLineFilter(project, 'awaiting')).length;
  const lineAllCount = byProjectFilter.length;

  const visible = useMemo(() => {
    const byFilter = filterItems(projects, [(project) => matchesFilter(project, filter), (project) => matchesLineFilter(project, lineFilter)]);
    const searched = searchItems(byFilter, query, (project) => [project.name, project.slug]);
    const column = columns.find((entry) => entry.key === sort.key);
    return sortItems(searched, column?.sortValue ?? (() => undefined), sort.direction);
  }, [projects, filter, lineFilter, query, sort, columns]);

  if (projectsQuery.status === 'cargando') {
    return (
      <div>
        <PageHeader title={t.title} />
        <Skeleton rows={5} />
      </div>
    );
  }

  if (projectsQuery.status === 'error') {
    return (
      <div>
        <PageHeader title={t.title} />
        <ErrorState title={t.loadError} body={errorMessage(projectsQuery.error)} onRetry={projectsQuery.retry} />
      </div>
    );
  }

  const canCreate = isOrgAdmin(currentOrg.role);

  function cancelArchive(): void {
    setArchiveTarget(null);
    setArchiveError(null);
  }

  async function handleUnarchive(project: ProjectOverviewDto): Promise<void> {
    setActionError(null);
    try {
      await unarchiveMutation.mutate(project);
    } catch (err) {
      setActionError(errorMessage(err));
      return;
    }
    projectsQuery.retry();
    show(t.unarchived(project.name), { tone: 'success' });
  }
  unarchiveRef.current = handleUnarchive;

  async function confirmArchive(): Promise<void> {
    if (!archiveTarget) return;
    try {
      await archiveMutation.mutate(archiveTarget);
    } catch (err) {
      setArchiveError(errorMessage(err));
      return;
    }
    const { name } = archiveTarget;
    cancelArchive();
    projectsQuery.retry();
    show(t.archived(name), { tone: 'success' });
  }

  function handleCreated(): void {
    setModalOpen(false);
    projectsQuery.retry();
  }

  return (
    <div>
      <PageHeader
        title={t.title}
        subtitle={t.subtitle(projects.length, currentOrg.name)}
        actions={
          <>
            <SearchField label={t.searchLabel} value={query} onChange={setQuery} placeholder={t.searchLabel} />
            {canCreate ? (
              <Button type="button" variant="primary" onClick={() => setModalOpen(true)}>
                {t.newProject}
              </Button>
            ) : null}
          </>
        }
      />

      {projectsQuery.status === 'vacio' ? (
        <EmptyState
          title={t.emptyTitle}
          body={t.emptyBody}
          action={canCreate ? { label: t.newProject, onClick: () => setModalOpen(true) } : undefined}
        />
      ) : (
        <>
          <div className={styles.filters}>
            <FilterChips
              label={t.filterLabel}
              options={[
                { value: 'active', label: t.projectFilter.active, count: activeCount },
                { value: 'archived', label: t.projectFilter.archived, count: archivedCount },
                { value: 'all', label: t.projectFilter.all },
              ]}
              value={filter}
              onChange={(value) => setFilter(value as ProjectFilter)}
            />
            <FilterChips
              label={t.line}
              options={[
                { value: 'all', label: t.lineFilter.all, count: lineAllCount },
                { value: 'stopped', label: t.lineFilter.stopped, count: stoppedCount },
                { value: 'drift', label: t.lineFilter.drift, count: driftCount },
                { value: 'awaiting', label: t.lineFilter.awaiting, count: blindCount },
              ]}
              value={lineFilter}
              onChange={(value) => setLineFilter(value as LineFilter)}
            />
          </div>
          <Legend />
          {actionError ? (
            <p role="alert" className={styles.actionError}>
              {actionError}
            </p>
          ) : null}
          <DataTable
            caption={t.title}
            columns={columns}
            rows={visible}
            getRowId={(project) => project.id}
            sort={sort}
            onSortChange={setSort}
            emptyState={<p>{noMatchMessage(query, filter, lineFilter)}</p>}
          />
          <p className={styles.footnote}>{t.footnote(currentOrg.name)}</p>
        </>
      )}

      <ArchiveProjectModal
        project={archiveTarget}
        submitting={archiveMutation.status === 'cargando'}
        error={archiveError}
        onCancel={cancelArchive}
        onConfirm={() => void confirmArchive()}
      />
      {canCreate ? <NewProjectModal open={modalOpen} orgSlug={orgSlug} onClose={() => setModalOpen(false)} onCreated={handleCreated} /> : null}
    </div>
  );
}

export function ProjectsDashboard(): ReactElement {
  return (
    <ToastProvider>
      <ProjectsDashboardContent />
    </ToastProvider>
  );
}
