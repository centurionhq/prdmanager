/** What the server says when it refuses a design system, in the person's words. */
import { ApiClientError } from '../../../api/api-client-error.js';
import { errorMessage } from '../../../api/error-message.js';
import { systemMessages } from './system.messages.js';

type Refusal = keyof ReturnType<typeof systemMessages>['errors'];

const REFUSALS: readonly [RegExp, Refusal][] = [
  [/the archive is too large/, 'archiveTooLarge'],
  [/a file that is not part of a design system/, 'foreignFile'],
  [/a file that is too large/, 'fileTooLarge'],
  [/the archive has no design-system\.json/, 'noManifest'],
  [/not a design system archive/, 'notArchive'],
  [/nothing in those files is a design system/, 'nothingFound'],
  [/is too long/, 'textTooLong'],
  [/only an approved design system/, 'onlyApproved'],
  [/holds at most (\d+) design systems/, 'atMost'],
  [/is at version \d+/, 'stale'],
  [/design previews are not configured/, 'noPreview'],
];

export function systemError(error: unknown): string {
  if (!(error instanceof ApiClientError)) return errorMessage(error);
  const t = systemMessages();
  if (error.status === 403) return t.errors.forbidden;
  const known = REFUSALS.find(([pattern]) => pattern.test(error.message));
  if (known) return t.errors[known[1]];
  const value = /not a (color|typography|spacing|radius|shadow) value/.exec(error.message);
  if (value) return t.badValue(t.kinds[value[1]!]!);
  const invalid = /invalid (?:design system|request body): (.*)/s.exec(error.message);
  if (invalid) return t.badContent(invalid[1]!);
  return errorMessage(error);
}

export const isStale = (error: unknown): boolean => error instanceof ApiClientError && error.status === 409 && /is at version/.test(error.message);
