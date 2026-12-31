// WO-1381: date, time and number formats in the current locale.
import { getLocale, LOCALE_TAGS } from './locale.js';

type DateValue = Date | number | string;

export function localeTag(): string {
  return LOCALE_TAGS[getLocale()];
}

export function formatDate(value: DateValue, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(localeTag(), options ?? { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(value));
}

export function formatTime(value: DateValue, options?: Intl.DateTimeFormatOptions): string {
  return formatDate(value, { hour: '2-digit', minute: '2-digit', hour12: false, ...options });
}

export function formatDateTime(value: DateValue, options?: Intl.DateTimeFormatOptions): string {
  return formatTime(value, { day: '2-digit', month: '2-digit', year: 'numeric', ...options });
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(localeTag(), options).format(value);
}
