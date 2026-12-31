import { apiMessages } from './api.messages.js';
import { ApiClientError } from './api-client-error.js';

type Messages = ReturnType<typeof apiMessages>;
type KnownCode = keyof Messages['codes'];
type KnownRefusal = readonly [RegExp, (t: Messages, match: RegExpExecArray) => string];

/** Refusals whose server message says which rule was broken: each one has its own translated sentence. */
const KNOWN_REFUSALS: readonly KnownRefusal[] = [
  [/^an organization with that slug already exists$/, (t) => t.orgSlugTaken],
  [/^a project with this slug already exists$/, (t) => t.projectSlugTaken],
  [/^handle is already set and cannot be changed$/, (t) => t.handleSet],
  [/^handle "(.+)" is not available$/, (t, match) => t.handleTaken(match[1]!)],
  [/^the last owner cannot be removed or demoted$/, (t) => t.lastOwner],
  [/^an admin cannot grant, remove or demote an owner$/, (t) => t.ownerOnly],
  [/^an admin cannot invite a new owner$/, (t) => t.inviteOwner],
  [/^the user is not a member of this organization$/, (t) => t.notOrgMember],
  [/^invitation has expired$/, (t) => t.invitationExpired],
  [/^invitation has already been accepted or revoked$/, (t) => t.invitationUsed],
  [/^invitation \S+ is (no longer pending|".*", not pending)$/, (t) => t.invitationNotPending],
  [/^signed-in session does not match the invited email$/, (t) => t.invitationOtherEmail],
  [/^name and password are required to accept as a new user$/, (t) => t.invitationNeedsAccount],
  [/^access request already resolved$/, (t) => t.requestResolved],
  [/^unable to create invitation for this access request$/, (t) => t.requestNoInvitation],
  [/^two-factor authentication required$/, (t) => t.twoFactorRequired],
  [/^you must be a member of every project this token is scoped to$/, (t) => t.tokenNeedsMembership],
  [/^an unscoped personal token with .* requires an organization admin$/, (t) => t.tokenNeedsOrgAdmin],
  [/^expiresAt must be within (\d+) days of now$/, (t, match) => t.tokenTtl(match[1]!)],
];

/** Their message names what is wrong (a document, a field, a path), so it goes along with the translation. */
const CODES_WITH_DETAIL: ReadonlySet<string> = new Set([
  'validation_error',
  'conflict',
  'element_locked',
  'payload_too_large',
  'commit_rejected',
  'commit_not_verified_by_ci',
  'pending_republish',
]);

/** WO-502 (SDD-041/PRD-020): the daily token budget and the request rate both arrive as `rate_limited`, and
 * "try again in a moment" is wrong advice for the first one. The server tells them apart in its message. */
function isBudgetMessage(message: string): boolean {
  return /budget/i.test(message);
}

function knownRefusal(t: Messages, message: string): string | null {
  for (const [pattern, say] of KNOWN_REFUSALS) {
    const match = pattern.exec(message);
    if (match) return say(t, match);
  }
  return null;
}

/** Every screen's catch block goes through this. The server is not translated, so what the person reads comes
 * from the error's code; a code this build does not know, or anything else thrown, gets a generic sentence. */
export function errorMessage(error: unknown): string {
  const t = apiMessages();
  if (!(error instanceof ApiClientError)) return t.unexpected;
  if (error.code === 'rate_limited' && isBudgetMessage(error.message)) return t.budget;
  const known = knownRefusal(t, error.message);
  if (known) return known;
  if (!Object.hasOwn(t.codes, error.code)) return t.unexpected;
  const text = t.codes[error.code as KnownCode];
  return CODES_WITH_DETAIL.has(error.code) ? t.withDetail(text, error.message) : text;
}
