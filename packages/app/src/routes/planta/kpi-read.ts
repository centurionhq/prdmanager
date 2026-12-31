/**
 * Defensive readers over the metrics response, which is not validated at runtime while front and back deploy
 * separately (moved out of `Planta.tsx` by WO-874).
 */
import type { SuccessMetricsDto } from '@prdm/contracts';
import { kpiMessages } from './kpi.messages.js';

export type UntracedCommits = SuccessMetricsDto['traceability']['untracedCommits'];
export type UntracedCommit = UntracedCommits['items'][number];
export type FeatureKindBreakdown = SuccessMetricsDto['traceability']['featuresByKind'][number];

/**
 * WO-669 (SDD-080 D6): the commit KPIs open their list only when the server sent one. The response is not
 * validated at runtime and front/back deploy separately, so a server older than WO-668 sends no
 * `untracedCommits`; then the KPI stays a plain number.
 */
export function readUntracedCommits(traceability: SuccessMetricsDto['traceability']): UntracedCommits | null {
  const untraced = traceability.untracedCommits as UntracedCommits | undefined;
  return untraced && Array.isArray(untraced.items) ? untraced : null;
}

export type CommitsWindow = SuccessMetricsDto['traceability']['commitsWindow'];
export type CommitsByClass = UntracedCommits['byClass'];

/** The window once the three values are known to be present (see `readCommitsWindow`). */
export interface ResolvedCommitsWindow {
  readonly branch: string;
  readonly sha: string;
  readonly reportedAt: string;
}

/**
 * WO-723 (SDD-095 D4): the window the commits were computed over. The response is not validated at runtime and
 * front/back deploy separately, so a server older than WO-722 sends no `commitsWindow`; when the field is absent,
 * or when any of the three values comes back null, there is no window to name and the UI says «ventana sin fecha»
 * instead of inventing a branch, a sha or a date.
 */
export function readCommitsWindow(traceability: SuccessMetricsDto['traceability']): ResolvedCommitsWindow | null {
  const window = traceability.commitsWindow as Partial<CommitsWindow> | undefined;
  const branch = typeof window?.branch === 'string' ? window.branch : null;
  const sha = typeof window?.sha === 'string' ? window.sha : null;
  const reportedAt = typeof window?.reportedAt === 'string' ? window.reportedAt : null;
  if (branch === null || sha === null || reportedAt === null) return null;
  return { branch, sha, reportedAt };
}

/**
 * WO-723 (SDD-095 D3/D6): the untraced gap broken down by class, computed by the server in the same aggregation
 * as `total`. Read defensively: without the numeric triple nothing is claimed -- the KPI omits the breakdown
 * instead of showing zeros it never received.
 */
export function readByClass(untraced: UntracedCommits | null): CommitsByClass | null {
  const byClass = untraced?.byClass as Partial<CommitsByClass> | undefined;
  const { merge, bookkeeping, code } = byClass ?? {};
  if (typeof merge !== 'number' || typeof bookkeeping !== 'number' || typeof code !== 'number') return null;
  return { merge, bookkeeping, code };
}

/**
 * WO-742 (SDD-102 D5): the honest denominator leaves the Business Cases out, and the KPI says so next to the
 * ratio. Both figures come from the breakdown, never hardcoded. Same defense as `orphanFeatures`: the response
 * is not validated at runtime and front/back deploy separately, so a server older than WO-741 sends no
 * `featuresByKind` (or an older, flatter shape) and the KPI stays exactly as it was.
 */
export function readBusinessCaseBreakdown(traceability: SuccessMetricsDto['traceability']): FeatureKindBreakdown | null {
  const byKind: unknown = traceability.featuresByKind;
  if (!Array.isArray(byKind)) return null;
  const entry = byKind.find((item: unknown): item is FeatureKindBreakdown => {
    const candidate = item as Partial<FeatureKindBreakdown> | null;
    return (
      typeof candidate === 'object' &&
      candidate !== null &&
      candidate.kind === 'BC' &&
      typeof candidate.total === 'number' &&
      typeof candidate.traced === 'number' &&
      candidate.total > 0
    );
  });
  return entry ?? null;
}

/** WO-742 (SDD-102 D5): the accessible name conjugates the verb; the visible note keeps its "faltan N" mechanic. */
export function missingTracedCopy(missing: number): string {
  return kpiMessages().missingAccessible(missing);
}

/** The `total` of a long-tail block of the median (`unmeasured`, `slowest`) when there is something to say. */
export function readPositiveTotal(block: { readonly total?: unknown } | undefined): number | null {
  return typeof block?.total === 'number' && block.total > 0 ? block.total : null;
}
