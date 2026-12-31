/** "hace 5 min". Apart from the blame gutter so that a list can use it without downloading CodeMirror. */
import { timeMessages } from './time.messages.js';
export function relativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.round(diffMs / 60_000);
  if (diffMinutes < 1) return timeMessages().now;
  if (diffMinutes < 60) return timeMessages().minutesAgo(diffMinutes);
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return timeMessages().hoursAgo(diffHours);
  const diffDays = Math.round(diffHours / 24);
  return timeMessages().daysAgo(diffDays);
}
