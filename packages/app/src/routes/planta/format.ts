/** Formatters shared by the Planta indicators (moved out of `Planta.tsx` by WO-874). */
import type { SuccessMetricsDto } from '@prdm/contracts';
import { formatDateTime } from '../../lib/format-date.js';

const PERCENT_FORMATTER = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });

export function formatPercent(value: number | null): string {
  return value === null ? 'Sin datos' : `${PERCENT_FORMATTER.format(value)} %`;
}

export function formatMedianResolution(hours: number | null): string {
  return hours === null ? 'Sin datos' : `${Math.round(hours * 60)} min`;
}

/** Mirrors core's `percent()`: no commits means "no data", not a fabricated 0 %. */
export function formatCommitRefsPercent(traceability: SuccessMetricsDto['traceability']): string {
  return formatPercent(traceability.commitsTotal === 0 ? null : (traceability.commitsWithRefs / traceability.commitsTotal) * 100);
}

export const COUNT_FORMATTER = new Intl.NumberFormat('es-AR');

export function formatInstant(iso: string | null): string {
  return iso === null ? '—' : formatDateTime(iso);
}

export const SHORT_SHA_LENGTH = 7;

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
