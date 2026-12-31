/**
 * WO-1388 (FB-073): the server explains a rejected triage in English. This maps the messages of
 * `crates/server/src/rules/triage.rs` (and the batch's `pending_republish` code) to the current locale.
 */
import { entradaMessages } from './entrada.messages.js';
import { statusLabel } from './entrada-filters.js';

type Rule = readonly [RegExp, (match: readonly string[]) => string];

const RULES: readonly Rule[] = [
  [/^pending_republish$/, () => entradaMessages().failurePendingRepublish],
  [/^(\S+) is "([^"]*)"; only new or triaged/, ([, id = '', status = '']) => entradaMessages().failureNotOpen(id, statusLabel(status))],
  [/^feedback (\S+) cannot be a duplicate of itself$/, ([, id = '']) => entradaMessages().failureSelfDuplicate(id)],
  [/^duplicate target (\S+) not found$/, ([, id = '']) => entradaMessages().failureTargetMissing(id)],
  [/^duplicate target (\S+) is not Feedback$/, ([, id = '']) => entradaMessages().failureTargetNotFeedback(id)],
  [/^feedback (\S+) not found$/, ([, id = '']) => entradaMessages().failureMissing(id)],
  [/^(\S+) is not Feedback$/, ([, id = '']) => entradaMessages().failureTargetNotFeedback(id)],
];

/** The translated reason, or `null` when the message is not one this module knows. */
export function triageFailureText(message: string): string | null {
  for (const [pattern, text] of RULES) {
    const match = pattern.exec(message);
    if (match) return text(match);
  }
  return null;
}
