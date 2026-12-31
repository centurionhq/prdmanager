import { formatTime } from '../../../i18n/format.js';
import { liveMessages } from './live.messages.js';

/** «hace 3 horas»: how long ago, in the unit a person would say. */
export function ago(iso: string, now: number = Date.now()): string {
  const t = liveMessages();
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t.moment;
  if (minutes < 60) return t.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t.hoursAgo(hours);
  return t.daysAgo(Math.floor(hours / 24));
}

export const hourOf = (iso: string): string => formatTime(iso);
