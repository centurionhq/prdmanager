import { formatDate as formatLocaleDate, formatDateTime as formatLocaleDateTime } from '../i18n/format.js';

/**
 * A date the way a person reads it in their language (`14/12/2026` in Spanish), in UTC.
 *
 * UTC on purpose. The server stores instants, and a token that expires "on the 14th" must say the 14th to the
 * person in Buenos Aires and to the one in Madrid alike -- formatting in the browser's zone would show a token
 * that expires at 23:59 UTC as the 13th to half the team.
 */
const DAY_FIRST = { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' } as const;

export function formatDate(iso: string): string {
  return formatLocaleDate(iso, DAY_FIRST);
}

/** The same date, plus the time (`27/09/2026, 18:21` in Spanish), in UTC and on a 24-hour clock in every language. */
export function formatDateTime(iso: string): string {
  return formatLocaleDateTime(iso, { timeZone: 'UTC' });
}

/** `29 dic`: where the year is understood, in the same UTC as {@link formatDate}. */
export function formatShortDate(iso: string): string {
  return formatLocaleDate(iso, { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(' de ', ' ').replace('.', '');
}
