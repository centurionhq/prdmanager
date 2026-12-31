/** Formatters shared by the Planta indicators (moved out of `Planta.tsx` by WO-874). */
import type { SuccessMetricsDto } from '@prdm/contracts';
import { formatDateTime } from '../../lib/format-date.js';
import { formatNumber } from '../../i18n/format.js';
import { kpiMessages } from './kpi.messages.js';

export function formatPercent(value: number | null): string {
  return value === null ? kpiMessages().noData : kpiMessages().percent(formatNumber(value, { maximumFractionDigits: 1 }));
}

export function formatMedianResolution(hours: number | null): string {
  return hours === null ? kpiMessages().noData : kpiMessages().minutes(Math.round(hours * 60));
}

/** Mirrors core's `percent()`: no commits means "no data", not a fabricated 0 %. */
export function formatCommitRefsPercent(traceability: SuccessMetricsDto['traceability']): string {
  return formatPercent(traceability.commitsTotal === 0 ? null : (traceability.commitsWithRefs / traceability.commitsTotal) * 100);
}

export function formatCount(value: number): string {
  return formatNumber(value);
}

export function formatInstant(iso: string | null): string {
  return iso === null ? '—' : formatDateTime(iso);
}

export const SHORT_SHA_LENGTH = 7;
